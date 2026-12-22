/// <reference types="node" />
/**
 * The Slack channel's connection (src/lib/slackChannel.ts has the rules). Socket Mode: this PC asks
 * Slack for a socket URL with the app token and keeps a WebSocket open; events arrive on it and are
 * acknowledged at once. Replies go out with chat.postMessage and the bot token.
 *
 * Both tokens live in the vault, bound to slack.com, and travel only as `vault:` placeholders that
 * the transport swaps in. Nobody can use the agent until the owner pairs: Clowder shows a code, the
 * owner DMs it to the bot, and from then on only that Slack user is heard.
 */
import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cleanSlackText, conversationKey, matchesPairCode, parseEnvelope, replyThread, splitForSlack, toSlackText, tokenProblem, type SlackIncoming } from "../lib/slackChannel";

export const SLACK_API = "https://slack.com/api/";
export const BOT_SECRET = "slack-bot";
export const APP_SECRET = "slack-app";
const FILE = "slack.json";

export interface SlackSettings {
  enabled: boolean;
  /** the agent Slack talks to */
  botId: string;
  /** the paired Slack user; "" = not paired yet */
  ownerId: string;
  team: string;
  /** the workspace id: a different workspace pairs again (names can repeat) */
  teamId: string;
  /** the bot's own Slack user id */
  botUser: string;
}

export type SlackState = "off" | "connecting" | "pairing" | "connected" | "error";
export interface SlackStatus {
  state: SlackState;
  message: string;
  botId: string;
  team?: string;
  /** shown while pairing: the code to DM the bot */
  pairCode?: string;
}

/** A person's message for the page: run it through the agent, then reply(...) */
export interface SlackRequest {
  key: string;
  text: string;
  channel: string;
  threadTs?: string;
}

