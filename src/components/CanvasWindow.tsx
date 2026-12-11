/**
 * The canvas window: an Excalidraw editor for .excalidraw files in an agent's
 * working folder. Loaded on first use (Excalidraw is large).
 *
 * - opened from a Mermaid diagram ("Edit on canvas"), it starts unsaved; the
 *   first save names the file, then edits save on their own
 * - opened from the Files tab, it edits that file and saves as you go
 * - when an agent changes the same file (canvas_edit), the window reloads it
 *
 * The user's own saves go through files.writeCanvas, which only accepts
 * .excalidraw files inside the working folder. Agent edits go through the
 * permission engine like any file write.
 */
import "./excalidrawAssets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, PenLine, Save, X } from "lucide-react";
import { CaptureUpdateAction, Excalidraw, convertToExcalidrawElements, restore, serializeAsJSON } from "@excalidraw/excalidraw";
import type { BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { closeCanvas } from "../state/canvas";
import { useApp, type CanvasTarget } from "../state/store";

type Restored = ReturnType<typeof restore>;
type Status = { kind: "loading" } | { kind: "error"; text: string } | { kind: "new" } | { kind: "saved" } | { kind: "saving" };

const cleanError = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

function defaultName(mermaid: string): string {
  const kind = /^\s*([\w-]+)/.exec(mermaid)?.[1]?.toLowerCase() ?? "diagram";
  const name =
    kind === "erdiagram" ? "data-model" : kind === "sequencediagram" ? "sequence" : kind.startsWith("statediagram") ? "states" : kind === "flowchart" || kind === "graph" ? "flow" : "diagram";
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `docs/diagrams/${name}-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.excalidraw`;
}

function useLightMode(): boolean {
  const read = () => document.documentElement.classList.contains("light");
  const [light, setLight] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setLight(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return light;
}

async function loadFile(path: string, botId: string): Promise<Restored> {
  const text = await window.desktop!.files!.read(path, botId);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't a valid Excalidraw canvas.");
  }
  const scene = data as { type?: string; elements?: unknown[] };
  if (scene?.type !== "excalidraw" || !Array.isArray(scene.elements)) throw new Error("That file isn't an Excalidraw canvas.");
  // the agent writes estimated text sizes; restore() measures them properly
  return restore(scene as Parameters<typeof restore>[0], null, null, { refreshDimensions: true, repairBindings: true });
}

async function fromMermaid(source: string): Promise<Restored> {
  const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
  const { elements, files } = await parseMermaidToExcalidraw(source, { themeVariables: { fontSize: "20px" } });
  return restore({ elements: convertToExcalidrawElements(elements), files: (files ?? {}) as BinaryFiles, appState: {} }, null, null);
}

export default function CanvasWindow({ botId, path: initialPath, mermaid }: Omit<CanvasTarget, "key">) {
  const light = useLightMode();
  const botName = useApp((s) => s.bots.find((b) => b.id === botId)?.name);
  const [scene, setScene] = useState<Restored | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [path, setPath] = useState(initialPath ?? defaultName(mermaid ?? ""));
  const [saved, setSaved] = useState(!!initialPath);
  const [confirmClose, setConfirmClose] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastSaved = useRef("");
  const timer = useRef<number | null>(null);

  // load the file, or convert the diagram
  useEffect(() => {
    let live = true;
    (async () => {
      if (!(await window.desktop?.files?.root(botId))) throw new Error("This agent has no working folder yet. Choose one in the Files tab first.");
      return initialPath ? loadFile(initialPath, botId) : fromMermaid(mermaid ?? "");
    })().then(
      (data) => {
        if (!live) return;
        setScene(data);
        setStatus(initialPath ? { kind: "saved" } : { kind: "new" });
      },
      (e: unknown) => live && setStatus({ kind: "error", text: cleanError(e) }),
    );
    return () => {
      live = false;
    };
  }, [botId, initialPath, mermaid]);

  const serialize = useCallback(() => {
    const a = api.current;
    return a ? serializeAsJSON(a.getSceneElements(), a.getAppState(), a.getFiles(), "local") : "";
  }, []);

  const save = useCallback(
    async (target: string) => {
      const json = serialize();
      if (!json) return;
      setStatus({ kind: "saving" });
      try {
        const done = await window.desktop!.files!.writeCanvas!(target, json, botId);
        lastSaved.current = json;
        setPath(done.path);
        setSaved(true);
        setStatus({ kind: "saved" });
      } catch (e) {
        setStatus({ kind: "error", text: cleanError(e) });
      }
    },
    [botId, serialize],
  );

  // first save of a new canvas: never overwrite a file that's already there
  const saveNew = async () => {
    const clean = path.trim().replace(/^\.?\/+/, "");
    if (!/\.excalidraw$/i.test(clean)) {
      setStatus({ kind: "error", text: "The file name must end in .excalidraw" });
      return;
    }
    const exists = await window.desktop!.files!.read(clean, botId).then(
      () => true,
      () => false,
    );
    if (exists) {
      setStatus({ kind: "error", text: `${clean} already exists. Pick another name.` });
      return;
    }
    await save(clean);
  };

  // once saved, edits save on their own
  const onChange = () => {
    if (!saved) return;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const json = serialize();
      if (json && json !== lastSaved.current) void save(path);
    }, 800);
  };
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  // an agent changed this canvas: reload it (undo brings back what was there)
  const agentEdits = useApp((s) => {
    let sig = "";
    for (const t of Object.values(s.threads)) {
      if (t.botId !== botId) continue;
      for (const m of t.messages) for (const tool of m.tools ?? []) if (tool.name === "canvas_edit" && tool.status === "done" && tool.path === path) sig += `${tool.id};`;
    }
    return sig;
  });
  const seenEdits = useRef<string | null>(null);
  useEffect(() => {
    if (seenEdits.current === null || !saved || !api.current) {
      seenEdits.current = agentEdits;
      return;
    }
    if (seenEdits.current === agentEdits) return;
    seenEdits.current = agentEdits;
    loadFile(path, botId).then(
      (data) => {
        api.current?.updateScene({ elements: data.elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
        lastSaved.current = serialize();
        setStatus({ kind: "saved" });
      },
      (e: unknown) => setStatus({ kind: "error", text: cleanError(e) }),
    );
  }, [agentEdits, saved, path, botId, serialize]);

  const close = () => {
    const hasContent = (api.current?.getSceneElements().length ?? 0) > 0;
    if (!saved && hasContent && !confirmClose) {
      setConfirmClose(true);
      window.setTimeout(() => setConfirmClose(false), 3000);
      return;
    }
    if (saved && timer.current) {
      window.clearTimeout(timer.current);
      const json = serialize();
      if (json && json !== lastSaved.current) void save(path);
    }
    closeCanvas();
  };

  // Ctrl/Cmd+S saves
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        if (saved) void save(path);
        else void saveNew();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const initialData = useMemo(
    () => (scene ? { elements: scene.elements, appState: { ...scene.appState, collaborators: new Map() }, files: scene.files, scrollToContent: true } : null),
    [scene],
  );

  const statusText = status.kind === "saving" ? "Saving…" : status.kind === "saved" ? "Saved" : status.kind === "new" ? "Not saved yet" : status.kind === "loading" ? "Opening…" : "";

  return (
    <div role="dialog" aria-modal="true" aria-label="Canvas" className="canvas-window fixed inset-0 z-[75] flex flex-col bg-canvas">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.06] px-3">
        <PenLine size={15} className="shrink-0 text-ink-tertiary" />
        {saved ? (
          <span className="min-w-0 truncate font-mono text-[12.5px] text-ink" title={path}>
            {path}
          </span>
        ) : (
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            aria-label="File name in the working folder"
            spellCheck={false}
            className="h-8 min-w-0 max-w-[420px] flex-1 rounded-[8px] bg-white/[0.05] px-2.5 font-mono text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-accent/60"
          />
        )}
        {botName && <span className="hidden shrink-0 text-[11.5px] text-ink-tertiary sm:inline">in {botName}'s folder</span>}
        <span className={`ml-auto flex min-w-0 items-center gap-1.5 truncate text-[12px] ${status.kind === "error" ? "text-[#ff9a93]" : "text-ink-tertiary"}`} aria-live="polite">
          {status.kind === "saving" && <Loader2 size={12} className="shrink-0 animate-spin" />}
          {status.kind === "saved" && <Check size={12} className="shrink-0" />}
          <span className="truncate">{status.kind === "error" ? status.text : statusText}</span>
        </span>
        {!saved && scene && (
          <button type="button" onClick={() => void saveNew()} className="flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110">
            <Save size={13} /> Save
          </button>
        )}
        <button
          type="button"
          onClick={close}
          aria-label={confirmClose ? "Close without saving" : "Close the canvas"}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] transition ${confirmClose ? "bg-[#ff6b6b]/15 text-[#ff9a93]" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"}`}
        >
          {confirmClose ? "Discard?" : <X size={15} />}
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {initialData ? (
          <Excalidraw
            excalidrawAPI={(a) => {
              api.current = a;
              // the opened file counts as saved, so autosave only writes real changes
              if (saved) window.setTimeout(() => (lastSaved.current ||= serialize()), 0);
            }}
            initialData={initialData}
            theme={light ? "light" : "dark"}
            onChange={onChange}
            UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false } }}
          />
        ) : status.kind === "error" ? (
          <div className="grid h-full place-items-center p-6">
            <p className="max-w-md text-center text-[13px] leading-5 text-[#ff9a93]">{status.text}</p>
          </div>
        ) : (
          <div className="grid h-full place-items-center text-ink-tertiary">
            <Loader2 size={18} className="animate-spin" />
          </div>
        )}
      </div>
    </div>
  );
}
