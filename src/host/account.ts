/// <reference types="node" />
/**
 * The Clowder account: one Google sign-in = one user ID (Supabase Auth).
 *
 * Runs in the main process only. The page can't reach the network (CSP), and
 * the session token never goes to it: the page sees the user's name, email
 * and picture, nothing more.
 *
 * Sign-in: supabase-js builds a Google sign-in link with PKCE; we open it in
 * the system browser and catch the redirect on a one-shot listener at
 * http://127.0.0.1:53682/auth/callback, then trade the code for a session.
 * The session is stored encrypted with the OS keychain (userData/account.json).
 *
 * Offline: once signed in, the stored user is trusted until Supabase says the
 * session is gone (signed out elsewhere, account deleted), so the app keeps
 * working without a connection.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./accountConfig";
import { serveCallback } from "./localGuard";

export const CALLBACK_PORT = 53682;
const CALLBACK_PATH = "/auth/callback";
const REDIRECT = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`;
const SIGN_IN_TIMEOUT = 5 * 60_000;
const AVATAR_MAX = 256 * 1024;

export interface AccountUser {
  id: string;
  email: string;
  name: string;
  /** a data: URL (the page can't load remote images) */
  avatar?: string;
}

export interface AccountStatus {
  /** false in builds without a Supabase project: no sign-in required */
  configured: boolean;
  user: AccountUser | null;
  /** waiting for the browser to come back */
  signingIn: boolean;
  /** the Google sign-in page, while waiting: to paste into a browser if none opened */
  link?: string;
  error?: string;
}

interface Saved {
  storage: Record<string, string>;
  user: AccountUser | null;
}

interface Deps {
  dir: string;
  encrypt: (text: string) => { enc: boolean; data: string };
  decrypt: (entry: { enc: boolean; data: string }) => string;
  openExternal: (url: string) => void;
  log: (line: string) => void;
  onChange: (status: AccountStatus) => void;
  /** the signed-in user changed or signed out: drop anything cached for the old one */
  onUserChange?: () => void;
}

let deps: Deps | null = null;
let file = "";
let saved: Saved = { storage: {}, user: null };
let client: SupabaseClient | null = null;
let signingIn = false;
let link: string | undefined;
let lastError: string | undefined;
let pending: { server: http.Server; timer: NodeJS.Timeout; settle: (error?: string) => void } | null = null;

const url = () => (process.env.CLOWDER_SUPABASE_URL ?? SUPABASE_URL).trim().replace(/\/+$/, "");
/** The Supabase project URL (the phone reaches the same project; it goes into the pairing QR). */
export const accountUrl = () => url();
const key = () => (process.env.CLOWDER_SUPABASE_KEY ?? SUPABASE_PUBLISHABLE_KEY).trim();
// https, or a local Supabase (`supabase start`) on this machine
export const accountConfigured = () => /^(https:\/\/[\w.-]+|http:\/\/(127\.0\.0\.1|localhost):\d+)$/.test(url()) && key().length > 20;

function load(): Saved {
  try {
    const parsed = JSON.parse(deps!.decrypt(JSON.parse(fs.readFileSync(file, "utf8")) as { enc: boolean; data: string })) as Saved;
    return { storage: parsed.storage ?? {}, user: parsed.user ?? null };
  } catch (error) {
    // no file yet is normal; anything else means the saved sign-in is lost, so say why
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") deps?.log(`account: couldn't read the saved sign-in: ${error instanceof Error ? error.message : String(error)}`);
    return { storage: {}, user: null };
  }
}

function save(): void {
  try {
    // write then swap, so a crash mid-save never leaves a half-written file (which would sign the user out)
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(deps!.encrypt(JSON.stringify(saved))), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    deps?.log(`account: could not save: ${String(error)}`);
  }
}

export function accountStatus(): AccountStatus {
  return { configured: accountConfigured(), user: saved.user, signingIn, ...(signingIn && link ? { link } : {}), ...(lastError ? { error: lastError } : {}) };
}

