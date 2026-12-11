/**
 * Agent tools for Excalidraw canvases (.excalidraw files in the working folder).
 *
 * The agent never writes Excalidraw JSON itself. canvas_read gives it a short
 * summary of what's on a canvas, so it edits what's there instead of redrawing,
 * and canvas_edit applies small operations. Shapes use ids the agent picks
 * ("api", "db"), so one call can add shapes and connect them.
 *
 * Elements are written with every field Excalidraw needs; when the canvas
 * window opens the file, Excalidraw's own restore() re-measures the text.
 */

export interface CanvasOp {
  op: "add" | "connect" | "update" | "delete";
  id: string;
  label?: string;
  shape?: "box" | "ellipse" | "diamond" | "text";
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
  from?: string;
  to?: string;
  style?: "solid" | "dashed";
}

type El = Record<string, unknown> & {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  boundElements?: { id: string; type: string }[] | null;
  containerId?: string | null;
  text?: string;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
};

export interface Scene {
  type: "excalidraw";
  version: number;
  source: string;
  elements: El[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

/** fill / stroke pairs from Excalidraw's own palette */
const COLORS: Record<string, [string, string]> = {
  gray: ["#e9ecef", "#495057"],
  blue: ["#a5d8ff", "#1971c2"],
  green: ["#b2f2bb", "#2f9e44"],
  yellow: ["#ffec99", "#f08c00"],
  red: ["#ffc9c9", "#e03131"],
  violet: ["#d0bfff", "#6741d9"],
  none: ["transparent", "#1e1e1e"],
};
export const CANVAS_COLORS = Object.keys(COLORS);

const FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;
const GAP = 80;

const rand = () => Math.floor(Math.random() * 2 ** 31);

export function emptyScene(): Scene {
  return { type: "excalidraw", version: 2, source: "clowder", elements: [], appState: { gridSize: 20, viewBackgroundColor: "#ffffff" }, files: {} };
}

export function parseScene(text: string): Scene {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't a valid Excalidraw canvas (not JSON).");
  }
  const scene = data as Partial<Scene>;
  if (!scene || scene.type !== "excalidraw" || !Array.isArray(scene.elements)) throw new Error("That file isn't an Excalidraw canvas.");
  return { ...emptyScene(), ...scene, elements: scene.elements as El[] };
}

const live = (s: Scene) => s.elements.filter((e) => !e.isDeleted);

function textSize(text: string, fontSize = FONT_SIZE) {
  const lines = text.split("\n");
  return { width: Math.max(...lines.map((l) => l.length)) * fontSize * 0.55 + 4, height: lines.length * fontSize * LINE_HEIGHT };
}

function base(type: string, id: string, x: number, y: number, width: number, height: number, extra: Record<string, unknown> = {}): El {
  return {
    id,
    type,
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: type === "rectangle" ? { type: 3 } : type === "diamond" ? { type: 2 } : null,
    seed: rand(),
    version: 1,
    versionNonce: rand(),
    isDeleted: false,
    boundElements: null,
    updated: Date.now(),
    link: null,
    locked: false,
    ...extra,
  };
}

function textEl(id: string, text: string, x: number, y: number, containerId: string | null): El {
  const size = textSize(text);
  return base("text", id, x, y, size.width, size.height, {
    text,
    originalText: text,
    fontSize: FONT_SIZE,
    fontFamily: 5,
    textAlign: containerId ? "center" : "left",
    verticalAlign: containerId ? "middle" : "top",
    containerId,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  });
}

const labelOf = (s: Scene, el: El): string | undefined => {
  if (el.type === "text") return el.text;
  const ref = el.boundElements?.find((b) => b.type === "text");
  return ref ? (s.elements.find((e) => e.id === ref.id && !e.isDeleted)?.text as string | undefined) : undefined;
};

/** A short, readable list of what's on the canvas, for the agent. */
export function summarizeScene(s: Scene): string {
  const els = live(s);
  const shapes = els.filter((e) => e.type !== "arrow" && e.type !== "line" && !(e.type === "text" && e.containerId));
  const arrows = els.filter((e) => e.type === "arrow");
  if (!shapes.length && !arrows.length) return "(empty canvas)";
  const q = (t?: string) => (t ? ` "${t.replace(/\s+/g, " ").slice(0, 80)}"` : "");
  const lines = shapes.map((e) => `- ${e.id}: ${e.type}${q(labelOf(s, e))} at (${Math.round(e.x)}, ${Math.round(e.y)}) size ${Math.round(e.width)}x${Math.round(e.height)}`);
  for (const a of arrows) lines.push(`- ${a.id}: arrow ${a.startBinding?.elementId ?? "?"} -> ${a.endBinding?.elementId ?? "?"}${q(labelOf(s, a))}`);
  return lines.join("\n");
}

/** Where a new shape goes when the agent gives no position: the next slot in a grid, clear of what's there. */
function nextSlot(s: Scene, width: number, height: number) {
  const els = live(s).filter((e) => e.type !== "arrow" && !e.containerId);
  const overlaps = (x: number, y: number) => els.some((e) => x < e.x + e.width + GAP / 2 && x + width + GAP / 2 > e.x && y < e.y + e.height + GAP / 2 && y + height + GAP / 2 > e.y);
  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 5; col++) {
      const x = col * (200 + GAP);
      const y = row * (100 + GAP);
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: 0, y: Math.max(0, ...els.map((e) => e.y + e.height)) + GAP };
}

