import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Code2, Copy, Maximize2, Network, PenLine, X } from "lucide-react";
import { canvasAvailable, openCanvas } from "../state/canvas";
import { useActiveThread } from "../state/selectors";

/*
 * Mermaid diagrams in chat replies and opened .md files.
 *
 * The library is big, so it loads on first use only. Diagrams are drawn with
 * securityLevel "strict" (labels are sanitized, no click handlers or scripts),
 * because the source comes from a model's reply or a file on disk.
 */

type MermaidApi = typeof import("mermaid").default;
let loading: Promise<MermaidApi> | null = null;
const load = () => (loading ??= import("mermaid").then((m) => m.default));

// mermaid keeps global config, so draw one diagram at a time
let queue: Promise<unknown> = Promise.resolve();
let seq = 0;

const HEX = /^#[0-9a-f]{3,8}$/i;

/** Colours from the app's theme, so diagrams match it; mermaid's own theme when a colour isn't plain hex. */
function themeConfig(): Parameters<MermaidApi["initialize"]>[0] {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(`--color-${name}`).trim();
  const light = document.documentElement.classList.contains("light");
  const c = { ink: v("ink"), ink2: v("ink-secondary"), ink3: v("ink-tertiary"), raised: v("raised"), surface: v("surface"), card: v("card"), accent: v("accent") };
  const base = { startOnLoad: false, securityLevel: "strict" as const, fontFamily: "inherit" };
  if (!Object.values(c).every((x) => HEX.test(x))) return { ...base, theme: light ? "default" : "dark" };
  return {
    ...base,
    theme: "base",
    darkMode: !light,
    themeVariables: {
      background: "transparent",
      fontFamily: "inherit",
      primaryColor: c.raised,
      primaryTextColor: c.ink,
      primaryBorderColor: c.ink3,
      secondaryColor: c.surface,
      tertiaryColor: c.card,
      lineColor: c.ink2,
      textColor: c.ink,
      mainBkg: c.raised,
      nodeBorder: c.ink3,
      clusterBkg: c.card,
      clusterBorder: c.ink3,
      edgeLabelBackground: c.surface,
      actorBkg: c.raised,
      actorBorder: c.ink3,
      actorTextColor: c.ink,
      signalColor: c.ink2,
      signalTextColor: c.ink,
      noteBkgColor: c.surface,
      noteTextColor: c.ink,
      noteBorderColor: c.ink3,
      // erDiagram table rows (otherwise light rows under light text)
      rowOdd: c.surface,
      rowEven: c.card,
      attributeBackgroundColorOdd: c.surface,
      attributeBackgroundColorEven: c.card,
    },
  };
}

function draw(source: string): Promise<string> {
  const job = queue.then(async () => {
    const mermaid = await load();
    mermaid.initialize(themeConfig());
    const id = `clowder-mermaid-${++seq}`;
    try {
      // check first: a failed render leaves mermaid's own error graphic on the page
      await mermaid.parse(source);
      const { svg } = await mermaid.render(id, source);
      return svg;
    } finally {
      // mermaid draws in scratch elements on <body>; never leave them behind
      for (const leftover of [id, `d${id}`, `i${id}`]) document.getElementById(leftover)?.remove();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

/** Changes whenever the light/dark mode or the theme colours change, so diagrams redraw. */
function useThemeKey(): string {
  const read = () => `${document.documentElement.className}|${document.documentElement.getAttribute("style") ?? ""}`;
  const [key, setKey] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setKey(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => obs.disconnect();
  }, []);
  return key;
}

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.split("\n").find((l) => l.trim())?.slice(0, 160) ?? "Unknown error";
}

/** A ```mermaid block: the drawn diagram, with the code a click away. */
export function MermaidBlock({ text }: { text: string }) {
  const theme = useThemeKey();
  const botId = useActiveThread()?.botId;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // wait for the text to settle (a reply may still be streaming in), then draw
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      draw(text).then(
        (out) => {
          if (!live) return;
          setSvg(out);
          setError(null);
        },
        (e: unknown) => live && setError(errorText(e)),
      );
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [text, theme]);

  const broken = !!error;
  const codeView = showCode || broken || !svg;

  return (
    <div className="md-pre md-diagram">
      <div className="flex items-center gap-1 px-3.5 pt-2 text-[11px] text-ink-tertiary">
        <span className="mr-auto flex items-center gap-1.5 font-mono">
          <Network size={11} /> {broken ? "diagram · couldn't draw it" : !svg ? "diagram · drawing…" : "diagram"}
        </span>
        {svg && !broken && (
          <>
            <button type="button" onClick={() => setShowCode((x) => !x)} className="md-diagram-btn" aria-pressed={showCode}>
              {showCode ? <Network size={11} /> : <Code2 size={11} />} {showCode ? "Diagram" : "Code"}
            </button>
            <button type="button" onClick={() => setExpanded(true)} className="md-diagram-btn" aria-label="Open the diagram larger">
              <Maximize2 size={11} /> Expand
            </button>
            {botId && canvasAvailable() && (
              <button type="button" onClick={() => openCanvas({ botId, mermaid: text })} className="md-diagram-btn" title="Turn it into a canvas you can rearrange by hand, saved in the working folder">
                <PenLine size={11} /> Edit on canvas
              </button>
            )}
          </>
        )}
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
          className="md-diagram-btn"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {codeView ? (
        <>
          {broken && <p className="px-3.5 pt-1.5 text-[11.5px] leading-4 text-[#f5c46b]">{error}</p>}
          <pre className="overflow-x-auto px-3.5 pb-3 pt-1.5 font-mono text-[12.5px] leading-[1.65] text-ink">{text}</pre>
        </>
      ) : (
        // sanitized by mermaid (securityLevel "strict")
        <div className="md-diagram-svg" dangerouslySetInnerHTML={{ __html: svg }} />
      )}
      {expanded && svg && <DiagramOverlay svg={svg} onClose={() => setExpanded(false)} />}
    </div>
  );
}

function DiagramOverlay({ svg, onClose }: { svg: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Diagram" className="md-diagram-overlay" onClick={onClose}>
      <div className="md-diagram-overlay-card" onClick={(e) => e.stopPropagation()}>
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.06] hover:text-ink">
          <X size={16} />
        </button>
        <div className="md-diagram-svg md-diagram-svg-large" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
    </div>,
    document.body,
  );
}
