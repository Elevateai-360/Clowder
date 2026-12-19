// "Hey Chief" always-confirm list (spec §6): sorts a voice request's action into what it would do (send,
// delete, pay, post, share, settings, command, click). Relaxed / Strict then decide which of these raise an
// approval card (asksInMode, spec 2026-12-19-voice-approval-modes). The host only knows the permission key,
// the card summary ("<tool> <describe>") and the raw input, so this matches action words in them; asking
// needlessly is the safe way to be wrong. Used by permit() in src/host/engine.ts.
import type { RepeatBack } from "./voiceListen";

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

/** A button with one of these commits the user to something, even when what it does isn't clear. */
const COMMIT_WORDS = ["confirm", "book", "reserve", "order", "ok", "okay", "yes", "apply", "agree", "accept", "proceed", "subscribe", "sign", "finish", "allow", "authorize", "authorise", "approve", "connect", "continue", "done", "save"];

/** Words that don't say what a click does, only that it's there, where, or what it looks like: as good as no name. */
const VAGUE_WORDS = new Set(
  (
    "the a an this that one button btn link icon image element control here it item screen window page area spot box " +
    "blue green red orange yellow purple pink white black grey gray dark light colored coloured highlighted " +
    "big small large little tiny round circle circular square rectangle rectangular main primary " +
    "top bottom left right upper lower center centre middle corner side edge first second third last " +
    "at in on of to from near next by below above under beside with and " +
    "paper plane airplane arrow check checkmark tick cross plus dots"
  ).split(" "),
);
/** Longer names are cut in the summary, so what they end with isn't known. */
export const CLICK_NAME_MAX = 300;

