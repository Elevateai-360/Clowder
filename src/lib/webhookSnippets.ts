/** How to check a Clowder-Signature, shown by the Outgoing events form (and checked in outgoingEvents.check.ts). */
export const NODE_SNIPPET = `import crypto from "node:crypto";
// rawBody: the request body exactly as received (a string)
function verify(rawBody, header, secret) {
  // header: "t=<unix seconds>,v1=<hex>"
  const parts = Object.fromEntries(String(header || "").split(",").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  const t = parts.t, v1 = parts.v1;
  if (!t || !v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than 5 minutes
  const mac = crypto.createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex");
  return mac.length === v1.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(v1));
}`;

export const PY_SNIPPET = `import hashlib, hmac, time
# raw_body: the request body exactly as received (bytes)
def verify(raw_body: bytes, header: str, secret: str) -> bool:
    # header: "t=<unix seconds>,v1=<hex>"
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    if "t" not in parts or "v1" not in parts:
        return False
    if abs(time.time() - int(parts["t"])) > 300:  # older than 5 minutes
        return False
    mac = hmac.new(secret.encode(), parts["t"].encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, parts["v1"])`;
