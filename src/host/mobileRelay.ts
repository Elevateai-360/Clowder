/// <reference types="node" />
/**
 * The phone relay, main-process side. The page has no network, so every Supabase call for phone
 * monitoring happens here: pairing (a one-time code shown as a QR), the list of paired phones,
 * publishing the redacted snapshot and events, and listening for commands the phone sends.
 *
 * Runs only while signed in. `refresh()` is called at start and whenever the account changes:
 * it stops everything on sign-out and starts again for the new user.
 *
 * Publishing and the commands channel run only while this desktop has at least one live (not
 * revoked) paired phone. That is checked at start, after a pairing is approved, after an unpair,
 * and once a minute. With no phone, snapshots stay in memory and nothing leaves the machine.
 *
 * Never logs codes, tokens or payload contents. The pairing code leaves this process only as
 * sha256 hex (the RPC) and inside the QR shown on this screen.
 *
 * Supabase and the timers are injected, so mobileRelay.check.ts runs under plain node.
 */
import { createHash, randomInt } from "node:crypto";
import type { CommandResult, MobileCommand, MobileEvent, MobileSnapshot } from "../lib/mobileTypes";

export const PAIR_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const PUBLISH_GAP = 5_000;
const HEARTBEAT = 60_000;
const EVENTS_MAX = 200;
const OFFLINE = "Desktop was offline — not applied";
const TERMINAL = new Set(["approved", "declined", "expired"]);
/** a failed command result is reported again after these waits, then every minute */
const FINISH_BACKOFF = [5_000, 15_000, 60_000];
/** past this age the phone treats the command as expired anyway, so stop reporting */
const FINISH_GIVE_UP = 30 * 60_000;

type Row = Record<string, unknown>;
type Result<T = unknown> = { data: T | null; error: { message: string } | null };

/** The slice of supabase-js the relay uses. */
export interface RelayChannel {
  on(type: "postgres_changes", filter: { event: string; schema: string; table: string; filter: string }, fn: (payload: { new: Row }) => void): RelayChannel;
  subscribe(fn?: (status: string) => void): RelayChannel;
}
interface RelayQuery extends PromiseLike<Result<Row[]>> {
  select(columns: string): RelayQuery;
  eq(column: string, value: unknown): RelayQuery;
}
export interface RelayClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<Result>;
  from(table: string): RelayQuery;
  channel(name: string): RelayChannel;
  removeChannel(channel: RelayChannel): unknown;
}

export interface RelayTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface RelayDeps {
  /** the signed-in client, or null when signed out */
  client(): RelayClient | null;
  userId(): string | null;
  desktopId(): string;
  /** the Supabase URL the phone talks to (goes into the QR) */
  relayUrl(): string;
  sendCommand(cmd: MobileCommand): void;
  sendPairing(p: PairingUpdate): void;
  log(line: string): void;
  timers?: RelayTimers;
  now?: () => number;
}

export interface PairingUpdate {
  id: string;
  state: string;
  deviceName?: string;
  platform?: string;
}
export type PairStart = { ok: true; code: string; qr: string; expiresAt: number } | { ok: false; reason: "signed-out" };
export interface PairedDevice {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function newPairCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += PAIR_ALPHABET[randomInt(PAIR_ALPHABET.length)];
  return code;
}