const emit = () => deps?.onChange(accountStatus());

async function avatarData(src: unknown): Promise<string | undefined> {
  if (typeof src !== "string" || !/^https:\/\//.test(src)) return undefined;
  try {
    const res = await fetch(src, { signal: AbortSignal.timeout(8000) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !/^image\/(png|jpe?g|webp|gif)/.test(type)) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > AVATAR_MAX) return undefined;
    return `data:${type.split(";")[0]};base64,${buf.toString("base64")}`;
  } catch {
    return undefined;
  }
}

async function setUser(user: User | null): Promise<void> {
  const changed = (saved.user?.id ?? null) !== (user?.id ?? null);
  // cleared before and after: the session is already the new user's while the avatar loads
  if (changed) deps?.onUserChange?.();
  if (!user) {
    saved.user = null;
  } else {
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const name = String(meta.full_name ?? meta.name ?? "").trim() || (user.email ?? "").split("@")[0] || "You";
    const sameUser = saved.user?.id === user.id;
    saved.user = {
      id: user.id,
      email: (user.email ?? "").toLowerCase(),
      name,
      avatar: sameUser && saved.user?.avatar ? saved.user.avatar : await avatarData(meta.avatar_url ?? meta.picture),
    };
  }
  save();
  if (changed) deps?.onUserChange?.();
  emit();
}

/** Start once at launch. Safe to call when accounts aren't configured. */
export function initAccount(d: Deps): void {
  deps = d;
  file = path.join(d.dir, "account.json");
  saved = load();
  const hasSession = Object.keys(saved.storage).some((k) => k.endsWith("-auth-token"));
  d.log(`account: start, ${saved.user ? `signed in as ${saved.user.id}` : "signed out"}, saved session: ${hasSession ? "yes" : "no"}`);
  if (!accountConfigured()) return;
  client = createClient(url(), key(), {
    auth: {
      flowType: "pkce",
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage: {
        getItem: (k) => saved.storage[k] ?? null,
        setItem: (k, v) => {
          saved.storage[k] = v;
          save();
        },
        removeItem: (k) => {
          delete saved.storage[k];
          save();
        },
      },
    },
  });
  client.auth.onAuthStateChange((event, session) => {
    d.log(`account: ${event}${session?.user ? ` (${session.user.id})` : ""}`);
    // signed out here, elsewhere, or the account is gone: back to the sign-in screen
    if (event === "SIGNED_OUT") {
      deps?.onUserChange?.();
      void setUser(null);
    }
    else if ((event === "SIGNED_IN" || event === "USER_UPDATED") && session?.user) void setUser(session.user);
  });
  // a stored user with no session left (e.g. the file was copied from another computer)
  if (saved.user && !hasSession) void setUser(null);
}

/**
 * Run a code exchange and, unless it worked, put back the PKCE verifier Supabase deletes when an exchange fails or
 * throws: otherwise a junk callback would spoil the real one that comes after it.
 */
export async function keepVerifier<R>(storage: Record<string, string>, persist: () => void, exchange: () => Promise<R>, worked: (r: R) => boolean): Promise<R> {
  const verifiers = Object.entries(storage).filter(([k]) => k.includes("code-verifier"));
  let ok = false;
  try {
    const r = await exchange();
    ok = worked(r);
    return r;
  } finally {
    if (!ok && verifiers.length) {
      for (const [k, v] of verifiers) storage[k] = v;
      persist();
    }
  }
}

/** Who is signed in (id, email, name), or null. */
export function accountUser(): AccountUser | null {
  return saved.user;
}

/** The signed-in Supabase client, for the sharing calls. */
export function accountClient(): SupabaseClient | null {
  return client && saved.user ? client : null;
}

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="font-weight:600">${title}</h2><p style="color:#aaa">${text}</p></div>`;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Open Google sign-in in the browser; resolves when the user is signed in (or it fails). */
export async function signIn(): Promise<AccountStatus> {
  if (!client) throw new Error("Accounts aren't set up in this build.");
  cancelSignIn();
  lastError = undefined;

  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: "select_account" } },
  });
  if (error || !data?.url) throw new Error(error?.message ?? "Couldn't start Google sign-in.");

  signingIn = true;
  emit();

  await new Promise<void>((resolve) => {
    let done = false;
    const settle = (message?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // close() alone keeps keep-alive sockets open, so a retry's callback could land on
      // this finished listener and hang; drop every connection with it
      server.close();
      server.closeAllConnections();
      pending = null;
      signingIn = false;
      lastError = message;
      emit();
      resolve();
    };
    // replies come from the browser's redirect to this computer. Supabase's redirect carries no state of ours: the PKCE
    // verifier kept in this process plays its part (a code from anyone else's sign-in can't be exchanged here). A reply
    // without a code, or with a code that doesn't work, shows an error page but doesn't end the attempt, so a stray or
    // forged one can't cancel the user's sign-in: it ends on success, timeout or Cancel.
    const server = serveCallback({
      port: CALLBACK_PORT,
      path: CALLBACK_PATH,
      state: null,
      refused: (why) => page("Sign-in didn't finish", `${escape(why)} You can close this tab.`),
      onDone: (message) => settle(message),
      handle: async (at) => {
        const code = at.searchParams.get("code");
        const failure = at.searchParams.get("error_description") ?? at.searchParams.get("error");
        if (!code) return { done: false, page: page("Sign-in didn't finish", escape(failure ?? "No sign-in code came back.") + " You can close this tab and try again in Clowder.") };
        const didntFinish = (why: string) => ({ done: false, page: page("Sign-in didn't finish", escape(why) + " You can close this tab and try again in Clowder.") });
        let result: Awaited<ReturnType<SupabaseClient["auth"]["exchangeCodeForSession"]>>;
        try {
          result = await keepVerifier(saved.storage, save, () => client!.auth.exchangeCodeForSession(code), (r) => !r.error && !!r.data.user);
        } catch (e) {
          return didntFinish(e instanceof Error ? e.message : String(e));
        }
        if (result.error || !result.data.user) return didntFinish(result.error?.message ?? "No session came back.");
        // the session exists from here on: a failure to note the user is logged, not shown as a failed sign-in
        await setUser(result.data.user).catch((e: unknown) => deps?.log(`account: signed in, but noting the user failed: ${String(e)}`));
        return { done: true, page: page("You're signed in", "You can close this tab and go back to Clowder.") };
      },
    });
    const timer = setTimeout(() => settle("Sign-in timed out. Try again."), SIGN_IN_TIMEOUT);
    pending = { server, timer, settle };
    server.on("error", (e: NodeJS.ErrnoException) =>
      settle(e.code === "EADDRINUSE" ? `Port ${CALLBACK_PORT} is busy, so Clowder can't catch the sign-in. Close whatever uses it and try again.` : e.message),
    );
    server.listen(CALLBACK_PORT, "127.0.0.1", () => {
      link = data.url;
      emit();
      deps?.log("account: opening Google sign-in in the browser");
      deps?.openExternal(data.url);
    });
  });

  return accountStatus();
}

export function cancelSignIn(): void {
  pending?.settle();
}

/** Sign out here (and end the session on the server when online). Local agents and threads stay. */
export async function signOut(): Promise<AccountStatus> {
  deps?.log("account: signed out from the app");
  cancelSignIn();
  try {
    await client?.auth.signOut({ scope: "local" });
  } catch (error) {
    deps?.log(`account: sign-out call failed (cleared locally anyway): ${String(error)}`);
  }
  saved = { storage: {}, user: null };
  deps?.onUserChange?.();
  save();
  lastError = undefined;
  emit();
  return accountStatus();
}

export function stopAccount(): void {
  cancelSignIn();
  void client?.auth.stopAutoRefresh();
}
