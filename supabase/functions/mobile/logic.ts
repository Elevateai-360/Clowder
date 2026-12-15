// Pure rules of the `mobile` Edge Function: pairing, the phone's feed, commands. No Deno or jsr
// imports here, so the check can run under node. index.ts wires Deps to the real database.
// Never log a token, a code or a request body from this file.

export interface PairingRow {
  id: string;
  owner: string;
  desktop_id: string;
  code_hash: string;
  state: "pending" | "claimed" | "approved" | "declined" | "expired";
  device_name: string | null;
  platform: string | null;
  device_id: string | null;
  token_delivered: boolean;
  expires_at: string;
}

export interface DeviceRow {
  id: string;
  owner: string;
  desktop_id: string;
  token_hash: string | null;
  revoked_at: string | null;
  last_seen_at: string | null;
}

export interface CommandRow {
  id: string;
  owner: string;
  desktop_id: string;
  device_id: string;
  op_id: string;
  kind: string;
  target: string | null;
  expected: unknown;
  note: string | null;
  state: string;
  result: string | null;
  created_at: string;
}

export type NewCommand = Omit<CommandRow, "id" | "state" | "result" | "created_at">;

export interface Deps {
  now(): number;
  randomToken(): string;
  /** Per-device call counts for the rate limit; one Map lives as long as the instance. */
  rate: Map<string, { start: number; n: number }>;
  pairingByCodeHash(hash: string): Promise<PairingRow | null>;
  pairingById(id: string): Promise<PairingRow | null>;
  /** pending -> claimed; false when it was no longer pending. */
  claimPairing(id: string, deviceName: string, platform: string): Promise<boolean>;
  /** Atomic: for an approved, undelivered pairing, marks it delivered and stores the hash on its device. Null otherwise. */
  deliverToken(pairingId: string, tokenHash: string): Promise<{ device_id: string; desktop_id: string } | null>;
  deviceByTokenHash(hash: string): Promise<DeviceRow | null>;
  touchDevice(id: string): Promise<void>;
  snapshot(owner: string, desktopId: string): Promise<{ payload: unknown; published_at: string } | null>;
  events(owner: string, desktopId: string, limit: number): Promise<unknown[]>;
  /** Only this device's commands, newest first. */
  commands(deviceId: string, limit: number): Promise<CommandRow[]>;
  commandByOp(deviceId: string, opId: string): Promise<CommandRow | null>;
  /** null when (device, opId) already exists. */
  insertCommand(c: NewCommand): Promise<CommandRow | null>;
  updateDevice(id: string, patch: Record<string, unknown>): Promise<void>;
  revokeDevice(id: string): Promise<void>;
}

type Reply = { status: number; body: unknown };

export const ONLINE_MS = 150_000;
export const COMMAND_EXPIRY_MS = 30 * 60_000;
export const DECIDE_GRACE_MS = 5 * 60_000;
export const RATE_PER_MINUTE = 60;
export const NOTE_MAX = 2000;
export const COMMAND_KINDS = [
  "task.approve", "task.request_changes", "approval.approve", "approval.deny", "question.answer", "agent.pause", "agent.resume",
] as const;

const reply = (status: number, body: unknown): Reply => ({ status, body });
const revoked = () => reply(401, { error: "revoked" });

export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, "");
}

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes as base64url. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export async function handle(route: string, body: unknown, deviceToken: string | null, deps: Deps): Promise<Reply> {
  const r = route.includes("/mobile/") ? route.slice(route.indexOf("/mobile/") + "/mobile/".length) : route;
  const clean = r.replace(/^\/+|\/+$/g, "");
  const b = isObj(body) ? body : {};

  if (clean === "pair/claim") return claim(b, deps);
  if (clean === "pair/status") return status(b, deps);
  if (!["feed", "command", "device/push", "device/unpair"].includes(clean)) return reply(404, { error: "unknown" });

  // Device routes: the token must match a device that has not been revoked.
  if (!deviceToken) return revoked();
  const device = await deps.deviceByTokenHash(await sha256Hex(deviceToken));
  if (!device || device.revoked_at) return revoked();
  if (!allow(device.id, deps)) return reply(429, { error: "slow down" });

  switch (clean) {
    case "feed":
      return feed(device, deps);
    case "command":
      return command(device, b, deps);
    case "device/push":
      return push(device, b, deps);
    default:
      await deps.revokeDevice(device.id);
      return reply(200, { ok: true });
  }
}

function allow(deviceId: string, deps: Deps): boolean {
  const now = deps.now();
  const cur = deps.rate.get(deviceId);
  if (!cur || now - cur.start >= 60_000) {
    deps.rate.set(deviceId, { start: now, n: 1 });
    return true;
  }
  cur.n += 1;
  return cur.n <= RATE_PER_MINUTE;
}

