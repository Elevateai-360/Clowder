import { useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { Check, Copy, Sparkles, Trash2 } from "lucide-react";
import { checkTheme, findTheme, PRESETS, resolved, type AppTheme, type PaletteKey } from "../lib/themes";
import { closeSheet, newThread, selectBot, sendUserMessage, setPrefs, toast, uid } from "../state/actions";
import { DEFAULT_PREFS, getState, useApp } from "../state/store";

type GroupCmp = (p: { title: string; children: React.ReactNode }) => React.ReactElement;
type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const btn = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 min-w-0 rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25";
const errText = (e: unknown) => (e instanceof Error ? e.message : "That theme couldn't be used.");
const currentMode = (): "dark" | "light" => (document.documentElement.classList.contains("light") ? "light" : "dark");

/** Back to the default look: the Clowder theme, the standard accent, default font and width. */
export function resetLook(): void {
  const p = getState().prefs;
  setPrefs({ themeId: "clowder", accent: DEFAULT_PREFS.accent, ...(p.chat ? { chat: { ...p.chat, font: "default", width: "standard" } } : {}) });
  toast("Look reset to the default");
}

const EDITABLE: { key: PaletteKey; label: string }[] = [
  { key: "canvas", label: "Background" },
  { key: "rail", label: "Sidebar" },
  { key: "panel", label: "Panels" },
  { key: "card", label: "Cards" },
  { key: "ink", label: "Text" },
  { key: "accent", label: "Accent" },
];

function Swatch({ theme, active, mode, accent, onPick, onExport, onDelete }: { theme: AppTheme; active: boolean; mode: "dark" | "light"; accent: string; onPick: () => void; onExport?: () => void; onDelete?: () => void }) {
  const c = resolved(theme, mode, accent);
  return (
    <div className="relative">
      <button
        type="button"
        aria-pressed={active}
        onClick={onPick}
        className={`w-full overflow-hidden rounded-[10px] text-left ring-2 transition ${active ? "ring-accent" : "ring-transparent hover:ring-white/15"}`}
      >
        <div className="flex h-[54px]" style={{ background: c.canvas }}>
          <div className="w-[22%]" style={{ background: c.rail }} />
          <div className="flex flex-1 flex-col justify-center gap-1.5 px-2">
            <div className="h-1.5 w-3/4 rounded-full" style={{ background: c.ink, opacity: 0.85 }} />
            <div className="h-3 w-1/2 rounded-[4px]" style={{ background: c.card }} />
            <div className="size-2 rounded-full" style={{ background: c.accent }} />
          </div>
        </div>
        <div className="flex items-center gap-1.5 bg-black/20 px-2 py-1.5 text-[11.5px] text-ink">
          {active && <Check size={11} className="text-accent" />}
          <span className="truncate">{theme.name}</span>
        </div>
      </button>
      {(onExport || onDelete) && (
        <div className="absolute right-1 top-1 flex gap-0.5">
          {onExport && (
            <button type="button" title="Copy theme" aria-label={`Copy ${theme.name}`} onClick={onExport} className="grid size-6 place-items-center rounded-md bg-black/60 text-white/80 hover:text-white">
              <Copy size={11} />
            </button>
          )}
          {onDelete && (
            <button type="button" title="Delete theme" aria-label={`Delete ${theme.name}`} onClick={onDelete} className="grid size-6 place-items-center rounded-md bg-black/60 text-white/80 hover:text-[#ff9a93]">
              <Trash2 size={11} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Appearance → Theme: built-in looks, your own, import, ask an agent, reset. */
export function ThemesGroups({ Group, Row }: { Group: GroupCmp; Row: RowCmp }) {
  const prefs = useApp((s) => s.prefs);
  const bots = useApp((s) => s.bots);
  const custom = prefs.themes ?? [];
  const active = findTheme(prefs.themeId, custom);
  const mode = currentMode();
  const [panel, setPanel] = useState<"new" | "import" | null>(null);
  const [name, setName] = useState("");
  const [colors, setColors] = useState<Partial<Record<PaletteKey, string>>>({});
  const [json, setJson] = useState("");
  const [ask, setAsk] = useState("");
  const [error, setError] = useState<string | null>(null);
  const chief = bots.find((b) => b.chief && !b.hidden);

  const save = (theme: AppTheme) => {
    setPrefs({ themes: [...custom.filter((t) => t.id !== theme.id), theme].slice(-30), themeId: theme.id });
    setPanel(null);
    setError(null);
    toast(`${theme.name} applied`);
  };

  const startNew = () => {
    const c = resolved(active, mode, prefs.accent);
    setColors(Object.fromEntries(EDITABLE.map((e) => [e.key, c[e.key]])));
    setName("");
    setError(null);
    setPanel("new");
  };

  return (
    <Group title="Themes">
      <div className="grid grid-cols-3 gap-2 p-3">
        {[...PRESETS, ...custom].map((t) => {
          const own = !PRESETS.some((p) => p.id === t.id);
          return (
            <Swatch
              key={t.id}
              theme={t}
              mode={mode}
              accent={prefs.accent}
              active={t.id === active.id}
              onPick={() => setPrefs({ themeId: t.id })}
              onExport={
                own
                  ? () =>
                      void navigator.clipboard
                        .writeText(JSON.stringify({ name: t.name, dark: t.dark, light: t.light }, null, 2))
                        .then(() => toast("Theme copied. Paste it into Import on another computer."))
                        .catch(() => toast("Couldn't copy"))
                  : undefined
              }
              onDelete={
                own
                  ? async () => {
                      if (!(await confirmDialog({ title: `Delete the ${t.name} theme?`, confirmLabel: "Delete theme", danger: true }))) return;
                      setPrefs({ themes: custom.filter((x) => x.id !== t.id), ...(prefs.themeId === t.id ? { themeId: "clowder" } : {}) });
                    }
                  : undefined
              }
            />
          );
        })}
      </div>
      <Row label="Your own themes" hint={`Start from the current look and change its ${mode} colours, or paste a theme someone shared.`}>
        <div className="flex gap-1.5">
          <button type="button" className={btn} onClick={startNew}>
            New theme
          </button>
          <button type="button" className={btn} onClick={() => setPanel(panel === "import" ? null : "import")}>
            Import
          </button>
        </div>
      </Row>
      {panel === "new" && (
        <div className="space-y-2 px-3.5 pb-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Theme name" aria-label="Theme name" maxLength={40} className={`${field} w-full`} />
          <div className="grid grid-cols-3 gap-2">
            {EDITABLE.map((e) => (
              <label key={e.key} className="flex items-center gap-2 text-[12px] text-ink-secondary">
                <input type="color" value={colors[e.key] ?? "#000000"} onChange={(ev) => setColors({ ...colors, [e.key]: ev.target.value })} aria-label={e.label} className="size-7 cursor-pointer rounded border-0 bg-transparent p-0" />
                {e.label}
              </label>
            ))}
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              className={btn}
              onClick={() => {
                try {
                  save(checkTheme({ name: name || "My theme", [mode]: colors }, uid("theme")));
                } catch (e) {
                  setError(errText(e));
                }
              }}
            >
              Save and use
            </button>
            <button type="button" className="h-8 px-2 text-[12px] text-ink-tertiary hover:text-ink" onClick={() => setPanel(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {panel === "import" && (
        <div className="space-y-2 px-3.5 pb-3">
          <textarea
            value={json}
            onChange={(e) => setJson(e.target.value)}
            rows={5}
            placeholder='{ "name": "…", "dark": { "canvas": "#101418", "accent": "#7cc4ff" } }'
            aria-label="Theme to import"
            className="w-full rounded-[8px] bg-field p-2.5 font-mono text-[11.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
          />
          <button
            type="button"
            className={btn}
            disabled={!json.trim()}
            onClick={() => {
              try {
                save(checkTheme(JSON.parse(json), uid("theme")));
                setJson("");
              } catch (e) {
                setError(e instanceof SyntaxError ? "That isn't valid theme text. Copy the whole theme and try again." : errText(e));
              }
            }}
          >
            Import and use
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="px-3.5 pb-3 text-[11.5px] text-danger">
          {error}
        </p>
      )}
      <Row label="Ask an agent to restyle the app" hint={chief ? `${chief.name} designs a theme from your description. You approve it before it's applied.` : "Needs a Chief of Staff."}>
        <div className="flex gap-1.5">
          <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Calm forest at dusk" aria-label="Describe the look" className={`${field} w-[200px]`} />
          <button
            type="button"
            className={btn}
            disabled={!chief || !ask.trim()}
            onClick={() => {
              if (!chief) return;
              selectBot(chief.id);
              newThread(chief.id);
              void sendUserMessage(`Restyle the Clowder app: ${ask.trim()}. Design a theme with workspace_set_theme, with colours for ${mode} mode (and the other mode if it fits), and keep text easy to read.`);
              setAsk("");
              closeSheet();
            }}
          >
            <span className="flex items-center gap-1.5">
              <Sparkles size={12} /> Ask
            </span>
          </button>
        </div>
      </Row>
      <Row label="Reset look" hint="Back to the default theme, accent, font and width. Ctrl+Alt+Shift+R does the same anywhere in the app.">
        <button type="button" className={btn} onClick={resetLook}>
          Reset look
        </button>
      </Row>
    </Group>
  );
}