/** The point on a box's edge in the direction of (tx, ty), a little outside it. */
function edgePoint(e: El, tx: number, ty: number) {
  const cx = e.x + e.width / 2;
  const cy = e.y + e.height / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const scale = Math.min(Math.abs((e.width / 2 + 6) / (dx || 1e-9)), Math.abs((e.height / 2 + 6) / (dy || 1e-9)));
  return { x: cx + dx * scale, y: cy + dy * scale };
}

function placeArrow(arrow: El, from: El, to: El) {
  const fc = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const tc = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const a = edgePoint(from, tc.x, tc.y);
  const b = edgePoint(to, fc.x, fc.y);
  Object.assign(arrow, { x: a.x, y: a.y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), points: [[0, 0], [b.x - a.x, b.y - a.y]] });
}

function bump(e: El) {
  e.version = ((e.version as number) ?? 1) + 1;
  e.versionNonce = rand();
  e.updated = Date.now();
}

function centerLabel(s: Scene, container: El) {
  const ref = container.boundElements?.find((b) => b.type === "text");
  const t = ref && s.elements.find((e) => e.id === ref.id);
  if (!t) return;
  if (container.type === "arrow") {
    const pts = container.points as [number, number][];
    const end = pts[pts.length - 1]!;
    t.x = container.x + end[0] / 2 - t.width / 2;
    t.y = container.y + end[1] / 2 - t.height / 2;
  } else {
    t.x = container.x + container.width / 2 - t.width / 2;
    t.y = container.y + container.height / 2 - t.height / 2;
  }
  bump(t);
}

function setLabel(s: Scene, owner: El, label: string) {
  const ref = owner.boundElements?.find((b) => b.type === "text");
  const existing = ref && s.elements.find((e) => e.id === ref.id && !e.isDeleted);
  if (existing) {
    const size = textSize(label);
    Object.assign(existing, { text: label, originalText: label, width: size.width, height: size.height });
    bump(existing);
  } else if (label) {
    const t = textEl(`${owner.id}-label`, label, owner.x, owner.y, owner.id);
    s.elements.push(t);
    owner.boundElements = [...(owner.boundElements ?? []), { id: t.id, type: "text" }];
  }
  centerLabel(s, owner);
}

function find(s: Scene, id: string): El {
  const el = s.elements.find((e) => e.id === id && !e.isDeleted);
  if (!el) throw new Error(`No shape with id "${id}". Use canvas_read to see the ids.`);
  return el;
}

function reconnect(s: Scene, shape: El) {
  for (const a of live(s).filter((e) => e.type === "arrow" && (e.startBinding?.elementId === shape.id || e.endBinding?.elementId === shape.id))) {
    const from = s.elements.find((e) => e.id === a.startBinding?.elementId);
    const to = s.elements.find((e) => e.id === a.endBinding?.elementId);
    if (from && to) {
      placeArrow(a, from, to);
      bump(a);
      centerLabel(s, a);
    }
  }
}

