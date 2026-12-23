/// <reference types="node" />
/**
 * Sign in with ChatGPT: agents run on the user's own ChatGPT plan, no API key.
 *
 * Runs in the main process only. OpenAI's documented flow, without its devkit
 * (the devkit's license is noncommercial; Clowder is MIT):
 *
 *   1. open https://auth.openai.com/api/accounts/authorize in the system browser
 *      (PKCE, state, nonce) and catch the redirect on a one-shot listener at
 *      http://127.0.0.1:1455/auth/callback
 *   2. trade the code for tokens, check the ID token's signature and claims
 *   3. keep the refresh token encrypted in userData/chatgpt.json, and the
 *      one-hour access token in the vault, bound to https://api.openai.com, so
 *      it is only ever sent there (in a `vault:chatgpt` placeholder)
 *   4. refresh before the access token expires, one refresh at a time
 *
 * The first sign-in registers this install with OpenAI and gets back a client
 * id (oaiapp_…); that id and this install's host id are kept across sign-outs.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CHATGPT_BASE_URL, CHATGPT_VAULT_ID } from "../lib/providers";
import { serveCallback } from "./localGuard";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const RESOURCE = CHATGPT_BASE_URL;
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const FIRST_CLIENT = "dynamic_agent_client";
const APP_NAME = "Clowder";
// the first registration must use port 1455; later sign-ins keep it for simplicity
export const CHATGPT_CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";
const REDIRECT = `http://127.0.0.1:${CHATGPT_CALLBACK_PORT}${CALLBACK_PATH}`;
const SIGN_IN_TIMEOUT = 5 * 60_000;
/** refresh when the access token has less than this left */
const REFRESH_MARGIN = 5 * 60_000;
// refresh errors that mean the sign-in is over and the user must sign in again
const TERMINAL = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

export interface ChatGPTStatus {
  /** signed in, and OpenAI allowed this app to use the ChatGPT plan */
  connected: boolean;
  email?: string;
  /** signed in, but plan usage wasn't granted (consent declined or not eligible) */
  planDenied?: boolean;
  signingIn: boolean;
  /** the sign-in page, while waiting: to paste into a browser if none opened */
  link?: string;
  error?: string;
}

interface Saved {
  /** this install, opaque, made once (urn:uuid:…) */
  hostId: string;
  /** the client id OpenAI issued at the first sign-in (oaiapp_…) */
  clientId?: string;
  sub?: string;
  email?: string;
  idToken?: string;
  refreshToken?: string;
  accessExpiresAt?: number;
  scopes?: string[];
}

interface Deps {
  dir: string;
  encrypt: (text: string) => { enc: boolean; data: string };
  decrypt: (entry: { enc: boolean; data: string }) => string;
  setSecret: (id: string, value: string, forUrl: string) => void;
  removeSecret: (id: string) => void;
  openExternal: (url: string) => void;
  log: (line: string) => void;
  onChange: (status: ChatGPTStatus) => void;
}

let deps: Deps | null = null;
let file = "";
let saved: Saved = { hostId: "" };
let signingIn = false;
let link: string | undefined;
let lastError: string | undefined;
let pending: { settle: (error?: string) => void } | null = null;
let refreshing: Promise<void> | null = null;
let timer: NodeJS.Timeout | null = null;

const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64url(crypto.randomBytes(32));

function load(): Saved {
  try {
    const parsed = JSON.parse(deps!.decrypt(JSON.parse(fs.readFileSync(file, "utf8")) as { enc: boolean; data: string })) as Saved;
    if (parsed && typeof parsed.hostId === "string" && parsed.hostId) return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") deps?.log(`chatgpt: couldn't read the saved sign-in: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { hostId: `urn:uuid:${crypto.randomUUID()}` };
}

function save(): void {
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(deps!.encrypt(JSON.stringify(saved))), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    deps?.log(`chatgpt: could not save: ${String(error)}`);
  }
}

const planGranted = () => !!saved.scopes?.includes(PLAN_SCOPE);