/** Lowercase words, with "_", "-" and punctuation as breaks, padded so " word " matches whole words and phrases. */
function words(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

function byWords(text: string): ConfirmCategory | null {
  const w = words(text);
  for (const [category, list] of WORDS) if (list.some((x) => w.includes(` ${x} `))) return category;
  return null;
}

/**
 * Enter (alone or with a modifier) sends a message or submits a form, the same as a Send button.
 * A card summary also names the window the key goes to: 'enter in "Untitled - Notepad"'.
 */
export function isEnter(keys: string): boolean {
  return /^((ctrl|control|cmd|command|meta|super|shift|alt)\+)*(enter|return|kp_enter)$/i.test(keys.replace(/ in ".*$/s, "").trim());
}

/**
 * What a click's name (in quotes in the card summary) says: an action word's category, a commit word, nothing
 * useful (no name, only vague words, or too long to read), or a plain name that doesn't commit.
 */
function clickName(what: string): { kind: "named"; category: ConfirmCategory } | { kind: "commit" | "unclear" | "plain" } {
  const full = what.match(/"([^"]*)"/)?.[1] ?? "";
  const name = words(full);
  const named = byWords(name);
  if (named) return { kind: "named", category: named };
  const said = name.split(" ").filter((x) => x && !VAGUE_WORDS.has(x));
  if (full.length >= CLICK_NAME_MAX || said.length === 0) return { kind: "unclear" };
  return said.some((x) => COMMIT_WORDS.includes(x)) ? { kind: "commit" } : { kind: "plain" };
}

/** A click by the name of what it hits. No name, or one that says nothing, or a commit word: ask. */
function clickRisk(what: string): ConfirmCategory | null {
  const c = clickName(what);
  if (c.kind === "named") return c.category;
  return c.kind === "plain" ? null : "click";
}

export type UnclearCase = "enter" | "newline" | "unnamed-click";

/**
 * The This PC steps words can't settle, which the voice risk judge may decide (spec 2026-12-19): an Enter press, typed
 * text with a line break, a click on a control with no useful name. A named or commit button is never one of them.
 */
export function unclearCase(key: string, what: string, preview?: string): UnclearCase | null {
  if (key !== "computer.act") return null;
  const tool = what.trim().split(/\s+/)[0] ?? "";
  const rest = what.trim().slice(tool.length).trim();
  if (tool === "computer_key") return isEnter(rest) ? "enter" : null;
  if (tool === "computer_type") return /[\r\n]/.test(preview ?? "") ? "newline" : null;
  if (tool === "computer_click") return clickName(what).kind === "unclear" ? "unnamed-click" : null;
  return null;
}

/** Apps where typing runs commands or changes Windows itself. */
const SHELL_APP = /\b(terminal|command prompt|cmd|powershell|pwsh|bash|shell|console|wt|wsl|ubuntu|debian|registry editor|regedit|run)\b/i;

/** A terminal or console window: Enter there runs a command, so the risk judge never decides it. */
export function isShellWindow(title: string): boolean {
  return SHELL_APP.test(title);
}

/** Shell commands that delete, beyond the delete words above ("rm", "remove", "erase"…). */
const SHELL_DELETE = ["del", "rd", "rmdir", "unlink", "shred", "truncate", "drop"];
/** `git clean` and `git reset --hard` throw away files and changes. */
const GIT_DISCARD = / git (clean|reset hard) /;

/**
 * A command (a shell line, or text typed and run): a delete or a payment by its words, else just a command.
 * Paying and deleting ask in every mode, so a command that does either must say so.
 */
export function commandRisk(text: string): ConfirmCategory {
  const w = words(text);
  const deleteWords = WORDS.find(([c]) => c === "delete")![1];
  if ([...deleteWords, ...SHELL_DELETE].some((x) => w.includes(` ${x} `)) || GIT_DISCARD.test(w)) return "delete";
  const payWords = WORDS.find(([c]) => c === "pay")![1];
  if (payWords.some((x) => w.includes(` ${x} `)) || /\b(charges|payment intents|payouts)\b/.test(w)) return "pay";
  return "command";
}

/** A coding agent's tools that run shell commands (the others edit or read files). */
const CLI_SHELL_TOOL = /^(bash|shell|powershell|pwsh|exec|run|command|terminal|local_shell)/i;

export function alwaysConfirm(key: string, what: string, preview?: string): ConfirmCategory | null {
  if (key === "web.fetch" || key.endsWith(".read")) return null;
  const tool = what.trim().split(/\s+/)[0] ?? "";
  const rest = what.trim().slice(tool.length).trim();
  // a coding agent (Claude Code, Codex…) asking to run or edit something: a command, unless it deletes or pays
  if (key.startsWith("cli.")) return CLI_SHELL_TOOL.test(tool) ? commandRisk(`${rest} ${preview ?? ""}`) : "command";
  /** typed text with a line break runs or sends it: a command that deletes or pays is that, the rest sends */
  const typedRisk = (): ConfirmCategory | null => {
    if (!/[\r\n]/.test(preview ?? "")) return null;
    const c = commandRisk(preview ?? "");
    return c === "command" ? "send" : c;
  };
  if (key === "cloud.act" || key === "remote.act") {
    // the agent's own computer is signed in to real accounts: the shell, and anything that sends or commits, ask
    if (tool === "cloud_bash") return commandRisk(`${rest} ${preview ?? ""}`);
    if (tool === "cloud_key") return isEnter(rest) ? "send" : null;
    if (tool === "cloud_type") return typedRisk();
    if (tool === "cloud_click") return clickRisk(what);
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
    if (tool === "computer_open") return SHELL_APP.test(rest) ? "command" : null;
    if (tool === "computer_key") return isEnter(rest) ? "send" : null;
    if (tool === "computer_type") return typedRisk();
    if (tool === "browser_type") return /\+ Enter$/.test(rest) ? "send" : null;
    if (tool !== "computer_click" && !/^browser_.*click/.test(tool)) return null;
    return clickRisk(what);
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

/** Relaxed asks only before paying or deleting; ordinary steps, sending and the rest just run. */
const RELAXED_ASKS: ReadonlySet<ConfirmCategory> = new Set(["pay", "delete"]);
/** Strict also asks before sending, posting, sharing, account settings and buttons that commit; commands never ask. */
const STRICT_ASKS: ReadonlySet<ConfirmCategory> = new Set(["pay", "delete", "send", "post", "share", "settings", "click"]);

/** Whether a voice run's action of this category raises an approval card in this mode. */
export function asksInMode(category: ConfirmCategory | null, mode: RepeatBack): boolean {
  if (!category) return false;
  return (mode === "strict" ? STRICT_ASKS : RELAXED_ASKS).has(category);
}