async function claim(b: Record<string, unknown>, deps: Deps): Promise<Reply> {
  const { code, deviceName, platform } = b;
  if (!str(code) || !str(deviceName) || (platform !== "android" && platform !== "ios")) return reply(400, { error: "bad request" });
  const pairing = await deps.pairingByCodeHash(await sha256Hex(normalizeCode(code)));
  if (!pairing) return reply(404, { error: "unknown" });
  if (pairing.state !== "pending") return reply(pairing.state === "expired" ? 410 : 409, { error: pairing.state === "expired" ? "expired" : "used" });
  if (deps.now() > Date.parse(pairing.expires_at)) return reply(410, { error: "expired" });
  if (!(await deps.claimPairing(pairing.id, deviceName.slice(0, 80), platform))) return reply(409, { error: "used" });
  return reply(200, { pairingId: pairing.id });
}

async function status(b: Record<string, unknown>, deps: Deps): Promise<Reply> {
  if (!str(b.pairingId)) return reply(400, { error: "bad request" });
  // ids are uuids in the database; anything else would be a query error, not "not found"
  if (!isUuid(b.pairingId)) return reply(404, { error: "unknown" });
  const p = await deps.pairingById(b.pairingId);
  if (!p) return reply(404, { error: "unknown" });
  if (p.state === "declined") return reply(200, { state: "declined" });
  if (p.state === "expired") return reply(200, { state: "expired" });
  if (p.state === "approved") {
    if (p.token_delivered || !p.device_id) return reply(409, { error: "used" });
    const token = deps.randomToken();
    const got = await deps.deliverToken(p.id, await sha256Hex(token));
    if (!got) return reply(409, { error: "used" });
    return reply(200, { state: "approved", token, deviceId: got.device_id, desktopId: got.desktop_id });
  }
  // pending or claimed: the desktop can still decide until expires_at plus its grace
  if (deps.now() > Date.parse(p.expires_at) + DECIDE_GRACE_MS) return reply(200, { state: "expired" });
  return reply(200, { state: "waiting" });
}

async function feed(d: DeviceRow, deps: Deps): Promise<Reply> {
  const now = deps.now();
  await deps.touchDevice(d.id);
  const [snap, events, commands] = await Promise.all([
    deps.snapshot(d.owner, d.desktop_id),
    deps.events(d.owner, d.desktop_id, 100),
    deps.commands(d.id, 20),
  ]);
  const publishedAt = snap?.published_at ?? null;
  return reply(200, {
    snapshot: snap?.payload ?? null,
    publishedAt,
    online: publishedAt !== null && now - Date.parse(publishedAt) <= ONLINE_MS,
    events,
    commands: commands.map((c) => ({
      id: c.id,
      opId: c.op_id,
      kind: c.kind,
      target: c.target,
      note: c.note,
      state: c.state === "pending" && now - Date.parse(c.created_at) > COMMAND_EXPIRY_MS ? "expired" : c.state,
      result: c.result,
      createdAt: c.created_at,
    })),
  });
}

async function command(d: DeviceRow, b: Record<string, unknown>, deps: Deps): Promise<Reply> {
  const { opId, kind, target, expected, note } = b;
  if (!str(opId) || opId.length > 100 || !str(kind) || !(COMMAND_KINDS as readonly string[]).includes(kind) || !str(target) || target.length > 300) {
    return reply(400, { error: "bad request" });
  }
  if (note !== undefined && note !== null && typeof note !== "string") return reply(400, { error: "bad request" });
  const existing = await deps.commandByOp(d.id, opId);
  const row =
    existing ??
    (await deps.insertCommand({
      owner: d.owner,
      desktop_id: d.desktop_id,
      device_id: d.id,
      op_id: opId,
      kind,
      target,
      expected: kind.startsWith("task.") && isObj(expected) ? expected : null,
      note: typeof note === "string" ? note.slice(0, NOTE_MAX) : null,
    })) ??
    (await deps.commandByOp(d.id, opId)); // lost a race with the same opId
  if (!row) return reply(500, { error: "failed" });
  return reply(200, { id: row.id, state: row.state });
}

async function push(d: DeviceRow, b: Record<string, unknown>, deps: Deps): Promise<Reply> {
  const { pushToken, notify } = b;
  if (pushToken !== null && (!str(pushToken) || pushToken.length > 4096)) return reply(400, { error: "bad request" });
  const patch: Record<string, unknown> = { push_token: pushToken };
  if (notify !== undefined) {
    if (!isObj(notify) || ["needsYou", "errors", "routine"].some((k) => typeof notify[k] !== "boolean")) return reply(400, { error: "bad request" });
    patch.notify = { needsYou: notify.needsYou, errors: notify.errors, routine: notify.routine };
  }
  await deps.updateDevice(d.id, patch);
  return reply(200, { ok: true });
}
