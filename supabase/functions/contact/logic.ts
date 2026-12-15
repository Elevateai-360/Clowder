// The website's contact form. Pure: checks the message, applies the flood limit, stores it, emails it.
// Every effect goes through ContactDeps so the checks run under Node with fakes (logic.check.ts).

export type ContactInput = { name: string; email: string; message: string };

export type ContactDeps = {
  recentFrom(ipHash: string, sinceIso: string): Promise<number>;
  save(m: ContactInput & { ipHash: string | null }): Promise<string>;
  markEmailed(id: string): Promise<void>;
  email: ((m: ContactInput) => Promise<boolean>) | null;
  now(): Date;
};

export const LIMIT_PER_HOUR = 5;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

type Field = "name" | "email" | "message";

export type Outcome =
  | { status: 200; body: { ok: true } }
  | { status: 400; body: { error: string; field?: Field } }
  | { status: 429; body: { error: string } };

type Read = { kind: "ok"; input: ContactInput } | { kind: "trap" } | { kind: "bad"; field: Field; error: string };

/** Trims and checks the three fields. `company` is a hidden trap field: people never fill it. */
export function readInput(raw: unknown): Read {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  if (str("company")) return { kind: "trap" };
  const name = str("name");
  const email = str("email");
  const message = str("message");
  if (!name) return { kind: "bad", field: "name", error: "Add your name." };
  if (name.length > 100) return { kind: "bad", field: "name", error: "Keep your name under 100 characters." };
  if (email.length > 254 || !EMAIL_RE.test(email)) return { kind: "bad", field: "email", error: "Check your email address." };
  if (!message) return { kind: "bad", field: "message", error: "Write a message." };
  if (message.length > 5000) return { kind: "bad", field: "message", error: "Keep it under 5,000 characters." };
  return { kind: "ok", input: { name, email, message } };
}

export async function handleContact(raw: unknown, ipHash: string | null, deps: ContactDeps): Promise<Outcome> {
  const read = readInput(raw);
  if (read.kind === "bad") return { status: 400, body: { error: read.error, field: read.field } };
  if (read.kind === "trap") return { status: 200, body: { ok: true } }; // looks sent, stores nothing

  if (ipHash) {
    const since = new Date(deps.now().getTime() - 60 * 60 * 1000).toISOString();
    if ((await deps.recentFrom(ipHash, since)) >= LIMIT_PER_HOUR) {
      return { status: 429, body: { error: "Too many messages from here. Try again in an hour, or email hello@mail.elevateai360.com." } };
    }
  }

  const id = await deps.save({ ...read.input, ipHash });
  // The message is saved either way; a failed email only means it waits in the table.
  if (deps.email) {
    try {
      if (await deps.email(read.input)) await deps.markEmailed(id);
    } catch {
      // kept in the table
    }
  }
  return { status: 200, body: { ok: true } };
}
