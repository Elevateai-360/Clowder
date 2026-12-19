/** Mac key names for the Swift helper: "cmd+s", "alt+left", "enter" → modifiers plus one canonical key. */
export interface MacKey {
  mods: ("cmd" | "ctrl" | "option" | "shift")[];
  key: string;
}

type Mod = MacKey["mods"][number];

const MOD_NAMES: Record<string, Mod> = {
  cmd: "cmd",
  command: "cmd",
  "⌘": "cmd",
  ctrl: "ctrl",
  control: "ctrl",
  option: "option",
  opt: "option",
  alt: "option",
  shift: "shift",
};

/** Stable order for the modifiers, whatever order they were written in. */
const MOD_ORDER: Mod[] = ["cmd", "ctrl", "option", "shift"];

const KEY_NAMES: Record<string, string> = {
  enter: "enter",
  return: "enter",
  tab: "tab",
  esc: "esc",
  escape: "esc",
  backspace: "backspace",
  delete: "delete",
  del: "delete",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  home: "home",
  end: "end",
  pageup: "pageup",
  pgup: "pageup",
  pagedown: "pagedown",
  pgdn: "pagedown",
  space: "space",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, `f${i + 1}`])),
};

export function macKeyCombo(combo: string): MacKey {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  const unknown = `Unknown key "${combo}". Use names like enter, tab, esc, cmd+s, cmd+a, f5.`;
  const mods = new Set<Mod>();
  let key = "";
  for (const part of parts) {
    const mod = MOD_NAMES[part];
    if (mod) mods.add(mod);
    else {
      const name = KEY_NAMES[part] ?? (part.length === 1 ? part : "");
      if (!name || key) throw new Error(unknown);
      key = name;
    }
  }
  if (!key) throw new Error(unknown);
  return { mods: MOD_ORDER.filter((m) => mods.has(m)), key };
}
