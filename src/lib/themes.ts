/**
 * App themes: named sets of colours for dark and/or light mode. A theme only
 * overrides the colours it names; the rest keep the built-in look. Applied as
 * CSS variables on <html>, so they win over the stylesheet for that mode.
 */

export type PaletteKey = "canvas" | "rail" | "panel" | "card" | "surface" | "raised" | "field" | "sunken" | "line" | "ink" | "inkSecondary" | "inkTertiary" | "accent";
export type Palette = Partial<Record<PaletteKey, string>>;

export interface AppTheme {
  id: string;
  name: string;
  dark?: Palette;
  light?: Palette;
}

export const PALETTE_KEYS: PaletteKey[] = ["canvas", "rail", "panel", "card", "surface", "raised", "field", "sunken", "line", "ink", "inkSecondary", "inkTertiary", "accent"];

const VAR: Record<PaletteKey, string> = {
  canvas: "--color-canvas",
  rail: "--color-rail",
  panel: "--color-panel",
  card: "--color-card",
  surface: "--color-surface",
  raised: "--color-raised",
  field: "--color-field",
  sunken: "--color-sunken",
  line: "--color-line",
  ink: "--color-ink",
  inkSecondary: "--color-ink-secondary",
  inkTertiary: "--color-ink-tertiary",
  accent: "--color-accent",
};

/** The stylesheet's own colours, used for previews and readability checks. */
export const BASE: Record<"dark" | "light", Required<Palette>> = {
  dark: { canvas: "#070707", rail: "#111111", panel: "#141414", card: "#181818", surface: "#262626", raised: "#2f2f2f", field: "#1f1f1f", sunken: "#0d0d0d", line: "#2a2a2a", ink: "#efefef", inkSecondary: "#a1a1a1", inkTertiary: "#6e6e6e", accent: "#1084fe" },
  light: { canvas: "#f7f7f5", rail: "#efefec", panel: "#fbfbfa", card: "#f1f1ee", surface: "#ffffff", raised: "#e7e7e3", field: "#ffffff", sunken: "#e9e9e5", line: "#dcdcd7", ink: "#18181b", inkSecondary: "#52525b", inkTertiary: "#8b8b93", accent: "#1084fe" },
};

export const PRESETS: AppTheme[] = [
  { id: "clowder", name: "Clowder" },
  {
    id: "dusk",
    name: "Dusk",
    dark: { canvas: "#0b0b14", rail: "#11111d", panel: "#151524", card: "#1a1a2b", surface: "#262640", raised: "#2e2e4a", field: "#1d1d30", sunken: "#0e0e19", line: "#2a2a42", accent: "#8b7cff" },
    light: { canvas: "#f6f5fb", rail: "#eeedf6", panel: "#fbfaff", card: "#efeef8", surface: "#ffffff", raised: "#e6e4f2", field: "#ffffff", sunken: "#e8e6f3", line: "#dcd9ec", accent: "#6d5cf0" },
  },
  {
    id: "forest",
    name: "Forest",
    dark: { canvas: "#08100c", rail: "#0d1712", panel: "#111d17", card: "#15231c", surface: "#20342a", raised: "#284035", field: "#17261e", sunken: "#0b140f", line: "#22362c", accent: "#3fbf7f" },
    light: { canvas: "#f4f7f3", rail: "#ebf0e9", panel: "#f9fbf8", card: "#edf2eb", surface: "#ffffff", raised: "#e2e9df", field: "#ffffff", sunken: "#e5ebe2", line: "#d6dfd2", accent: "#2e9e62" },
  },
  {
    id: "ember",
    name: "Ember",
    dark: { canvas: "#100b08", rail: "#17100c", panel: "#1c140f", card: "#221812", surface: "#33241b", raised: "#3d2c21", field: "#251a13", sunken: "#130d0a", line: "#36261c", accent: "#ff8a3d" },
    light: { canvas: "#fbf7f3", rail: "#f3ece5", panel: "#fdfaf7", card: "#f5eee7", surface: "#ffffff", raised: "#ece2d8", field: "#ffffff", sunken: "#efe6dd", line: "#e3d6ca", accent: "#e0661a" },
  },
  {
    id: "contrast",
    name: "High contrast",
    dark: { canvas: "#000000", rail: "#000000", panel: "#0a0a0a", card: "#111111", surface: "#1f1f1f", raised: "#2a2a2a", field: "#141414", sunken: "#050505", line: "#5a5a5a", ink: "#ffffff", inkSecondary: "#d6d6d6", inkTertiary: "#a8a8a8", accent: "#4da3ff" },
    light: { canvas: "#ffffff", rail: "#f2f2f2", panel: "#ffffff", card: "#f2f2f2", surface: "#ffffff", raised: "#e0e0e0", field: "#ffffff", sunken: "#e8e8e8", line: "#8a8a8a", ink: "#000000", inkSecondary: "#262626", inkTertiary: "#4d4d4d", accent: "#0055cc" },
  },
];

export function findTheme(id: string | undefined, custom: AppTheme[] | undefined): AppTheme {
  return PRESETS.find((t) => t.id === id) ?? custom?.find((t) => t.id === id) ?? PRESETS[0]!;
}

/** Put a theme's colours for this mode on <html>; colours it doesn't name go back to the stylesheet's. */
export function applyTheme(theme: AppTheme, mode: "dark" | "light", accent: string, accentChosen = false): void {
  const root = document.documentElement.style;
  const palette = theme[mode] ?? {};
  for (const key of PALETTE_KEYS) {
    const value = palette[key];
    // an accent the user picked wins over the theme's own
    if (key === "accent") root.setProperty(VAR.accent, accentChosen ? accent : (value ?? accent));
    else if (value) root.setProperty(VAR[key], value);
    else root.removeProperty(VAR[key]);
  }
}

/** Colours a theme shows in this mode, for previews. */
export const resolved = (theme: AppTheme, mode: "dark" | "light", accent: string): Required<Palette> => ({ ...BASE[mode], accent, ...(theme[mode] ?? {}) });

/* ------------------------------------------------------------- checking */

function hex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return null;
}

function luminance(c: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

function palette(raw: unknown, mode: "dark" | "light"): Palette | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Palette = {};
  for (const key of PALETTE_KEYS) {
    const v = hex((raw as Record<string, unknown>)[key]);
    if (v) out[key] = v;
  }
  if (!Object.keys(out).length) return undefined;
  const bg = out.canvas ?? BASE[mode].canvas;
  const text = out.ink ?? BASE[mode].ink;
  if (contrast(bg, text) < 4.5) throw new Error(`Text wouldn't be readable on that ${mode} background. Pick colours with more contrast.`);
  return out;
}

/** Check a theme from an import or an agent; throws with a plain reason when it can't be used. */
export function checkTheme(raw: unknown, id: string): AppTheme {
  if (!raw || typeof raw !== "object") throw new Error("That isn't a theme.");
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  if (!name) throw new Error("A theme needs a name.");
  const dark = palette(r.dark, "dark");
  const light = palette(r.light, "light");
  if (!dark && !light) throw new Error("A theme needs colours for dark or light mode, as #hex values.");
  return { id, name, ...(dark ? { dark } : {}), ...(light ? { light } : {}) };
}
