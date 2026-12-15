// Pure rules of the `mobile-push` Edge Function: which phones get an Android push for a relay event.
// No Deno or jsr imports here, so the check can run under node. index.ts wires Deps to the database
// and to FCM (fcm.ts). Never log a push token, an event title or a body from this file.

export interface EventRow {
  id?: string;
  owner: string;
  desktop_id: string;
  kind: string;
  agent: string | null;
  title: string | null;
  body?: string | null;
  ref: string | null;
}

export interface DeviceRow {
  id: string;
  owner: string;
  desktop_id: string;
  platform: string | null;
  push_token: string | null;
  notify: { needsYou?: boolean; errors?: boolean; routine?: boolean } | null;
  revoked_at: string | null;
}

export interface Push {
  deviceId: string;
  token: string;
  title: string;
  body: string;
  data: { ref: string };
}

export type SendResult = "ok" | "unregistered" | "failed";

export interface PushDeps {
  /** The expected MOBILE_PUSH_SECRET, or null when unset. */
  expectedSecret: string | null;
  /** True when the FCM service account is configured. */
  fcmReady: boolean;
  devices: (owner: string, desktopId: string) => Promise<DeviceRow[]>;
  send: (push: Push) => Promise<SendResult>;
  clearPushToken: (deviceId: string, token: string) => Promise<void>;
}

/** Constant-time string compare (over the longer length, so the length does not short-circuit). */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const PUSH_KINDS = new Set(["needs-you", "error", "routine"]);

function wants(kind: string, notify: DeviceRow["notify"]): boolean {
  const n = notify ?? {};
  if (kind === "needs-you") return n.needsYou !== false;
  if (kind === "error") return n.errors !== false;
  if (kind === "routine") return n.routine === true;
  return false; // reply, task and anything unknown never push
}

/** Android pushes for one event. Lock-screen text is the agent name and the event title; the event body is never sent. */
export function pushFor(event: EventRow, devices: DeviceRow[]): Push[] {
  const out: Push[] = [];
  for (const d of devices) {
    if (d.owner !== event.owner || d.desktop_id !== event.desktop_id) continue;
    if (d.revoked_at || d.platform !== "android" || !d.push_token) continue;
    if (!wants(event.kind, d.notify)) continue;
    out.push({
      deviceId: d.id,
      token: d.push_token,
      title: event.agent ?? "Clowder",
      body: event.title ?? "",
      data: { ref: event.ref ?? "" },
    });
  }
  return out;
}

function eventOf(payload: unknown): EventRow | null {
  const rec = (payload as { record?: unknown } | null)?.record as Record<string, unknown> | undefined;
  if (!rec || typeof rec.owner !== "string" || typeof rec.desktop_id !== "string" || typeof rec.kind !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return { owner: rec.owner, desktop_id: rec.desktop_id, kind: rec.kind, agent: str(rec.agent), title: str(rec.title), ref: str(rec.ref) };
}

export async function handle(payload: unknown, secret: string | null, deps: PushDeps): Promise<{ status: number; body: unknown }> {
  if (!deps.expectedSecret || !deps.fcmReady) return { status: 503, body: { error: "Push is not configured." } };
  if (!secret || !safeEqual(secret, deps.expectedSecret)) return { status: 401, body: { error: "Unauthorized." } };
  const event = eventOf(payload);
  if (!event) return { status: 400, body: { error: "Bad payload." } };
  if (!PUSH_KINDS.has(event.kind)) return { status: 200, body: { sent: 0 } };

  const pushes = pushFor(event, await deps.devices(event.owner, event.desktop_id));
  let sent = 0;
  for (const p of pushes) {
    const r = await deps.send(p);
    if (r === "ok") sent++;
    else if (r === "unregistered") await deps.clearPushToken(p.deviceId, p.token);
  }
  return { status: 200, body: { sent } };
}