function applyOp(s: Scene, op: CanvasOp) {
  const id = String(op.id ?? "").trim();
  if (!id) throw new Error(`Every operation needs an id (${op.op}).`);
  const colors = COLORS[op.color ?? ""] ?? null;

  if (op.op === "add") {
    if (s.elements.some((e) => e.id === id && !e.isDeleted)) throw new Error(`"${id}" already exists. Use update to change it.`);
    const label = op.label ?? "";
    if (op.shape === "text") {
      const pos = op.x !== undefined && op.y !== undefined ? { x: op.x, y: op.y } : nextSlot(s, 200, 40);
      s.elements.push(textEl(id, label || " ", pos.x, pos.y, null));
      return;
    }
    const type = op.shape === "ellipse" ? "ellipse" : op.shape === "diamond" ? "diamond" : "rectangle";
    const need = textSize(label);
    const width = op.width ?? Math.max(160, Math.min(360, need.width + 40));
    const height = op.height ?? Math.max(type === "diamond" ? 100 : 70, need.height + 30);
    const pos = op.x !== undefined && op.y !== undefined ? { x: op.x, y: op.y } : nextSlot(s, width, height);
    const shape = base(type, id, pos.x, pos.y, width, height, colors ? { backgroundColor: colors[0], strokeColor: colors[1] } : {});
    s.elements.push(shape);
    if (label) setLabel(s, shape, label);
    return;
  }

  if (op.op === "connect") {
    if (!op.from || !op.to) throw new Error(`connect "${id}" needs from and to.`);
    if (s.elements.some((e) => e.id === id && !e.isDeleted)) throw new Error(`"${id}" already exists.`);
    const from = find(s, op.from);
    const to = find(s, op.to);
    const arrow = base("arrow", id, 0, 0, 0, 0, {
      strokeStyle: op.style === "dashed" ? "dashed" : "solid",
      roundness: { type: 2 },
      points: [[0, 0], [0, 0]],
      lastCommittedPoint: null,
      startBinding: { elementId: from.id, focus: 0, gap: 6 },
      endBinding: { elementId: to.id, focus: 0, gap: 6 },
      startArrowhead: null,
      endArrowhead: "arrow",
      elbowed: false,
    });
    placeArrow(arrow, from, to);
    s.elements.push(arrow);
    from.boundElements = [...(from.boundElements ?? []), { id, type: "arrow" }];
    to.boundElements = [...(to.boundElements ?? []), { id, type: "arrow" }];
    bump(from);
    bump(to);
    if (op.label) setLabel(s, arrow, op.label);
    return;
  }

  if (op.op === "update") {
    const el = find(s, id);
    if (op.x !== undefined) el.x = op.x;
    if (op.y !== undefined) el.y = op.y;
    if (op.width !== undefined && el.type !== "arrow") el.width = op.width;
    if (op.height !== undefined && el.type !== "arrow") el.height = op.height;
    if (colors && el.type !== "text") Object.assign(el, { backgroundColor: el.type === "arrow" ? "transparent" : colors[0], strokeColor: colors[1] });
    if (op.style && el.type === "arrow") el.strokeStyle = op.style;
    bump(el);
    if (op.label !== undefined) {
      if (el.type === "text") {
        const size = textSize(op.label);
        Object.assign(el, { text: op.label, originalText: op.label, width: size.width, height: size.height });
      } else setLabel(s, el, op.label);
    } else centerLabel(s, el);
    if (el.type !== "arrow") reconnect(s, el);
    return;
  }

  if (op.op === "delete") {
    const el = find(s, id);
    const gone = new Set([id]);
    for (const b of el.boundElements ?? []) if (b.type === "text") gone.add(b.id);
    // arrows into or out of a deleted shape go too, with their labels
    for (const a of live(s)) if (a.type === "arrow" && (a.startBinding?.elementId === id || a.endBinding?.elementId === id)) gone.add(a.id);
    for (const t of live(s)) if (t.containerId && gone.has(t.containerId)) gone.add(t.id);
    for (const e of s.elements) {
      if (gone.has(e.id)) {
        e.isDeleted = true;
        bump(e);
      } else if (e.boundElements?.some((b) => gone.has(b.id))) {
        e.boundElements = e.boundElements.filter((b) => !gone.has(b.id));
        bump(e);
      }
    }
    return;
  }

  throw new Error(`Unknown operation "${String((op as { op?: unknown }).op)}". Use add, connect, update or delete.`);
}

/** Applies the operations in order; all or nothing. */
export function applyCanvasOps(scene: Scene, ops: CanvasOp[]): Scene {
  const next: Scene = JSON.parse(JSON.stringify(scene));
  ops.forEach((op, i) => {
    try {
      applyOp(next, op);
    } catch (e) {
      throw new Error(`Operation ${i + 1} (${op.op} ${op.id ?? ""}): ${e instanceof Error ? e.message : String(e)} Nothing was changed.`);
    }
  });
  return next;
}

export const isCanvasPath = (path: string) => /\.excalidraw$/i.test(path.trim());
