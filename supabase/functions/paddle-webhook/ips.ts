// Paddle sends webhooks only from the addresses its `/ips` endpoint lists. That list is the source of
// truth and can change, so it is fetched (and cached for an hour), never hard-coded.

/** The caller's address: the first entry of X-Forwarded-For, which Supabase's gateway sets. */
export function clientIp(forwardedFor: string | null): string | null {
  const first = (forwardedFor ?? "").split(",")[0]?.trim();
  return first ? first : null;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

/** True when `ip` (IPv4) falls inside one of the CIDR blocks. Anything unparseable is refused. */
export function ipAllowed(ip: string | null, cidrs: string[]): boolean {
  if (!ip) return false;
  const addr = ipv4ToInt(ip.replace(/^::ffff:/, ""));
  if (addr === null) return false;
  for (const cidr of cidrs) {
    const [base, bitsText = "32"] = cidr.split("/");
    const net = ipv4ToInt(base);
    const bits = Number(bitsText);
    if (net === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const size = 2 ** (32 - bits);
    if (Math.floor(addr / size) === Math.floor(net / size)) return true;
  }
  return false;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
let cache: { at: number; base: string; cidrs: string[] } | null = null;
const TTL_MS = 60 * 60 * 1000;

/** Paddle's current webhook addresses for this environment (`apiBase` picks sandbox or live). */
export async function paddleIps(apiBase: string, fetchFn: Fetch, nowMs: number): Promise<string[]> {
  if (cache && cache.base === apiBase && nowMs - cache.at < TTL_MS) return cache.cidrs;
  const r = await fetchFn(`${apiBase}/ips`);
  if (!r.ok) throw new Error(`paddle ips ${r.status}`);
  const j = await r.json();
  const cidrs: unknown = j?.data?.ipv4_cidrs;
  if (!Array.isArray(cidrs) || cidrs.length === 0) throw new Error("paddle ips: empty list");
  cache = { at: nowMs, base: apiBase, cidrs: cidrs.map(String) };
  return cache.cidrs;
}
