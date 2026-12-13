/**
 * Buying Clowder, main-process half: the `billing` Edge Function makes a Paddle checkout or portal
 * link, and this opens it in the browser. The app only names what to buy (the item, plus seats or a
 * pack); prices live on the server.
 */
import { failure } from "./credits";

/** The slice of the signed-in Supabase client used here. */
export interface BillingClient {
  functions: {
    invoke(name: string, opts: { body: Record<string, unknown> }): Promise<{ data: unknown; error: unknown }>;
  };
}

export interface BillingDeps {
  client: () => BillingClient | null;
  openExternal: (url: string) => void;
}

export type CheckoutItem = { item: "crew_plan"; seats: number } | { item: "crew_credits" | "my_credits"; pack: 10 | 25 };

const UNREACHABLE = "Couldn't reach Clowder billing. Try again in a moment.";

async function invoke(d: BillingDeps, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client = d.client();
  if (!client) throw new Error("Sign in to manage billing.");
  let out: { data: unknown; error: unknown };
  try {
    out = await client.functions.invoke("billing", { body });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (out.error) throw await failure(out.error, UNREACHABLE);
  if (!out.data || typeof out.data !== "object") throw new Error(UNREACHABLE);
  return out.data as Record<string, unknown>;
}

/** Open what the function sent, but only a secure web page. */
function open(d: BillingDeps, data: Record<string, unknown>): void {
  const url = data.url;
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error(UNREACHABLE);
  d.openExternal(url);
}

/** Start a purchase: opens the checkout page in the browser. */
export async function checkout(d: BillingDeps, item: CheckoutItem): Promise<void> {
  open(d, await invoke(d, { action: "checkout", ...item }));
}

/** Change the number of seats on the Crew plan. */
export async function changeSeats(d: BillingDeps, seats: number): Promise<void> {
  await invoke(d, { action: "seats", seats });
}

/** Open the page where the captain manages the subscription, payment method and receipts. */
export async function portal(d: BillingDeps): Promise<void> {
  open(d, await invoke(d, { action: "portal" }));
}

/** Ask the server to pick up payments it hasn't applied yet; returns how many it applied. */
export async function recover(d: BillingDeps): Promise<number> {
  const n = (await invoke(d, { action: "status" })).applied;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/** What the page sent for a purchase, cut down to a known item; anything else is refused. */
export function cleanCheckout(raw: unknown): CheckoutItem {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (o.item === "crew_plan") return { item: "crew_plan", seats: cleanSeats(o.seats) };
  if ((o.item === "crew_credits" || o.item === "my_credits") && (o.pack === 10 || o.pack === 25)) return { item: o.item, pack: o.pack };
  throw new Error("Pick something to buy.");
}

export function cleanSeats(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 2 || raw > 500) throw new Error("Pick how many seats you need.");
  return raw;
}
