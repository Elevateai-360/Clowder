// Keys out of logs: one helper for the startup log (main.cjs), the host's console, audit summaries and error text
// sent to the page. Plain CommonJS so main.cjs can load it before anything else; src/lib/redact.ts re-exports it for
// the TypeScript side (bundled into host.cjs).

const MASK = "[redacted]";
// A name that says it holds a secret, ending on the word: api_key, X-Api-Key, access_token, client_secret, password,
// Authorization, session_id, X-Amz-Signature… Not author, keyboard, monkey, or input_tokens (a count).
const NAME =
  "[A-Za-z0-9_.-]*?(?:(?<!mon|tur|hoc|joc|whis|don)key|token|secret|passw(?:or)?d|pwd|auth(?:orization)?|session(?:_?id)?|signature|credentials?)(?![A-Za-z])";

const RULES = [
  // escaped JSON inside a string: {\"access_token\":\"…\"}
  [new RegExp(`(\\\\+")(${NAME})(\\\\+")(\\s*:\\s*)(\\\\+")(?:(?!\\\\+")[^\\r\\n])*(\\\\+")`, "gi"), (_m, a, name, b, sep, c, d) => `${a}${name}${b}${sep}${c}${MASK}${d}`],
  // "api_key": "…", 'token': '…' and { token: '…' } (JSON, JS objects, Node's printout of them)
  [new RegExp(`(["']?)\\b(${NAME})\\1(\\s*:\\s*)(["'])(?:(?!\\4)[^\\\\\\n]|\\\\.)*\\4`, "gi"), (_m, q, name, sep, v) => `${q}${name}${q}${sep}${v}${MASK}${v}`],
  // ?api_key=…, &token=…, password=…, password="…", api_key='…' (query strings, form bodies, key=value lines)
  [
    new RegExp(`(^|[?&;,\\s{("'])(${NAME})=(?!\\[redacted\\])(?!(?:Bearer|Basic|Token)\\s)("[^"\\r\\n]*"|'[^'\\r\\n]*'|[^&\\s"',;)}]+)`, "gim"),
    (_m, lead, name, value) => `${lead}${name}=${value[0] === '"' || value[0] === "'" ? value[0] + MASK + value[0] : MASK}`,
  ],
  // header lines: "x-api-key: …", "token: …", "Authorization: Bearer …" (each line of a multi-line block)
  [new RegExp(`^([ \\t]*)(${NAME})([ \\t]*:[ \\t]*)(?!\\[redacted\\])(?!["'{\\[])[^\\r\\n]+`, "gim"), (_m, lead, name, sep) => `${lead}${name}${sep}${MASK}`],
  // an Authorization value in the middle of a line
  [/(authorization\s*[:=]\s*)(Bearer|Basic|Token)\s+(?!\[redacted\])\S+/gi, (_m, lead, kind) => `${lead}${kind} ${MASK}`],
  // Bearer / Basic values that look like credentials (not "Bearer tokens are…")
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, `Bearer ${MASK}`],
  [/\bBasic\s+[A-Za-z0-9+/]{16,}={0,2}/g, `Basic ${MASK}`],
  // known key shapes
  [/\bsk-[A-Za-z0-9_-]{8,}/g, MASK],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, MASK],
  [/\bxox[abpr]-[A-Za-z0-9-]{6,}/g, MASK],
  [/\bxapp-[A-Za-z0-9-]{6,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, MASK],
  [/\bpdl_(?:live|sdbx)_[A-Za-z0-9_]{8,}/g, MASK],
  [/\bsb_secret_[A-Za-z0-9_-]{8,}/g, MASK],
  [/\bsbp_[A-Za-z0-9]{16,}/g, MASK],
  // JWTs: three base64url parts, the first a JSON header ("eyJ")
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, MASK],
  // a vault reference
  [/\bvault:[A-Za-z0-9_-]+/g, MASK],
  // a password inside any address: postgres://user:pass@host, https://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)(?!\[redacted\])[^\s@/]+@/gi, `$1${MASK}@`],
  // an OAuth code coming back in an address
  [/([?&#]code=)(?!\[redacted\])[^&\s#"']+/g, `$1${MASK}`],
];

/**
 * The text with secrets masked: values of secret-named parameters, pairs and header lines, Bearer/Basic values, and
 * known key shapes (sk-…, sk_live_…, xox?-…, xapp-…, gh?_…, github_pat_…, AKIA…, AIza…, pdl_…, sb_secret_…, sbp_…,
 * JWTs, user:pass@ in addresses, OAuth codes). Anything else passes through unchanged.
 * @param {unknown} text
 * @returns {string}
 */
function redact(text) {
  let out = typeof text === "string" ? text : String(text);
  for (const [re, to] of RULES) out = out.replace(re, /** @type {any} */ (to));
  return out;
}

module.exports = { redact };
