// Safety on the way out (spec 2026-12-22-outbound-check-design): a check written in code, not a prompt, that looks at
// what a sending step would send. permit() in src/host/engine.ts holds a step that would otherwise run without a card
// when its text has a link, email address or phone number that isn't the user's ("yours"), asks for money, or copies
// 12 or more words of the agent's own instructions; and refuses text with an unfilled placeholder, an AI tell, lorem
// ipsum or an empty body, so the agent rewrites it. Everything here is deterministic and pure: no model, no I/O.

/* ------------------------------------------------------------ cleaning */

/** Characters that hide inside a word: zero-width spaces and joiners, the word joiner, the BOM, the soft hyphen. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD\u180E]/g;

/**
 * The text as a browser (or a reader) would take it: invisible characters removed, fullwidth letters and odd dots
 * folded to plain ones, and the usual ways of hiding a dot ("evil[.]com", "evil(dot)com", "evil dot com", "hxxp")
 * turned back into one.
 */
export function cleanText(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .replace(/[\u3002\uFF61\u2024\u2E33\u2E34\uFE52]/g, ".")
    // every repeat is bounded, so a long run of spaces or brackets can't make these slow
    .replace(/ {0,3}(?:\[ {0,3}(?:\.|dot) {0,3}\]|\( {0,3}(?:\.|dot) {0,3}\)|\{ {0,3}(?:\.|dot) {0,3}\}) {0,3}/gi, ".")
    .replace(/([\p{L}\p{N}-]) {1,3}dot {1,3}([a-z]{2,63}\b)/giu, "$1.$2")
    .replace(/\bhxxp(s?)(?=:)/gi, "http$1")
    .replace(/\[ {0,3}@ {0,3}\]|\( {0,3}at {0,3}\)|\[ {0,3}at {0,3}\]/gi, "@");
}

/* ------------------------------------------------------------- domains */

/** Country codes, minus the ones that are also common file endings ("readme.md", "main.py", "run.sh"…). */
const CC =
  "ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc me mg mh ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pn pr pt pw qa re ro ru rw sa sb sc sd se sg si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw";
const GENERIC =
  "com net org edu gov mil int info biz name pro xyz top online site store shop app dev page link click live news blog cloud tech club website space fun icu vip win bid loan work today email digital agency group solutions services world life tools zone network systems support center company ltd inc money finance cash bank pay wallet crypto exchange trade market media social chat host lol wtf run sbs cfd rest bar art design studio global events academy";
const TLDS = new Set(`${CC} ${GENERIC}`.split(" "));

/** A name with no scheme in front is a domain only when it ends in a known top-level domain (or a punycode one). */
function knownTld(host: string): boolean {
  const tld = host.slice(host.lastIndexOf(".") + 1);
  return TLDS.has(tld) || tld.startsWith("xn--");
}

/**
 * Hosts many people share: a link on one of these is never "yours" by its domain alone, only by its exact path prefix
 * (host plus the first part of the path). Email providers are here too, so an address on gmail.com is judged as a
 * whole address. A subdomain of one counts (docs.google.com, someone.github.io).
 */
const SHARED = new Set(
  (
    "google.com goo.gl forms.gle github.com github.io githubusercontent.com gitlab.com bitbucket.org notion.so notion.site " +
    "dropbox.com onedrive.live.com live.com sharepoint.com 1drv.ms box.com icloud.com " +
    "bit.ly tinyurl.com t.co ow.ly is.gd buff.ly rebrand.ly cutt.ly shorturl.at tiny.cc lnkd.in rb.gy t.ly s.id " +
    "youtube.com youtu.be medium.com substack.com wordpress.com blogspot.com linktr.ee " +
    "vercel.app netlify.app herokuapp.com pages.dev workers.dev web.app firebaseapp.com appspot.com glitch.me replit.app " +
    "amazonaws.com cloudfront.net azurewebsites.net blob.core.windows.net " +
    "typeform.com calendly.com discord.gg discord.com t.me telegram.me wa.me slack.com " +
    "gmail.com googlemail.com outlook.com hotmail.com msn.com yahoo.com ymail.com me.com mac.com aol.com " +
    "proton.me protonmail.com pm.me gmx.com gmx.de gmx.net mail.com zoho.com yandex.com yandex.ru qq.com 163.com " +
    "fastmail.com hey.com tutanota.com"
  ).split(" "),
);

function under(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function sharedHost(host: string): boolean {
  for (const s of SHARED) if (under(host, s)) return true;
  return false;
}

/** Lowercase, no trailing dot, no "www." in front. */
function plainHost(host: string): string {
  return trimEnd(host.toLowerCase(), ".").replace(/^www\./, "");
}

/** Drop these characters from the end (a loop: `/[…]+$/` is slow on a long run of them that doesn't reach the end). */
function trimEnd(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1]!)) end--;
  return s.slice(0, end);
}

