// "Hey Chief" always-confirm list (spec §6): in a voice request, sending, deleting, paying, posting,
// sharing and changing account settings always raise an approval card. The host only knows the
// permission key, the card summary ("<tool> <describe>") and the raw input, so this matches action
// words in them; asking needlessly is the safe way to be wrong. Used by permit() in src/host/engine.ts.

export type ConfirmCategory = "send" | "delete" | "pay" | "post" | "share" | "settings" | "command" | "click";

/** How the fallback spoken question names each category: "This would <verb> something: …". */
export const CONFIRM_VERB: Record<ConfirmCategory, string> = {
  send: "send",
  delete: "delete",
  pay: "pay for",
  post: "post",
  share: "share",
  settings: "change settings for",
  command: "run a command for",
  click: "click",
};

/** First match wins, in this order. */
const WORDS: [Exclude<ConfirmCategory, "command" | "click">, string[]][] = [
  ["send", ["send", "reply", "forward", "sendmail", "submit"]],
  ["delete", ["delete", "remove", "trash", "erase", "purge", "destroy", "rm"]],
  ["pay", ["pay", "payment", "charge", "purchase", "buy", "checkout", "transfer", "refund", "place order"]],
  ["post", ["post", "publish", "tweet", "comment", "upload"]],
  ["share", ["share", "invite", "grant", "permission"]],
  ["settings", ["settings", "password", "account", "profile", "billing", "subscription"]],
];

/** Tool names with one of these only look things up. */
const READ_WORDS = ["search", "list", "get", "fetch", "find", "read", "query", "retrieve", "lookup", "view", "show"];

/** Lowercase words, with "_", "-" and punctuation as breaks, padded so " word " matches whole words and phrases. */
function words(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

function byWords(text: string): ConfirmCategory | null {
  const w = words(text);
  for (const [category, list] of WORDS) if (list.some((x) => w.includes(` ${x} `))) return category;
  return null;
}

/** Enter (alone or with a modifier) sends a message or submits a form, the same as a Send button. */
function isEnter(keys: string): boolean {
  return /^((ctrl|control|cmd|command|meta|super|shift|alt)\+)*(enter|return|kp_enter)$/i.test(keys.trim());
}

export function alwaysConfirm(key: string, what: string, preview?: string): ConfirmCategory | null {
  if (key === "web.fetch" || key.endsWith(".read")) return null;
  // a coding agent (Claude Code, Codex…) asking to run or edit something: always ask
  if (key.startsWith("cli.")) return "command";
  const tool = what.trim().split(/\s+/)[0] ?? "";
  const rest = what.trim().slice(tool.length).trim();
  if (key === "cloud.act" || key === "remote.act") {
    // the agent's own computer: clicks and scrolls stay in the sandbox, the shell and anything that sends ask
    if (tool === "cloud_bash") return "command";
    if (tool === "cloud_key") return isEnter(rest) ? "send" : null;
    if (tool === "cloud_type") return /[\r\n]/.test(preview ?? "") ? "send" : null;
    return null;
  }
  if (key === "api.call") {
    const m = what.match(/\b(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)\s+(\S+)/);
    if (!m || m[1] === "GET" || m[1] === "HEAD" || m[1] === "OPTIONS") return null;
    if (m[1] === "DELETE") return "delete";
    return /settings|account|profile|password|billing/i.test(m[2] ?? "") ? "settings" : "send";
  }
  if (key === "computer.act" || key === "browser.act") {
    // Enter, a typed newline or a typed-then-submitted field sends, as a Send button does
    if (tool === "computer_key") return isEnter(rest) ? "send" : null;
    if (tool === "computer_type") return /[\r\n]/.test(preview ?? "") ? "send" : null;
    if (tool === "browser_type") return /\+ Enter$/.test(rest) ? "send" : null;
    // a click's target is the control name the host put in quotes; with no name, ask anyway
    if (tool !== "computer_click" && !/^browser_.*click/.test(tool)) return null;
    const name = what.match(/"([^"]*)"/)?.[1];
    return name ? byWords(name) : "click";
  }
  // a file write's content would match almost anything, so files are judged by the tool name only
  if (key.startsWith("files.")) return byWords(tool);
  // an app tool's own name ("… · COMPOSIO_SEARCH_TOOLS") decides first: an action word in it wins, and a
  // search or list doesn't act, whatever its query says ("send an email" in a tool search)
  const name = what.includes("·") ? what.slice(what.lastIndexOf("·") + 1) : tool;
  const named = byWords(name);
  if (named) return named;
  if (READ_WORDS.some((x) => words(name).includes(` ${x} `))) return null;
  return byWords(`${what} ${preview ?? ""}`);
}