export function chatgptStatus(): ChatGPTStatus {
  const signedIn = !!saved.refreshToken;
  return {
    connected: signedIn && planGranted(),
    ...(signedIn && saved.email ? { email: saved.email } : {}),
    ...(signedIn && !planGranted() ? { planDenied: true } : {}),
    signingIn,
    ...(signingIn && link ? { link } : {}),
    ...(lastError ? { error: lastError } : {}),
  };
}

const emit = () => deps?.onChange(chatgptStatus());

export function initChatGPT(d: Deps): void {
  deps = d;
  file = path.join(d.dir, "chatgpt.json");
  saved = load();
  save(); // keeps a new host id from the very first start
  d.log(`chatgpt: start, ${saved.refreshToken ? "signed in" : "signed out"}`);
  // keep the access token fresh while the app runs, so agents never wait on it
  timer = setInterval(() => {
    if (saved.refreshToken) void ensureFresh().catch(() => undefined);
  }, 4 * 60_000);
  timer.unref?.();
  if (saved.refreshToken) void ensureFresh().catch(() => undefined);
}

export function stopChatGPT(): void {
  pending?.settle();
  if (timer) clearInterval(timer);
}

/* ---------------------------------------------------------- ID token check */

let jwks: { at: number; keys: crypto.JsonWebKey[]; revoke?: string } | null = null;

async function discovery(): Promise<{ keys: crypto.JsonWebKey[]; revoke?: string }> {
  if (jwks && Date.now() - jwks.at < 60 * 60_000) return jwks;
  const config = (await (await fetch(DISCOVERY, { signal: AbortSignal.timeout(15_000) })).json()) as { jwks_uri?: string; revocation_endpoint?: string };
  if (!config.jwks_uri || !config.jwks_uri.startsWith(`${ISSUER}/`)) throw new Error("OpenAI's sign-in settings had no key list.");
  const set = (await (await fetch(config.jwks_uri, { signal: AbortSignal.timeout(15_000) })).json()) as { keys?: crypto.JsonWebKey[] };
  jwks = { at: Date.now(), keys: set.keys ?? [], revoke: config.revocation_endpoint?.startsWith(`${ISSUER}/`) ? config.revocation_endpoint : undefined };
  return jwks;
}

/** Check the ID token's signature (OpenAI's published keys) and claims; returns its claims. */
async function verifyIdToken(token: string, clientId: string, nonce: string): Promise<Record<string, unknown>> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("OpenAI sent a malformed ID token.");
  const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as { alg?: string; kid?: string };
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
  const { keys } = await discovery();
  const jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!jwk) throw new Error("OpenAI's ID token was signed with an unknown key.");
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const data = Buffer.from(`${h}.${p}`);
  const sig = Buffer.from(s, "base64url");
  const ok =
    header.alg === "RS256"
      ? crypto.verify("sha256", data, key, sig)
      : header.alg === "ES256"
        ? crypto.verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig)
        : false;
  if (!ok) throw new Error("OpenAI's ID token signature didn't check out.");
  const aud = claims.aud;
  if (claims.iss !== ISSUER) throw new Error("The ID token came from the wrong issuer.");
  if (!(aud === clientId || (Array.isArray(aud) && aud.includes(clientId)))) throw new Error("The ID token was for a different app.");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now() - 60_000) throw new Error("The ID token had expired.");
  if (claims.nonce !== nonce) throw new Error("The ID token didn't match this sign-in.");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("The ID token had no account id.");
  return claims;
}

