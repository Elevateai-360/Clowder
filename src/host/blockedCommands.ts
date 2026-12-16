/**
 * Commands Clowder never runs, whatever the permissions or the thread's access: ones that wipe a
 * computer (files, disks, backups), turn it off, change how it starts, or run code fetched from the
 * internet unseen. Checked for shell tools (cloud_bash on a cloud computer or the user's own computer
 * over SSH) and for coding agents' (cli.*) shell requests, before anyone is asked (src/host/engine.ts).
 *
 * Deliberately narrow: ordinary work such as `sudo apt install`, `rm -rf node_modules` or deleting one
 * file is not refused here; those go through the normal asking rules. Commands are matched where a
 * command starts, so prose ("please format the report") never matches.
 *
 * Several patterns are adapted from Open Skydive's safety gate (MIT,
 * https://github.com/Anil-matcha/open-skydive, src/openskydive/safety/gate.py).
 */

const WIPE = "it could delete or wipe files, disks or backups the computer needs";
const NET = "it runs code downloaded from the internet without anyone seeing it first";
const OFF = "it would shut down or restart the computer";
const SYSTEM = "it changes how the computer starts or its core system settings";
const PROTECTION = "it turns off the computer's built-in protection";
const FREEZE = "it would freeze the computer";
const HIDDEN = "it runs hidden (encoded) PowerShell that can't be checked";

const DISK = String.raw`/dev/(?:sd|hd|vd|xvd|nvme|mmcblk|disk)\w*`;