export function createRelay(deps: RelayDeps) {
  const timers: RelayTimers = deps.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id as NodeJS.Timeout) };
  const now = deps.now ?? Date.now;

  // per signed-in session
  let user: string | null = null;
  let client: RelayClient | null = null;
  let commandsChannel: RelayChannel | null = null;
  let pairingChannel: RelayChannel | null = null;
  let pairingId: string | null = null;
  let snapshot: MobileSnapshot | null = null;
  let events: MobileEvent[] = [];
  /** events from a publish the server refused: they get one more try, then they're dropped */
  let retryEvents: MobileEvent[] = [];
  let lastSentAt = 0;
  let sendTimer: unknown = null;
  let heartbeatTimer: unknown = null;
  let bypass = false;
  /** true while at least one live phone is paired; gates publishing and the commands channel */
  let active = false;
  /** ids of this desktop's live phones from the last check, or null before the first one */
  let liveDevices: Set<string> | null = null;
  /** ordering stamps: a device list that began before the latest approval can't know the new phone */
  let seq = 0;
  let liveFrom = 0;
  let approvedAt = 0;
  let pollTimer: unknown = null;
  let checking: Promise<void> | null = null;
  /** realtime may hand back a same-named channel that is still closing, so each session's name is new */
  let generation = 0;
  /** RPCs that must land in order (a finish before the republish that shows it) */
  let chain: Promise<void> = Promise.resolve();
  /** command ids already handed to the page (or expired here) this session */
  const seen = new Set<string>();
  /** handed to the page but not finished yet: a page that registers again gets them again */
  const inFlight = new Map<string, MobileCommand>();
  /** command results waiting to be reported again after a failed RPC */
  const finishTimers = new Map<string, unknown>();

  // across sessions: the page's listener
  let ready = false;
  const queue: MobileCommand[] = [];

  const message = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e));
  const later = (fn: () => Promise<void>) => {
    chain = chain.then(fn).catch((e) => deps.log(`mobile: ${message(e)}`));
  };

  /* -------------------------------------------------------------- publish */

  function clearTimers() {
    if (sendTimer !== null) timers.clearTimeout(sendTimer);
    if (heartbeatTimer !== null) timers.clearTimeout(heartbeatTimer);
    if (pollTimer !== null) timers.clearTimeout(pollTimer);
    sendTimer = heartbeatTimer = pollTimer = null;
    for (const t of finishTimers.values()) timers.clearTimeout(t);
    finishTimers.clear();
  }

  /** the SQL reads `at` as timestamptz: send ISO 8601, not epoch ms */
  const wire = (e: MobileEvent) => ({
    kind: e.kind,
    agent: e.agent,
    title: e.title,
    body: e.body,
    ref: e.ref,
    // an out-of-range time (past Date's limit) would make toISOString throw; fall back to now
    at: new Date(Number.isFinite(e.at) && Math.abs(e.at) <= 8.64e15 ? e.at : now()).toISOString(),
  });

  /** a send at the next allowed moment (unless one is already due) */
  function scheduleSend() {
    if (sendTimer !== null) return;
    sendTimer = timers.setTimeout(() => {
      sendTimer = null;
      send(true);
    }, Math.max(0, lastSentAt + PUBLISH_GAP - now()));
  }

  function send(withEvents: boolean) {
    const c = client;
    if (!c || !snapshot || !active) return;
    const payload = snapshot;
    const retried = withEvents ? retryEvents : [];
    const fresh = withEvents ? events : [];
    if (withEvents) {
      retryEvents = [];
      events = [];
    }
    const batch = [...retried, ...fresh];
    lastSentAt = now();
    if (heartbeatTimer !== null) timers.clearTimeout(heartbeatTimer);
    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null;
      send(false);
    }, HEARTBEAT);
    later(async () => {
      if (client !== c || !active) return;
      const { error } = await c.rpc("mobile_publish", { desktop_id: deps.desktopId(), payload, events: batch.map(wire) });
      if (!error || client !== c || !active) return;
      deps.log(`mobile: publish failed: ${error.message}`);
      // one more try for new events; ones that already failed once are dropped, so a batch the
      // server refuses can't block the snapshot and later events for the rest of the session
      if (retried.length) deps.log(`mobile: dropped ${retried.length} event(s) the relay refused twice`);
      retryEvents = [...retryEvents, ...fresh].slice(-EVENTS_MAX);
      if (fresh.length) scheduleSend();
    });
  }

  function publish(next: MobileSnapshot, more: MobileEvent[]) {
    if (!client) return;
    snapshot = next;
    // no live phone: keep only the latest snapshot (sent when one pairs), never the events
    // (before the first check answers, events are kept: it usually finds a phone)
    if (liveDevices !== null && !active) return;
    events = [...events, ...more].slice(-EVENTS_MAX);
    if (bypass) {
      bypass = false;
      if (sendTimer !== null) timers.clearTimeout(sendTimer);
      sendTimer = null;
      send(true);
      return;
    }
    scheduleSend();
  }

  /* ------------------------------------------------------------- commands */

  function toPage(cmd: MobileCommand) {
    if (!ready) {
      queue.push(cmd);
      return;
    }
    deps.sendCommand(cmd);
  }

  /** reports a result; on failure tries again after 5 s, 15 s, 60 s, then every 60 s, until 30 min after `since` */
  function finishRpc(c: RelayClient, id: string, r: CommandResult, since: number, attempt = 0) {
    later(async () => {
      if (client !== c) return;
      const { error } = await c.rpc("mobile_command_finish", { id, state: r.state, result: r.result });
      if (client !== c) return;
      if (!error) {
        // a late success: show the outcome now rather than on the next change
        if (attempt > 0 && snapshot) {
          if (sendTimer !== null) timers.clearTimeout(sendTimer);
          sendTimer = null;
          send(true);
        }
        return;
      }
      deps.log(`mobile: couldn't report a command result: ${error.message}`);
      const wait = FINISH_BACKOFF[attempt] ?? FINISH_BACKOFF[FINISH_BACKOFF.length - 1];
      if (now() + wait > since + FINISH_GIVE_UP) {
        deps.log("mobile: stopped reporting a command result (it has expired)");
        return;
      }
      finishTimers.set(
        id,
        timers.setTimeout(() => {
          finishTimers.delete(id);
          finishRpc(c, id, r, since, attempt + 1);
        }, wait),
      );
    });
  }

  function receive(row: Row) {
    const c = client;
    const id = str(row.id);
    if (!c || !id || !active || str(row.desktop_id) !== deps.desktopId() || row.state !== "pending" || seen.has(id)) return;
    // defense in depth: a command from a phone that is no longer live is never applied
    const device = str(row.device_id);
    // (a list fetched before the latest approval can't know the newest phone, so it doesn't count)
    if (device && liveDevices && !liveDevices.has(device) && liveFrom > approvedAt) {
      seen.add(id);
      finishRpc(c, id, { state: "expired", result: "Phone was unpaired" }, now());
      return;
    }
    seen.add(id);
    const createdAt = Date.parse(str(row.created_at) ?? "");
    // no trustworthy time: we can't tell how stale it is, so never apply it
    if (!Number.isFinite(createdAt)) {
      finishRpc(c, id, { state: "expired", result: OFFLINE }, now());
      return;
    }
    const cmd: MobileCommand = {
      id,
      kind: str(row.kind) ?? "",
      target: str(row.target) ?? "",
      ...(row.expected !== null && row.expected !== undefined ? { expected: row.expected } : {}),
      ...(typeof row.note === "string" ? { note: row.note } : {}),
      createdAt,
    };
    inFlight.set(id, cmd);
    toPage(cmd);
  }

  async function scanPending() {
    const c = client;
    if (!c) return;
    try {
      const { data, error } = await c.from("mobile_commands").select("*").eq("desktop_id", deps.desktopId()).eq("state", "pending");
      if (error) throw error;
      if (client !== c) return;
      for (const row of [...(data ?? [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) receive(row);
    } catch (e) {
      deps.log(`mobile: couldn't read waiting commands: ${message(e)}`);
    }
  }

  function finish(id: string, r: CommandResult) {
    const cmd = inFlight.get(id);
    if (!cmd || !client) return;
    inFlight.delete(id);
    const state = r?.state === "done" || r?.state === "rejected" || r?.state === "expired" ? r.state : "rejected";
    finishRpc(client, id, { state, result: String(r?.result ?? "").slice(0, 500) }, cmd.createdAt);
    bypass = true;
  }

  function pageReady() {
    ready = true;
    // a page that registers again (a reload) never finished what the old one got
    const again = [...inFlight.values()].filter((c) => !queue.includes(c));
    for (const cmd of [...queue.splice(0), ...again]) deps.sendCommand(cmd);
  }

  function pageGone() {
    ready = false;
  }

  /* -------------------------------------------------------------- pairing */

  function dropPairing() {
    if (pairingChannel && client) void client.removeChannel(pairingChannel);
    pairingChannel = null;
    pairingId = null;
  }

  async function pairStart(): Promise<PairStart> {
    const c = client;
    if (!c) return { ok: false, reason: "signed-out" };
    const code = newPairCode();
    const { data, error } = await c.rpc("mobile_pair_start", { desktop_id: deps.desktopId(), code_hash: sha256(code) });
    if (error) throw new Error(error.message || "Couldn't start pairing.");
    const row = (data ?? {}) as Row;
    const id = str(row.id);
    if (!id) throw new Error("Couldn't start pairing.");
    if (client !== c) return { ok: false, reason: "signed-out" };
    dropPairing();
    pairingId = id;
    const channel = c.channel(`mobile-pairing-${id}`);
    pairingChannel = channel;
    channel
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "mobile_pairings", filter: `id=eq.${id}` }, ({ new: p }) => {
        if (!p || str(p.id) !== pairingId) return;
        const state = str(p.state) ?? "";
        deps.sendPairing({ id, state, ...(str(p.device_name) ? { deviceName: str(p.device_name) } : {}), ...(str(p.platform) ? { platform: str(p.platform) } : {}) });
        if (TERMINAL.has(state)) dropPairing();
      })
      .subscribe();
    const expires = Date.parse(str(row.expires_at) ?? "");
    return {
      ok: true,
      code,
      qr: `clowder://pair?code=${code}&relay=${encodeURIComponent(deps.relayUrl())}`,
      expiresAt: Number.isFinite(expires) ? expires : now() + 5 * 60_000,
    };
  }

  async function call(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const c = client;
    if (!c) throw new Error("Sign in to Clowder first.");
    const { data, error } = await c.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  }

  async function devices(): Promise<PairedDevice[]> {
    if (!client) return [];
    const c = client;
    const from = ++seq;
    const rows = (await call("mobile_devices_list", { desktop_id: deps.desktopId() })) as Row[] | null;
    applyDevices(c, rows ?? [], from);
    return (rows ?? []).map((r) => ({
      id: String(r.id),
      name: String(r.name ?? ""),
      platform: String(r.platform ?? ""),
      createdAt: String(r.created_at ?? ""),
      lastSeenAt: str(r.last_seen_at) ?? null,
    }));
  }

  /* ------------------------------------------------------------ lifecycle */

  function stop() {
    clearTimers();
    dropPairing();
    if (commandsChannel && client) void client.removeChannel(commandsChannel);
    commandsChannel = null;
    client = null;
    user = null;
    snapshot = null;
    events = [];
    retryEvents = [];
    bypass = false;
    active = false;
    liveDevices = null;
    liveFrom = approvedAt = 0;
    checking = null;
    seen.clear();
    inFlight.clear();
    queue.length = 0;
  }

  /** a phone is paired: listen for its commands and publish what we have */
  function activate(c: RelayClient) {
    if (active) return;
    active = true;
    const channel = c.channel(`mobile-commands-${deps.desktopId()}-${++generation}`);
    commandsChannel = channel;
    channel
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "mobile_commands", filter: `desktop_id=eq.${deps.desktopId()}` }, ({ new: row }) => {
        if (client === c && row) receive(row);
      })
      // connected, or connected again after a drop: catch up on what arrived meanwhile
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && client === c) void scanPending();
      });
    void scanPending();
    if (snapshot) scheduleSend();
  }

  /** the last phone is gone: stop listening and publishing (the server drops its copy on revoke) */
  function deactivate(c: RelayClient) {
    active = false;
    if (commandsChannel) void c.removeChannel(commandsChannel);
    commandsChannel = null;
    if (sendTimer !== null) timers.clearTimeout(sendTimer);
    if (heartbeatTimer !== null) timers.clearTimeout(heartbeatTimer);
    sendTimer = heartbeatTimer = null;
    events = [];
    retryEvents = [];
    bypass = false;
  }

  function applyDevices(c: RelayClient, rows: Row[], from: number) {
    if (client !== c) return;
    liveDevices = new Set(rows.map((r) => String(r.id)));
    liveFrom = from;
    if (liveDevices.size > 0) activate(c);
    else deactivate(c);
  }

  /**
   * One cheap RPC: does this desktop still have a live phone? Keeps the current state when the call
   * fails. `fresh` (after a pairing or an unpair) waits for a check already running and then asks again.
   */
  function checkDevices(fresh = false): Promise<void> {
    const c = client;
    if (!c) return Promise.resolve();
    if (checking && !fresh) return checking;
    const before = checking ?? Promise.resolve();
    const run: Promise<void> = before
      .then(async () => {
        if (client !== c) return;
        const from = ++seq;
        try {
          const { data, error } = await c.rpc("mobile_devices_list", { desktop_id: deps.desktopId() });
          if (error) throw new Error(error.message);
          applyDevices(c, (data as Row[] | null) ?? [], from);
        } catch (e) {
          deps.log(`mobile: couldn't check paired phones: ${message(e)}`);
        }
      })
      .finally(() => {
        if (checking === run) checking = null;
      });
    checking = run;
    return run;
  }

  function schedulePoll(c: RelayClient) {
    pollTimer = timers.setTimeout(() => {
      pollTimer = null;
      if (client !== c) return;
      void checkDevices().finally(() => {
        if (client === c && pollTimer === null) schedulePoll(c);
      });
    }, HEARTBEAT);
  }

  function start(c: RelayClient, uid: string) {
    client = c;
    user = uid;
    lastSentAt = now();
    void checkDevices();
    schedulePoll(c);
  }

  /** Call at launch and whenever the account changes. */
  function refresh() {
    const c = deps.client();
    const uid = c ? deps.userId() : null;
    if (!c || !uid) {
      if (client) {
        deps.log("mobile: relay stopped (signed out)");
        stop();
      }
      return;
    }
    if (client === c && user === uid) return;
    stop();
    deps.log("mobile: relay started");
    start(c, uid);
  }

  return {
    refresh,
    stop,
    publish,
    finish,
    pageReady,
    pageGone,
    pairStart,
    pairDecide: async (id: string, approve: boolean) => {
      await call("mobile_pair_decide", { id, approve });
      if (approve) {
        approvedAt = ++seq;
        await checkDevices(true);
      }
    },
    devices,
    unpair: async (id: string) => {
      await call("mobile_device_revoke", { id });
      await checkDevices(true);
    },
  };
}

export type MobileRelay = ReturnType<typeof createRelay>;