/* ----------------------------------------------------------------- tokens */

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenCall(body: Record<string, string>): Promise<{ status: number; json: TokenResponse }> {
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  let json: TokenResponse = {};
  try {
    json = (await res.json()) as TokenResponse;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}

/** Keep a token response: the access token goes to the vault, the rest to the encrypted file. */
function keep(json: TokenResponse): void {
  if (!json.access_token) throw new Error("OpenAI sent no access token.");
  deps!.setSecret(CHATGPT_VAULT_ID, json.access_token, RESOURCE);
  if (json.refresh_token) saved.refreshToken = json.refresh_token;
  saved.accessExpiresAt = Date.now() + Math.max(60, json.expires_in ?? 3600) * 1000;
  if (json.scope) saved.scopes = json.scope.split(/\s+/).filter(Boolean);
  save();
}

/** Forget the tokens (not the client id or host id) after OpenAI ended the sign-in. */
function dropTokens(reason: string): void {
  delete saved.refreshToken;
  delete saved.accessExpiresAt;
  delete saved.scopes;
  deps?.removeSecret(CHATGPT_VAULT_ID);
  lastError = reason;
  save();
  emit();
}

/**
 * Make sure the access token in the vault is good for a few more minutes.
 * Agents call this before each request; refreshes never overlap.
 */
export async function ensureFresh(): Promise<void> {
  if (!saved.refreshToken || !saved.clientId) throw new Error("Sign in with ChatGPT again in AI providers → ChatGPT plan.");
  if (!planGranted()) throw new Error("OpenAI didn't allow Clowder to use your ChatGPT plan. Sign in again and allow it, or use another provider.");
  if ((saved.accessExpiresAt ?? 0) - Date.now() > REFRESH_MARGIN) return;
  refreshing ??= (async () => {
    try {
      const { status, json } = await tokenCall({
        grant_type: "refresh_token",
        client_id: saved.clientId!,
        refresh_token: saved.refreshToken!,
        resource: RESOURCE,
      });
      if (status === 200 && json.access_token) {
        keep(json);
        if (lastError) {
          lastError = undefined;
          emit();
        }
        return;
      }
      const code = json.error ?? `HTTP ${status}`;
      deps?.log(`chatgpt: refresh failed: ${code}`);
      if (TERMINAL.has(code)) {
        dropTokens("Your ChatGPT sign-in ended. Sign in again to keep using your plan.");
        throw new Error("Your ChatGPT sign-in ended. Sign in again in AI providers → ChatGPT plan.");
      }
      throw new Error(`Couldn't renew the ChatGPT sign-in (${code}). Try again shortly.`);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/* ---------------------------------------------------------------- sign-in */

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="font-weight:600">${title}</h2><p style="color:#aaa">${text}</p></div>`;
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Open ChatGPT sign-in in the browser; resolves when it finished (or failed). */
export async function signInChatGPT(): Promise<ChatGPTStatus> {
  if (!deps) throw new Error("ChatGPT sign-in isn't available here.");
  pending?.settle();
  lastError = undefined;

  const verifier = random();
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = random();
  const nonce = random();
  const firstTime = !saved.clientId;
  const params = new URLSearchParams({
    client_id: saved.clientId ?? FIRST_CLIENT,
    ext_agent_host_id: saved.hostId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  if (firstTime) params.set("agent_name_hint", APP_NAME);
  else if (saved.idToken) params.set("id_token_hint", saved.idToken);
  const authorizeUrl = `${AUTHORIZE}?${params.toString()}`;

  signingIn = true;
  emit();

  await new Promise<void>((resolve) => {
    let done = false;
    const settle = (message?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      server.close();
      server.closeAllConnections();
      pending = null;
      signingIn = false;
      link = undefined;
      lastError = message;
      emit();
      resolve();
    };
    const finish = async (at: URL): Promise<string | undefined> => {
      if (at.searchParams.get("state") !== state) return "That sign-in reply wasn't for this attempt. Try again.";
      const failure = at.searchParams.get("error");
      if (failure) return failure === "access_denied" ? "Sign-in was cancelled." : at.searchParams.get("error_description") ?? failure;
      const code = at.searchParams.get("code");
      if (!code) return "No sign-in code came back.";
      const issued = at.searchParams.get("client_id") ?? undefined;
      if (firstTime && !issued) return "OpenAI didn't register Clowder. Try again.";
      if (!firstTime && issued && issued !== saved.clientId) return "OpenAI answered for a different app registration, so it was ignored.";
      const clientId = firstTime ? issued! : saved.clientId!;
      const { status, json } = await tokenCall({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource: RESOURCE });
      if (status !== 200 || !json.access_token || !json.refresh_token) return `OpenAI didn't finish the sign-in (${json.error_description ?? json.error ?? `HTTP ${status}`}).`;
      if (!json.id_token) return "OpenAI sent no ID token.";
      const claims = await verifyIdToken(json.id_token, clientId, nonce);
      // a different ChatGPT account than before replaces the old one's tokens entirely
      if (saved.sub && saved.sub !== claims.sub) deps?.log("chatgpt: signed in with a different ChatGPT account");
      saved.clientId = clientId;
      saved.sub = String(claims.sub);
      saved.email = typeof claims.email === "string" ? claims.email : undefined;
      saved.idToken = json.id_token;
      keep(json);
      deps?.log(`chatgpt: signed in${planGranted() ? "" : " (plan usage not granted)"}`);
      return undefined;
    };
    // replies come from the browser's redirect to this computer and must carry this attempt's state: anything else is
    // refused without ending the attempt, so a web page can't cancel or hijack it. A reply with the state is the real
    // one (only the authorize page knows it), so whatever it says ends the attempt.
    const server = serveCallback({
      port: CHATGPT_CALLBACK_PORT,
      path: CALLBACK_PATH,
      state,
      refused: (why) => page("Sign-in didn't finish", `${escape(why)} You can close this tab.`),
      onDone: (message) => settle(message),
      handle: async (at) => {
        const message = await finish(at).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
        if (message) return { done: true, message, page: page("Sign-in didn't finish", `${escape(message)} You can close this tab and try again in Clowder.`) };
        if (!planGranted()) return { done: true, page: page("Signed in, without your plan", "Clowder wasn't allowed to use your ChatGPT plan. Go back to Clowder to try again or pick another provider.") };
        return { done: true, page: page("You're using your ChatGPT plan", "You can close this tab and go back to Clowder.") };
      },
    });
    const timeout = setTimeout(() => settle("Sign-in timed out. Try again."), SIGN_IN_TIMEOUT);
    pending = { settle };
    server.on("error", (e: NodeJS.ErrnoException) =>
      settle(e.code === "EADDRINUSE" ? `Port ${CHATGPT_CALLBACK_PORT} is busy (another app, often Codex, may be signing in). Close it and try again.` : e.message),
    );
    server.listen(CHATGPT_CALLBACK_PORT, "127.0.0.1", () => {
      link = authorizeUrl;
      emit();
      deps?.log("chatgpt: opening ChatGPT sign-in in the browser");
      deps?.openExternal(authorizeUrl);
    });
  });

  return chatgptStatus();
}

export function cancelChatGPT(): void {
  pending?.settle();
}

/** Stop using the plan here: revoke the sign-in at OpenAI and forget the tokens. */
export async function signOutChatGPT(): Promise<ChatGPTStatus & { revoked: boolean }> {
  pending?.settle();
  let revoked = !saved.refreshToken;
  if (saved.refreshToken && saved.clientId) {
    try {
      const { revoke } = await discovery();
      if (revoke) {
        for (let attempt = 0; attempt < 2 && !revoked; attempt++) {
          const res = await fetch(revoke, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: saved.refreshToken, token_type_hint: "refresh_token", client_id: saved.clientId }).toString(),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => null);
          revoked = !!res && res.status === 200;
          if (res && res.status < 500 && !revoked) break;
        }
      }
    } catch (error) {
      deps?.log(`chatgpt: revoke failed: ${String(error)}`);
    }
  }
  // the client id and host id stay: the next sign-in reuses this registration
  delete saved.refreshToken;
  delete saved.accessExpiresAt;
  delete saved.scopes;
  delete saved.idToken;
  delete saved.email;
  deps?.removeSecret(CHATGPT_VAULT_ID);
  lastError = undefined;
  save();
  emit();
  deps?.log(`chatgpt: signed out${revoked ? "" : " (OpenAI didn't confirm the revoke)"}`);
  return { ...chatgptStatus(), revoked };
}