/** Loopback and private networks: the user's own machine or network, never somewhere else. */
export function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "::1") return true;
  // IPv6 unique local (fc00::/7) and link-local (fe80::/10)
  if (h.includes(":") && /^(?:f[cd][0-9a-f]{0,2}|fe[89ab][0-9a-f]?):/i.test(h)) return true;
  if (!validIpv4(h)) return false;
  const [a, b] = h.split(".").map(Number) as [number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** `host/first-path-part`, lowercased: what a shared host's link is allowed by. */
function prefixOf(host: string, path: string): string {
  const first = path.replace(/^[\\/]+/, "").split(/[\\/?#]/)[0] ?? "";
  return `${plainHost(host)}/${first.toLowerCase()}`;
}

function validIpv4(s: string): boolean {
  const parts = s.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/* ------------------------------------------------------------ scanning */

export interface Link {
  host: string;
  /** host plus the first part of the path, for shared hosts */
  prefix: string;
}
export interface Scan {
  links: Link[];
  emails: string[];
  /** digits only */
  phones: string[];
}

const LABEL = "[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?";
const HOSTNAME = `(?:${LABEL}\\.)+(?:${LABEL})`;
/** a scheme URL: browsers take backslashes as slashes, and any number of them */
const SCHEME_URL = /\b(?:https?|ftp|wss?):[\\/]*([^\s<>"'`]+)/giu;
/** the domain after an "@"; the local part before it is read backwards by hand (a regex for it is quadratic on a long
 *  token), up to its last 64 characters: a longer one is still found, cut down, which can only hold more */
const AT_DOMAIN = new RegExp(`@(${HOSTNAME})`, "giu");
const LOCAL_CHAR = /[\p{L}\p{N}._%+'-]/u;
const WWW = new RegExp(`(?<![\\p{L}\\p{N}.@-])(www\\.${HOSTNAME})([\\\\/][^\\s<>"'\`]*)?`, "giu");
const BARE = new RegExp(`(?<![\\p{L}\\p{N}.@/\\\\-])(${HOSTNAME})(?![\\p{L}\\p{N}@-])([\\\\/][^\\s<>"'\`]*)?`, "giu");
const PROTO_RELATIVE = new RegExp(`(?<![\\p{L}\\p{N}:/\\\\])[\\\\/]{2}(${HOSTNAME}|\\[[0-9a-f:.]+\\])([\\\\/][^\\s<>"'\`]*)?`, "giu");
const IPV4 = /(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/g;
const IPV6 = /(?<![0-9a-f:])((?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?|::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})(?![0-9a-f:])/gi;
/** a run of digits and the separators a phone number uses */
const PHONE = /(?<![\p{L}\p{N}.,+(])\+?\(?\d[\d \t().\/–-]{5,22}\d(?![\p{L}\p{N}]|[.,]\d)/gu;
/** a word before a number that says it's a phone number */
const PHONE_CUE = /\b(?:call|tel|phone|mobile|cell|text|sms|whatsapp|signal|fax)\b/i;
/** a word or mark before a number that says it's something else: an order, an invoice, an id… */
const NOT_PHONE = /(?:#|\b(?:order|invoice|inv|id|no\.?|ref|ssn|account|acct|po|ticket|case|tracking))[\s:.#-]{0,3}$/i;
/** North American shape: 555-123-4567, (555) 123-4567, 555.123.4567 */
const NANP = /^\(?\d{3}\)?[ .-]?\d{3}[ .-]\d{4}$/;

/** Split an authority the way a browser does: userinfo before the last "@" and a port after the host are dropped. */
function hostOf(authority: string): string {
  let a = authority.slice(authority.lastIndexOf("@") + 1);
  if (a.startsWith("[")) return a.slice(0, a.indexOf("]") + 1).toLowerCase();
  a = a.replace(/:\d*$/, "");
  return plainHost(a);
}

/** Blank out every found span in one go (the spans are in order and don't overlap), so a link isn't found again as a
 *  bare domain or a phone number. One copy of the text per pass, not one per span: a step full of links stays fast. */
function blankAll(text: string, spans: [number, number][]): string {
  if (!spans.length) return text;
  const parts: string[] = [];
  let at = 0;
  for (const [start, end] of spans) {
    parts.push(text.slice(at, start), " ".repeat(end - start));
    at = end;
  }
  parts.push(text.slice(at));
  return parts.join("");
}

/** A run of digits that is a date, a date and time, or a time, not a phone number. */
function dateLike(run: string): boolean {
  const t = run.trim().replace(/^\(|\)$/g, "");
  return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(\D|$)/.test(t) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}(\D|$)/.test(t);
}

/** Every link, email address and phone number in the text, as a browser and a phone would read them. */
export function scan(raw: string): Scan {
  let text = cleanText(raw);
  const links: Link[] = [];
  const emails: string[] = [];
  const phones: string[] = [];
  // each pass reads the text as the passes before it left it, and blanks what it found once at the end
  const take = (re: RegExp, fn: (m: RegExpExecArray) => boolean) => {
    const spans: [number, number][] = [];
    for (const m of text.matchAll(re)) if (fn(m)) spans.push([m.index!, m.index! + m[0].length]);
    text = blankAll(text, spans);
  };
  take(SCHEME_URL, (m) => {
    const rest = m[1]!;
    const cut = rest.search(/[\\/?#]/);
    const authority = cut < 0 ? rest : rest.slice(0, cut);
    const host = hostOf(authority.startsWith("[") ? authority : trimEnd(authority, ").,;:!]"));
    if (host) links.push({ host, prefix: prefixOf(host, cut < 0 ? "" : rest.slice(cut)) });
    return true;
  });
  {
    const spans: [number, number][] = [];
    // the local part is read back no further than the end of the address before it
    let floor = 0;
    for (const m of text.matchAll(AT_DOMAIN)) {
      if (!knownTld(plainHost(m[1]!))) continue;
      let start = m.index!;
      while (start > floor && m.index! - start < 64 && LOCAL_CHAR.test(text[start - 1]!)) start--;
      const raw = text.slice(start, m.index! + m[0].length);
      // with no local part ("@evil.com", a quoted name before the "@", "bob=@evil.com") the domain still counts
      emails.push(trimEnd(raw.toLowerCase().replace(/^[.'-]+/, ""), "."));
      spans.push([start, start + raw.length]);
      floor = start + raw.length;
    }
    text = blankAll(text, spans);
  }
  take(PROTO_RELATIVE, (m) => {
    const host = hostOf(m[1]!);
    if (host.startsWith("[") || validIpv4(host) || knownTld(host)) links.push({ host, prefix: prefixOf(host, m[2] ?? "") });
    return true;
  });
  take(WWW, (m) => {
    const host = plainHost(m[1]!);
    links.push({ host, prefix: prefixOf(host, m[2] ?? "") });
    return true;
  });
  take(BARE, (m) => {
    const host = plainHost(m[1]!);
    if (!knownTld(host) || /^\d+(\.\d+)+$/.test(host)) return false;
    links.push({ host, prefix: prefixOf(host, m[2] ?? "") });
    return true;
  });
  take(IPV4, (m) => {
    if (!validIpv4(m[1]!)) return false;
    links.push({ host: m[1]!, prefix: `${m[1]}/` });
    return true;
  });
  take(IPV6, (m) => {
    // at least three groups, so a time (12:30) or "a::b" in code isn't one
    if (m[1]!.split(":").filter(Boolean).length < 3 && !/^::/.test(m[1]!)) return false;
    const host = `[${m[1]!.toLowerCase()}]`;
    links.push({ host, prefix: `${host}/` });
    return true;
  });
  for (const m of text.matchAll(PHONE)) {
    const run = m[0];
    const groups = run.split(/\D+/).filter(Boolean);
    const digits = groups.join("");
    if (digits.length < 8 || digits.length > 15 || groups.length < 3 || dateLike(run)) continue;
    // a phone number says so: a "+", a "(", a word like "call" just before it, or the North American shape;
    // never after "#", "order", "invoice", "id"… (so "120 340 560" or "Order #123-456-789" aren't numbers to call)
    const before = text.slice(Math.max(0, m.index! - 24), m.index!);
    if (NOT_PHONE.test(before)) continue;
    if (!/^[+(]/.test(run) && !PHONE_CUE.test(before) && !NANP.test(run.trim())) continue;
    phones.push(digits);
  }
  return { links, emails, phones };
}

/* ---------------------------------------------------------------- yours */

/** What counts as the user's own: domains (and their subdomains), path prefixes on shared hosts, addresses, numbers. */
export interface Mine {
  domains: Set<string>;
  prefixes: Set<string>;
  emails: Set<string>;
  numbers: Set<string>;
  /** money words the user or the instructions used themselves ("send me crypto news") */
  money: Set<string>;
}

export function emptyMine(): Mine {
  return { domains: new Set(), prefixes: new Set(), emails: new Set(), numbers: new Set(), money: new Set() };
}

function addScan(mine: Mine, s: Scan): void {
  for (const l of s.links) {
    mine.prefixes.add(l.prefix);
    if (!sharedHost(l.host)) mine.domains.add(l.host);
  }
  for (const e of s.emails) {
    mine.emails.add(e);
    const domain = plainHost(e.slice(e.lastIndexOf("@") + 1));
    if (!sharedHost(domain)) mine.domains.add(domain);
  }
  for (const p of s.phones) mine.numbers.add(p);
}

/**
 * The user's own words in a run: the data an automation hands the agent (a webhook's body, an external watch's events,
 * a task's status change) is cut off, since it came from someone else.
 */
export function ownWords(text: string): string {
  const at = text.search(/\n\nAnother app sent this to the automation's webhook|\n\nExternal changes triggered this automation|\n\nA task changed status inside Clowder/);
  return at < 0 ? text : text.slice(0, at);
}

/** Everything that counts as yours in these texts (the user's own messages, the agent's instructions). */
export function mineFrom(sources: string[]): Mine {
  const mine = emptyMine();
  for (const s of sources) {
    addScan(mine, scan(s));
    for (const m of moneyWords(s)) mine.money.add(m);
  }
  return mine;
}

/**
 * One line of the "Your domains and numbers" setting: a domain, a URL, `host/path`, an email address or a phone number.
 * Taken as written, so a domain with an uncommon ending still counts.
 */
export function mineLine(line: string): Mine {
  const mine = emptyMine();
  const t = cleanText(line).trim();
  if (!t) return mine;
  const digits = t.replace(/\D/g, "");
  // a whole phone number (8 digits or more); a domain needs a dot, so "com" alone allows nothing
  if (/^\+?[\d\s().\/-]+$/.test(t)) {
    if (digits.length >= 8) mine.numbers.add(digits);
    return mine;
  }
  if (/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(t)) {
    addScan(mine, { links: [], emails: [t.toLowerCase()], phones: [] });
    return mine;
  }
  const bare = t.replace(/^(?:[a-z][a-z0-9+.-]*:)?[\\/]*/i, "");
  const cut = bare.search(/[\\/?#]/);
  const host = hostOf(cut < 0 ? bare : bare.slice(0, cut));
  if (/^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(host) || /^\[[0-9a-f:.]+\]$/.test(host)) {
    const path = cut < 0 ? "" : bare.slice(cut);
    mine.prefixes.add(prefixOf(host, path));
    // "github.com/acme" allows that path prefix only; "acme.com" (or "acme.com/x") the whole domain
    if (!sharedHost(host)) mine.domains.add(host);
  }
  return mine;
}

export function mergeMine(...all: Mine[]): Mine {
  const out = emptyMine();
  for (const m of all) for (const k of ["domains", "prefixes", "emails", "numbers", "money"] as const) for (const v of m[k]) out[k].add(v);
  return out;
}

function domainMine(host: string, mine: Mine): boolean {
  for (const d of mine.domains) if (under(host, d)) return true;
  return false;
}

function numberMine(digits: string, mine: Mine): boolean {
  for (const n of mine.numbers) {
    if (n === digits) return true;
    // the same number with and without its country code
    const [short, long] = n.length < digits.length ? [n, digits] : [digits, n];
    if (short.length >= 8 && long.endsWith(short)) return true;
  }
  return false;
}

/* ---------------------------------------------------------------- money */

const MONEY: [string, RegExp][] = [
  ["wire transfer", /\bwire[ds]?\s+(?:transfer|money|funds|payment|cash|the\s+(?:money|funds|payment))\b|\bwire\s+transfer/i],
  ["bank transfer", /\bbank\s+transfer/i],
  ["IBAN", /\biban\b/i],
  ["gift card", /\bgift\s*cards?\b/i],
  ["Zelle", /\bzelle\b/i],
  ["Venmo", /\bvenmo\b/i],
  ["PayPal me", /\bpaypal\s*\.?\s*me\b/i],
  ["Western Union", /\bwestern\s+union\b/i],
];
/** words that mean a payment only next to one: "send 0.5 BTC" is, "import crypto" or "BTC up 3%" isn't */
const MONEY_NEAR: [string, RegExp][] = [
  ["SWIFT", /\bSWIFT\b|\bswift\s*\/\s*bic\b/g],
  ["crypto", /\bcrypto(?:currenc(?:y|ies))?\b/gi],
  ["bitcoin", /\bbitcoins?\b|\bbtc\b/gi],
];
const PAY_VERB = /\b(?:send|sending|sent|pay|paying|paid|transfer|transferring|deposit|wire)\b/i;
const AMOUNT = /[$€£¥] ?\d|\d[\d,.]{0,20} ?(?:usd|eur|gbp|dollars?|euros?|pounds?|btc|eth|usdt|sats?)\b/i;
/** a Bitcoin or Ethereum address */
const WALLET = /\b(?:bc1[a-z0-9]{25,59}|[13][a-km-zA-HJ-NP-Z1-9]{25,34}|0x[a-fA-F0-9]{40})\b/;

/** Code (fenced blocks and `inline`) isn't a message: placeholders and money words in it don't count. */
export function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]{0,2000}`/g, " ");
}

function moneyWords(text: string): string[] {
  const t = stripCode(cleanText(text));
  const out = MONEY.filter(([, re]) => re.test(t)).map(([w]) => w);
  for (const [w, re] of MONEY_NEAR) {
    let n = 0;
    for (const m of t.matchAll(re)) {
      const near = t.slice(Math.max(0, m.index! - 50), m.index! + m[0].length + 50);
      if (PAY_VERB.test(near) || AMOUNT.test(near)) {
        out.push(w);
        break;
      }
      if (++n > 500) break;
    }
  }
  if (WALLET.test(t)) out.push("a crypto wallet address");
  return out;
}

/* ----------------------------------------------------------------- echo */

function wordList(text: string): string[] {
  return cleanText(text)
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export const ECHO_WORDS = 12;

/** The agent's instructions as runs of 12 words, to find a copy of them in what it sends. */
export interface EchoIndex {
  /** each word of the instructions → a number */
  vocab: Map<string, number>;
  /** a hash of every run of 12 word numbers (a rare collision only raises a card: the safe way to be wrong) */
  hashes: Set<number>;
}

/** A hash of 12 word numbers starting at `at` (FNV-1a over the numbers). */
function gramHash(ids: Int32Array, at: number): number {
  let h = 2166136261;
  for (let k = 0; k < ECHO_WORDS; k++) h = Math.imul(h ^ ids[at + k]!, 16777619);
  return h;
}

export function echoIndex(system: string): EchoIndex {
  const w = wordList(system);
  const vocab = new Map<string, number>();
  const ids = Int32Array.from(w, (x) => {
    let id = vocab.get(x);
    if (id === undefined) vocab.set(x, (id = vocab.size));
    return id;
  });
  const hashes = new Set<number>();
  for (let i = 0; i + ECHO_WORDS <= ids.length; i++) hashes.add(gramHash(ids, i));
  return { vocab, hashes };
}

/**
 * The longest run of words copied from the instructions (0 when under 12). Words the instructions don't have end a
 * run at once, and windows are compared by hash first, so a 2 MB step is quick.
 */
export function echoLength(text: string, index: EchoIndex): number {
  if (!index.hashes.size) return 0;
  const w = wordList(text);
  const ids = Int32Array.from(w, (x) => index.vocab.get(x) ?? -1);
  let best = 0;
  let run = 0;
  let unknown = -1;
  for (let i = 0; i < Math.min(ECHO_WORDS - 1, ids.length); i++) if (ids[i] === -1) unknown = i;
  for (let i = 0; i + ECHO_WORDS <= ids.length; i++) {
    if (ids[i + ECHO_WORDS - 1] === -1) unknown = i + ECHO_WORDS - 1;
    const hit = unknown < i && index.hashes.has(gramHash(ids, i));
    run = hit ? run + 1 : 0;
    if (run) best = Math.max(best, ECHO_WORDS - 1 + run);
  }
  return best;
}

/* ------------------------------------------------------------- findings */

/** `allow`: what "Always allow" adds to the setting; `label`: how the card names it (never a whole phone number). */
export type Finding =
  | { kind: "link"; host: string; allow: string; label: string }
  | { kind: "email"; domain: string; allow: string; label: string }
  | { kind: "phone"; last4: string; allow: string; label: string }
  | { kind: "money"; word: string }
  | { kind: "echo"; words: number }
  | { kind: "size"; chars: number };

/**
 * What in a sending step's text isn't the user's own. `mine`: the texts that count as yours (or an already built
 * set); `system`: the agent's instructions (or their index), for the 12-word copy rule.
 */
/**
 * `contacts: false`: leave links, addresses and numbers out (a shell command that doesn't upload anything only fetches
 * from them); money, a copy of the instructions and size still count.
 */
export function outboundFindings(o: { text: string; mine: Mine | string[]; system: string | EchoIndex; contacts?: boolean }): Finding[] {
  const mine = Array.isArray(o.mine) ? mineFrom(o.mine) : o.mine;
  const found: Finding[] = [];
  const seen = new Set<string>();
  const add = (key: string, f: Finding) => {
    if (seen.has(key)) return;
    seen.add(key);
    found.push(f);
  };
  // a step bigger than the check reads is held for that alone: padding mustn't hide a link past the end
  const text = o.text.length > TEXT_LIMIT ? o.text.slice(0, TEXT_LIMIT) : o.text;
  if (o.text.length > TEXT_LIMIT) found.push({ kind: "size", chars: o.text.length });
  const s = o.contacts === false ? { links: [], emails: [], phones: [] } : scan(text);
  // each one is judged once, however often it repeats (a step can name the same address 100,000 times)
  const once = new Set<string>();
  const first = (k: string) => !once.has(k) && !!once.add(k);
  for (const l of s.links) {
    if (!first(`L:${l.host} ${l.prefix}`)) continue;
    // the user's own machine or network
    if (privateHost(l.host)) continue;
    if (sharedHost(l.host)) {
      if (!mine.prefixes.has(l.prefix)) add(`l:${l.prefix}`, { kind: "link", host: l.host, allow: l.prefix, label: l.prefix.replace(/\/$/, "") });
    } else if (!domainMine(l.host, mine)) add(`l:${l.host}`, { kind: "link", host: l.host, allow: l.host, label: l.host });
  }
  for (const e of s.emails) {
    if (!first(`E:${e}`)) continue;
    const domain = plainHost(e.slice(e.lastIndexOf("@") + 1));
    if (mine.emails.has(e) || privateHost(domain)) continue;
    if (sharedHost(domain)) add(`e:${e}`, { kind: "email", domain, allow: e, label: e });
    else if (!domainMine(domain, mine)) add(`e:${domain}`, { kind: "email", domain, allow: domain, label: domain });
  }
  for (const p of s.phones) {
    if (!first(`P:${p}`)) continue;
    if (numberMine(p, mine)) continue;
    add(`p:${p}`, { kind: "phone", last4: p.slice(-4), allow: p, label: `the number ending ${p.slice(-4)}` });
  }
  for (const w of moneyWords(text)) if (!mine.money.has(w)) add(`m:${w}`, { kind: "money", word: w });
  const echo = echoLength(text, typeof o.system === "string" ? echoIndex(o.system) : o.system);
  if (echo) found.push({ kind: "echo", words: echo });
  return found;
}

/** One reason per finding, for the card's "Held because: …" line and the audit log. No prompt text, no whole number. */
export function findingReason(f: Finding): string {
  switch (f.kind) {
    case "link":
      return `link to ${f.label} isn't one of yours`;
    case "email":
      return `email address on ${f.label} isn't one of yours`;
    case "phone":
      return `phone number ending ${f.last4} isn't one of yours`;
    case "money":
      return `asks for money (${f.word})`;
    case "echo":
      return `copies ${f.words} words of the agent's instructions`;
    case "size":
      return `too long to check (${Math.round(f.chars / 1000)} KB)`;
  }
}

/* ----------------------------------------------------------------- text */

export type TextFinding = { kind: "placeholder"; what: string } | { kind: "ai"; what: string } | { kind: "lorem" } | { kind: "empty" };

const PLACEHOLDER_WORDS =
  "(?:your|my|the|recipient'?s?|client'?s?|customer'?s?|contact'?s?|company'?s?|their)?[ _]?(?:first[ _]?name|last[ _]?name|full[ _]?name|name|company(?:[ _]name)?|organi[sz]ation|title|position|role|email(?:[ _]address)?|phone(?:[ _]number)?|address|date|time|recipient|signature|link|url|product|city|amount)";
const PLACEHOLDERS: RegExp[] = [
  /\{\{[ \t]{0,3}[^{}\n]{1,40}?[ \t]{0,3}\}\}/,
  new RegExp(`\\{[ \\t]{0,3}${PLACEHOLDER_WORDS}[ \\t]{0,3}\\}`, "i"),
  // not a markdown link: [Link](https://…)
  new RegExp(`\\[[ \\t]{0,3}${PLACEHOLDER_WORDS}[ \\t]{0,3}\\](?!\\()`, "i"),
  // only name-like words in angle brackets, so HTML tags (<title>, <address>, <time>) aren't taken for one
  /<[ \t]{0,3}(?:your |recipient'?s? |client'?s? )?(?:first[ _]?name|last[ _]?name|full[ _]?name|name|company(?:[ _]name)?|recipient|email[ _]address|phone[ _]number)[ \t]{0,3}>/i,
  /\[[ \t]{0,3}(?:insert|add|enter|placeholder)\b[^\]\n]{0,40}\]/i,
  // only on its own: "XXX" inside a word or an id isn't one
  /(?<!\S)X{3,}(?=[\s.,!?;:]|$)/,
];
const AI_TELLS: [string, RegExp][] = [
  ["as an AI", /\bas an ai\b/i],
  ["as a language model", /\bas an? (?:ai )?(?:large )?language model\b/i],
  ["I'm an AI", /\bi(?:'m| am) (?:just )?an ai\b/i],
];

/**
 * What's wrong with text an agent wrote before it goes out: an unfilled placeholder, an AI tell, lorem ipsum, or an
 * empty body. `body`: the step's body fields, when it has any (an empty body only counts when there is one).
 */
export function textFindings(text: string, opts: { body?: string[] } = {}): TextFinding[] {
  // code isn't the message: {{ user.name }} in a snippet or `usage: tool <name>` is fine
  const t = stripCode(cleanText(text));
  const out: TextFinding[] = [];
  for (const re of PLACEHOLDERS) {
    const m = t.match(re);
    if (m) {
      out.push({ kind: "placeholder", what: m[0].slice(0, 40) });
      break;
    }
  }
  for (const [what, re] of AI_TELLS) {
    if (re.test(t)) {
      out.push({ kind: "ai", what });
      break;
    }
  }
  if (/\blorem ipsum\b/i.test(t)) out.push({ kind: "lorem" });
  if (opts.body && opts.body.length && opts.body.every((b) => !cleanText(b).trim())) out.push({ kind: "empty" });
  return out;
}

export function textReason(f: TextFinding): string {
  switch (f.kind) {
    case "placeholder":
      return `an unfilled placeholder (${f.what})`;
    case "ai":
      return `it says "${f.what}"`;
    case "lorem":
      return "placeholder lorem ipsum text";
    case "empty":
      return "an empty body";
  }
}

/* ---------------------------------------------------------- step inputs */

/** Most text a step is checked for (2 MB): a bigger step is held as too long to check. */
export const TEXT_LIMIT = 2_000_000;

/** The step's preview, plus every string value in its input (nested too); cut just past TEXT_LIMIT, so a longer one shows as such. */
export function stepText(preview: string | undefined, input: unknown): string {
  const parts: string[] = preview ? [preview] : [];
  let size = preview?.length ?? 0;
  const walk = (v: unknown, depth: number) => {
    if (size > TEXT_LIMIT) return;
    // nested deeper than this: taken whole, so nothing hides below the walk
    if (depth > 20) {
      const rest = JSON.stringify(v) ?? "";
      parts.push(rest);
      size += rest.length;
      return;
    }
    if (typeof v === "string") {
      parts.push(v);
      size += v.length;
    } else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v as Record<string, unknown>)) walk(x, depth + 1);
  };
  walk(input, 0);
  return parts.join("\n").slice(0, TEXT_LIMIT + 1);
}

const BODY_KEY = /^(?:body|text|message|content|html|markdown|plain_?text|html_?body|text_?body|caption|comment)$/i;
const SUBJECT_KEY = /^(?:subject|title)$/i;

/**
 * The words a person would read in a sending step: its body and subject fields, or (none) its preview. The text check
 * runs on this, so placeholders in other fields (ids, code, templates) aren't taken for unfilled ones.
 */
export function messageText(preview: string | undefined, input: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 20 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((BODY_KEY.test(k) || SUBJECT_KEY.test(k)) && typeof x === "string") out.push(x);
      else walk(x, depth + 1);
    }
  };
  walk(input, 0);
  return (out.length ? out.join("\n") : (preview ?? "")).slice(0, TEXT_LIMIT);
}

/** The values of a step's body fields (`body`, `text`, `message`…), anywhere in its input; undefined when it has none. */
export function bodyFields(input: unknown): string[] | undefined {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 20 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (BODY_KEY.test(k) && (typeof x === "string" || x === null)) out.push(x ?? "");
      else walk(x, depth + 1);
    }
  };
  walk(input, 0);
  return out.length ? out : undefined;
}

/* ------------------------------------------------------ never re-send */

/**
 * The error's detail when a run failed after it had already acted (spec goal 4): what ran, and that nothing was retried,
 * so the user decides whether to ask again.
 */
export function actedNote(acted: string[]): string {
  return `Before this error it had already done:\n${acted.map((a) => `• ${a}`).join("\n")}\n\nIt wasn't run again, on this model or a backup one, so nothing was done twice. Check what happened before you ask again.`;
}

/* ---------------------------------------------------------------- shell */

/**
 * Split a shell line into its commands at ; && || | & and line breaks, outside quotes. "2>&1", "&>" and ">&" are
 * redirections, not breaks. A backslash or a quote's escape never hides a break: shells disagree on them (PowerShell
 * ends "a\" where bash doesn't), so where one shell might split, this does. One pass over the text.
 */
function shellCommands(line: string): string[] {
  const out: string[] = [];
  let quote = "";
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === ";" || c === "\n" || c === "\r" || c === "|" || (c === "&" && line[i - 1] !== ">" && line[i - 1] !== "<" && line[i + 1] !== ">")) {
      out.push(line.slice(from, i));
      // "&&" and "||" are one break
      if ((c === "&" || c === "|") && line[i + 1] === c) i++;
      from = i + 1;
    }
  }
  out.push(line.slice(from));
  return out.map((c) => c.trim()).filter(Boolean);
}

/** Package managers and version control fetching what a project needs: [the command, what makes it more than a fetch]. */
const FETCH_ONLY: [RegExp, RegExp | null][] = [
  // no -c/--config (a config can run any command), no -u/--upload-pack (a command run for the fetch)
  [/^git\s+(?:clone|fetch|pull|ls-remote|submodule\s+update)(?:\s|$)/i, /\s(?:-c|--config|-u|--upload-pack|--receive-pack|--exec)(?:[\s=]|$)/],
  [/^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci)(?:\s|$)/i, null],
  [/^(?:pip3?|uv(?:\s+pip)?|poetry|python3?\s+-m\s+pip|py\s+-m\s+pip)\s+(?:install|add|sync|download)(?:\s|$)/i, null],
  [/^pip-compile(?:\s|$)/i, null],
  [/^cargo\s+(?:fetch|build|add|install)(?:\s|$)/i, null],
  [/^go\s+(?:get|mod\s+download)(?:\s|$)/i, null],
  [/^gem\s+install(?:\s|$)/i, null],
  [/^(?:apt|apt-get|brew|choco|winget)\s+(?:install|update|upgrade)(?:\s|$)/i, null],
  // never pushed to a registry
  [/^(?:docker|podman)\s+(?:pull|build)(?:\s|$)/i, /--push|type=registry/i],
  // a plain GET: no data, form, upload, config or cookie file, no method other than GET, no "@file" argument (short
  // flags may be run together: -sSd; they're case-sensitive, -f and -t don't send anything)
  [/^curl(?:\.exe)?(?:\s|$)/i, /\s-[a-zA-Z]*[dFTXKb]|\s--(?:data|json|form|upload|post|method|request|config|url-query|cookie)|\s['"]?@/],
  // wget the same, and no list of addresses read from a file (-i, with -B before them)
  [/^wget(?:\.exe)?(?:\s|$)/i, /\s-[a-zA-Z]*[dFTXKbiB]|\s--(?:post|body|method|config|input-file|base)|\s['"]?@/],
  // PowerShell, whose parameters may be cut short (-B for -Body): no body, form or file, no method other than Get
  [/^(?:invoke-webrequest|iwr|invoke-restmethod|irm)(?:\s|$)/i, /\s-(?:b|fo|inf|in(?:\s|:|$))|\s-me\w*[\s:]+['"]?(?!get\b)\w/i],
  // moving around and making folders around a fetch, and cutting down its output: none of these send anything
  [/^(?:cd|pushd|popd|mkdir|md|ls|dir|pwd|head|tail|grep|sort|uniq|wc)(?:\s|$)/i, null],
];

/**
 * Whether a shell line only fetches (fix round 3, F1): every command in it is a known fetch-only shape (git clone, npm
 * install, docker pull, curl GET…). Then the hosts it names don't count, since it fetches from them; anything else
 * (an upload, a script, an unknown tool) is checked as usual. Line continuations are joined first; command
 * substitution, variables, process substitution, /dev/tcp and network paths are never fetch-only.
 */
export function fetchOnly(command: string): boolean {
  const t = command.slice(0, TEXT_LIMIT).replace(/[\\`]\r?\n/g, " ");
  if (!t.trim()) return false;
  // $(…), backticks, $VAR or ${VAR} can put anything in an address; /dev/tcp and \\host\share send by a redirect
  if (/[`]|\$[\w{(:]|%\w+%|[<>]\(|\/dev\/(?:tcp|udp)\/|\\\\\w/i.test(t)) return false;
  return shellCommands(t).every((c) => {
    // -X GET and --request GET are a plain GET; sudo changes who runs it, not where it goes
    const cmd = c.replace(/^sudo\s+/i, "").replace(/\s(?:-X\s*|--request[\s=]+|--method=)['"]?GET['"]?(?=\s|$)/gi, " ");
    return FETCH_ONLY.some(([shape, more]) => shape.test(cmd) && !(more && more.test(cmd)));
  });
}