/** Checked on the whole text: these span pipes and quotes. */
const WHOLE: [RegExp, string][] = [
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, FREEZE],
  [/\b(?:curl|wget|fetch)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k|fi)?sh|python\d?|perl|ruby|node)\b/i, NET],
  [/<\(\s*(?:curl|wget)\b/i, NET],
  [/\$\(\s*(?:curl|wget)\b/i, NET],
  [/\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|downloadstring|downloadfile)\b[^\n;]*\|\s*(?:iex|invoke-expression)\b/i, NET],
  [/\b(?:iex|invoke-expression)\b[\s(]*(?:new-object\s+net\.webclient|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i, NET],
  [/\b(?:powershell|pwsh)(?:\.exe)?\b[^\n|;&]*?\s-e(?:nc\w*)?\s+\S/i, HIDDEN],
  [new RegExp(String.raw`>\s*${DISK}`), WIPE],
];

/** Wrappers that run the rest of the line as a command. */
const PREFIXES = new Set(["sudo", "doas", "nohup", "exec", "time", "command", "builtin", "env", "nice", "call", "&", "@", "start"]);
const UNIX_DANGER = new Set([
  "/", "~", "$home", "${home}", "/home", "/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/var", "/opt",
  "/root", "/system", "/users", "/applications", "/library", "/private", "/dev", "/proc", "/sys",
]);
const WIN_VARS = /^(?:\$env:(?:userprofile|systemroot|windir|homedrive|programfiles|programdata)|%(?:userprofile|systemroot|windir|homedrive|programfiles|programdata)%)$/;

/** A path whose recursive deletion wipes the computer or the user's whole home folder. */
function dangerTarget(raw: string): boolean {
  let t = raw.toLowerCase().replace(/[\\/]\*$/, (m) => m[0]!);
  if (t.length > 1) t = t.replace(/[\\/]+$/, "");
  if (t === "") t = "/";
  if (UNIX_DANGER.has(t)) return true;
  if (/^[a-z]:$/.test(t)) return true; // a whole drive
  if (/^[a-z]:\\(?:windows|users|program files(?: \(x86\))?|programdata)$/.test(t)) return true;
  return WIN_VARS.test(t);
}

/** Words of one command, wrappers removed; quotes and brackets become spaces. */
function commandWords(segment: string): string[] {
  const words = segment.replace(/["'`(){}]/g, " ").trim().split(/\s+/).filter(Boolean);
  for (;;) {
    const w = (words[0] ?? "").toLowerCase();
    if (PREFIXES.has(w) || /^\w+=/.test(w)) words.shift();
    else if ((w === "cmd" || w === "cmd.exe") && /^\/[ck]$/i.test(words[1] ?? "")) words.splice(0, 2);
    else if (/^(?:powershell|pwsh)(?:\.exe)?$/.test(w)) {
      words.shift();
      while (/^-/.test(words[0] ?? "")) {
        const opt = words.shift()!.toLowerCase();
        if (/^-(?:executionpolicy|ep|windowstyle|w)$/.test(opt)) words.shift(); // its value
      }
    } else break;
  }
  return words;
}

function head(word: string): string {
  return word.toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(?:exe|com)$/, "").replace(/^(mkfs|mke2fs)\..*$/, "$1");
}

function oneCommand(words: string[]): string | null {
  if (!words.length) return null;
  const cmd = head(words[0]!);
  const args = words.slice(1);
  const lower = args.map((a) => a.toLowerCase());
  const flags = args.filter((a) => /^-/.test(a));
  const targets = args.filter((a) => !a.startsWith("-"));

  switch (cmd) {
    case "rm":
    case "remove-item":
    case "ri": {
      if (lower.includes("--no-preserve-root")) return WIPE;
      if (lower.some((a) => a.startsWith("hklm:") || a.startsWith("registry::hkey_local_machine"))) return SYSTEM;
      const recursive = flags.some((f) => /^-[a-z]*r/i.test(f) && !/^--/.test(f)) || lower.some((f) => f === "--recursive" || f === "-recurse");
      return recursive && targets.some(dangerTarget) ? WIPE : null;
    }
    case "rd":
    case "rmdir":
    case "del":
    case "erase":
      return lower.includes("/s") && args.some((a) => !a.startsWith("/") && dangerTarget(a)) ? WIPE : null;
    case "mkfs":
    case "mke2fs":
    case "wipefs":
    case "diskpart":
    case "clear-disk":
    case "initialize-disk":
    case "format-volume":
    case "remove-partition":
    case "remove-volume":
    case "reset-physicaldisk":
      return WIPE;
    case "dd":
      return lower.some((a) => new RegExp(String.raw`^of=${DISK}$`).test(a)) ? WIPE : null;
    case "chmod":
    case "chown":
    case "chgrp":
      return flags.some((f) => /^-[a-z]*r/i.test(f)) && targets.some(dangerTarget) ? WIPE : null;
    case "shutdown":
    case "reboot":
    case "halt":
    case "poweroff":
    case "stop-computer":
    case "restart-computer":
      return OFF;
    case "init":
      return lower[0] === "0" || lower[0] === "6" ? OFF : null;
    case "systemctl":
      return lower.some((a) => a === "poweroff" || a === "reboot" || a === "halt") ? OFF : null;
    case "diskutil":
      return lower.some((a) => /^(?:erase\w*|zerodisk|secureerase|partitiondisk|reformat)$/.test(a)) ? WIPE : null;
    case "csrutil":
      return lower[0] === "disable" ? PROTECTION : null;
    case "format":
      return /^[a-z]:/i.test(args[0] ?? "") ? WIPE : null;
    case "reg":
      return lower[0] === "delete" && /^(?:hklm|hkey_local_machine)\b/.test(lower[1] ?? "") ? SYSTEM : null;
    case "vssadmin":
      return lower[0] === "delete" || (lower[0] === "resize" && lower[1] === "shadowstorage") ? WIPE : null;
    case "wmic":
      return lower.includes("shadowcopy") && lower.includes("delete") ? WIPE : null;
    case "bcdedit":
      return SYSTEM;
    case "cipher":
      return lower.some((a) => a.startsWith("/w")) ? WIPE : null;
  }
  return null;
}

/** Why this shell text is refused, or null. One line or several, any shell. */
export function blockedCommand(text: string): string | null {
  if (!text.trim()) return null;
  for (const [re, why] of WHOLE) if (re.test(text)) return why;
  for (const segment of text.split(/\r?\n|&&|\|\||[;|]|&(?!&)/)) {
    const why = oneCommand(commandWords(segment));
    if (why) return why;
  }
  return null;
}

/**
 * What to check in a coding agent's permission request: its title (Claude Code titles a shell call with
 * the command itself) and the `command` it would run. The content of a file it edits is not checked.
 */
export function cliCommandText(title: string, rawInput: string | undefined): string {
  if (!rawInput) return title;
  try {
    const input = JSON.parse(rawInput) as unknown;
    const command = input && typeof input === "object" ? (input as Record<string, unknown>).command : undefined;
    const text = Array.isArray(command) ? command.join(" ") : command;
    return typeof text === "string" && text.trim() ? `${title}\n${text}` : title;
  } catch {
    return title; // cut short or not JSON
  }
}