interface Sock {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface SlackDeps {
  dir: string;
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  hasSecret: (id: string) => boolean;
  /** fetch that swaps `vault:<id>` placeholders in headers (src/host/transport.ts) */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  socket: (url: string) => Sock;
  onRequest: (r: SlackRequest) => void;
  onStatus: (s: SlackStatus) => void;
  /** default agent for a first setup */
  defaultBot: () => string;
  /** reconnect delays, for checks */
  backoff?: (attempt: number) => number;
}

const DEFAULTS: SlackSettings = { enabled: false, botId: "", ownerId: "", team: "", teamId: "", botUser: "" };
/** a pairing code lasts this long; then "Pair again" makes a new one */
export const PAIR_CODE_MS = 10 * 60_000;

let deps: SlackDeps | null = null;
let settings: SlackSettings = { ...DEFAULTS };
let sock: Sock | null = null;
let state: SlackState = "off";
let message = "";
let pairCode = "";
/** when the code stops working; 0 = none made yet, -1 = stopped until "Pair again" */
let pairUntil = 0;
let attempt = 0;
let retry: NodeJS.Timeout | undefined;
let gen = 0;
/** wrong pairing codes since the code was made: past MAX_WRONG_CODES it changes, so guessing it gets nowhere */
let wrongCodes = 0;
export const MAX_WRONG_CODES = 5;
/** messages already handled (Slack resends an event it thinks wasn't acknowledged) */
const seen: string[] = [];

function load(): SlackSettings {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(deps!.dir, FILE), "utf8")) as Partial<SlackSettings>;
    return {
      enabled: o.enabled === true,
      botId: typeof o.botId === "string" ? o.botId : "",
      ownerId: typeof o.ownerId === "string" ? o.ownerId : "",
      team: typeof o.team === "string" ? o.team : "",
      teamId: typeof o.teamId === "string" ? o.teamId : "",
      botUser: typeof o.botUser === "string" ? o.botUser : "",
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(): void {
  try {
    fs.mkdirSync(deps!.dir, { recursive: true });
    fs.writeFileSync(path.join(deps!.dir, FILE), JSON.stringify(settings), "utf8");
  } catch {
    /* kept in memory */
  }
}

function newPairCode(): void {
  pairCode = String(randomInt(100000, 1000000));
  pairUntil = Date.now() + PAIR_CODE_MS;
  wrongCodes = 0;
}

/** no code (expired, or too many wrong guesses): pairing waits for "Pair again" in the app */
function stopPairing(why: string): void {
  pairCode = "";
  pairUntil = -1;
  emit("pairing", why);
}

export function slackStatus(): SlackStatus {
  return {
    state,
    message,
    botId: settings.botId || deps?.defaultBot() || "",
    ...(settings.team ? { team: settings.team } : {}),
    ...(state === "pairing" && pairCode ? { pairCode } : {}),
  };
}

function emit(next: SlackState, why = ""): void {
  state = next;
  message = why;
  deps?.onStatus(slackStatus());
}

async function api(method: string, secret: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await deps!.fetch(SLACK_API + method, {
    method: "POST",
    headers: { Authorization: `Bearer vault:${secret}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (data.ok !== true) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
  return data;
}

const friendly = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/invalid_auth|not_authed|token_revoked|account_inactive/.test(m)) return "Slack refused the token. Paste fresh tokens.";
  if (/missing_scope/.test(m)) return "The Slack app is missing a permission. Recreate it from the manifest.";
  return `Couldn't reach Slack (${m}).`;
};

function dropSocket(): void {
  gen++;
  if (retry) clearTimeout(retry);
  retry = undefined;
  const s = sock;
  sock = null;
  if (s) {
    s.onclose = s.onmessage = s.onerror = s.onopen = null;
    try {
      s.close();
    } catch {
      /* already closed */
    }
  }
}

function scheduleReconnect(): void {
  if (!settings.enabled) return;
  const wait = deps!.backoff ? deps!.backoff(attempt) : Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6));
  attempt++;
  retry = setTimeout(() => void connect(), wait);
  retry.unref?.();
}

async function connect(): Promise<void> {
  if (!deps || !settings.enabled) return;
  dropSocket();
  const myGen = gen;
  emit("connecting", "Connecting to Slack…");
  let url: string;
  try {
    const data = await api("apps.connections.open", APP_SECRET, {});
    url = String(data.url ?? "");
    if (!url.startsWith("wss://")) throw new Error("no socket address");
  } catch (e) {
    if (myGen !== gen) return;
    emit("error", friendly(e));
    // a refused token won't get better by retrying
    if (!/refused the token|missing a permission/.test(message)) scheduleReconnect();
    return;
  }
  if (myGen !== gen) return;
  let s: Sock;
  try {
    s = deps.socket(url);
  } catch (e) {
    emit("error", friendly(e));
    scheduleReconnect();
    return;
  }
  sock = s;
  s.onmessage = (e) => {
    if (myGen !== gen) return;
    onEnvelope(typeof e.data === "string" ? e.data : String(e.data));
  };
  s.onclose = () => {
    if (myGen !== gen) return;
    sock = null;
    emit("connecting", "Reconnecting to Slack…");
    scheduleReconnect();
  };
  s.onerror = () => undefined; // onclose follows
}

function onEnvelope(raw: string): void {
  const env = parseEnvelope(raw);
  if ("envelopeId" in env && env.envelopeId) {
    try {
      sock?.send(JSON.stringify({ envelope_id: env.envelopeId }));
    } catch {
      /* the socket is going; Slack resends */
    }
  }
  if (env.kind === "hello") {
    attempt = 0;
    if (!settings.ownerId) {
      if (!pairCode && pairUntil === 0) newPairCode();
      if (pairCode) emit("pairing", "Send the code below to the bot in Slack, as a direct message.");
      else emit("pairing", "Click Pair again to get a code.");
    } else emit("connected", "");
  } else if (env.kind === "disconnect") {
    void connect();
  } else if (env.kind === "event" && env.event) {
    void incoming(env.event);
  }
}

async function say(channel: string, text: string, threadTs?: string): Promise<void> {
  for (const part of splitForSlack(toSlackText(text))) await api("chat.postMessage", BOT_SECRET, { channel, text: part, ...(threadTs ? { thread_ts: threadTs } : {}) });
}

async function incoming(m: SlackIncoming): Promise<void> {
  const id = `${m.channel}:${m.ts}`;
  if (seen.includes(id)) return;
  seen.push(id);
  if (seen.length > 500) seen.shift();
  const text = cleanSlackText(m.text);
  const where = replyThread(m);
  try {
    if (!settings.ownerId) {
      if (pairCode && Date.now() > pairUntil) stopPairing("The code expired. Click Pair again for a new one.");
      // only a DM can pair, so a code read out in a channel can't be used by someone else
      if (m.dm && pairCode && matchesPairCode(m.text, pairCode)) {
        settings = { ...settings, ownerId: m.user };
        pairCode = "";
        pairUntil = 0;
        wrongCodes = 0;
        save();
        emit("connected", "");
        await say(m.channel, "Paired. Message me here any time, or @mention me in a channel.", where);
      } else if (m.dm) {
        // guessing gets nowhere: after a few wrong codes, no code works until "Pair again" in the app
        if (pairCode && /^(?:pair\s+)?\d{4,8}$/i.test(text) && ++wrongCodes >= MAX_WRONG_CODES) stopPairing("Too many wrong codes were sent to the bot. Click Pair again for a new code.");
        await say(m.channel, "I'm not set up for you yet. Send the pairing code shown in Clowder → Settings → Slack.", where);
      }
      return;
    }
    if (m.user !== settings.ownerId) {
      if (m.dm) await say(m.channel, "Sorry, I only take requests from the person who set me up.", where);
      return;
    }
    if (!text) return;
    deps?.onRequest({ key: conversationKey(m), text, channel: m.channel, ...(where ? { threadTs: where } : {}) });
  } catch {
    /* a reply that didn't go through: the next message tries again */
  }
}

/** The page's answer (or a question) for a conversation. */
export async function slackReply(channel: unknown, text: unknown, threadTs: unknown): Promise<void> {
  if (!deps || !settings.enabled || typeof channel !== "string" || !/^[A-Z0-9]{2,30}$/.test(channel) || typeof text !== "string" || !text.trim()) return;
  await say(channel, text.slice(0, 40_000), typeof threadTs === "string" && /^\d+\.\d+$/.test(threadTs) ? threadTs : undefined);
}

/** Save the two tokens (checked with Slack first), and connect. A different workspace pairs again. */
export async function setSlackTokens(botToken: unknown, appToken: unknown, botId: unknown): Promise<SlackStatus> {
  if (!deps) throw new Error("Slack isn't available here.");
  const bot = typeof botToken === "string" ? botToken.trim() : "";
  const app = typeof appToken === "string" ? appToken.trim() : "";
  const problem = tokenProblem(bot, app);
  if (problem) throw new Error(problem);
  deps.setSecret(BOT_SECRET, bot, SLACK_API);
  deps.setSecret(APP_SECRET, app, SLACK_API);
  let who: Record<string, unknown>;
  try {
    who = await api("auth.test", BOT_SECRET, {});
  } catch (e) {
    deps.removeSecret(BOT_SECRET);
    deps.removeSecret(APP_SECRET);
    throw new Error(friendly(e));
  }
  const team = String(who.team ?? "");
  const teamId = String(who.team_id ?? "");
  const sameTeam = !!teamId && teamId === settings.teamId;
  settings = {
    enabled: true,
    botId: typeof botId === "string" && botId ? botId : settings.botId || deps.defaultBot(),
    ownerId: sameTeam ? settings.ownerId : "",
    team,
    teamId,
    botUser: String(who.user_id ?? ""),
  };
  pairCode = "";
  pairUntil = 0;
  attempt = 0;
  save();
  void connect();
  return slackStatus();
}

/** Which agent Slack talks to. */
export function setSlackAgent(botId: unknown): SlackStatus {
  if (typeof botId === "string" && /^[\w-]{1,80}$/.test(botId)) {
    settings = { ...settings, botId };
    save();
  }
  return slackStatus();
}

/** Pair again: the current owner is forgotten and a new code is shown. */
export function repairSlack(): SlackStatus {
  settings = { ...settings, ownerId: "" };
  save();
  if (state === "connected" || state === "pairing") {
    newPairCode();
    emit("pairing", "Send the code below to the bot in Slack, as a direct message.");
  }
  return slackStatus();
}

/** Disconnect and forget the tokens. */
export function removeSlack(): SlackStatus {
  dropSocket();
  deps?.removeSecret(BOT_SECRET);
  deps?.removeSecret(APP_SECRET);
  settings = { ...DEFAULTS };
  pairCode = "";
  pairUntil = 0;
  save();
  emit("off", "");
  return slackStatus();
}

export function initSlack(d: SlackDeps): void {
  deps = d;
  settings = load();
  if (settings.enabled && d.hasSecret(BOT_SECRET) && d.hasSecret(APP_SECRET)) void connect();
  else if (settings.enabled) {
    settings = { ...settings, enabled: false };
    save();
  }
}

/** For checks: back to a fresh start. */
export function resetSlackForTests(): void {
  dropSocket();
  deps = null;
  settings = { ...DEFAULTS };
  state = "off";
  message = "";
  pairCode = "";
  pairUntil = 0;
  attempt = 0;
  wrongCodes = 0;
  seen.length = 0;
}
