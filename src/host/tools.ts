/// <reference types="node" />
/**
 * The tools an agent may call, as the main process runs them. Each one is
 * wrapped by the engine with a permission check and an audit entry; nothing
 * here decides whether it is allowed.
 */
import { CLICK_NAME_MAX } from "../lib/voiceRisk";
import type { ClientTool, ToolSet } from "../lib/tools";
import { callTool, listTools, type McpTool } from "../lib/mcp";
import type { McpServer } from "../types";
import { mcpServerFor } from "./composio";
import { appConnectionTool } from "../lib/appConnections";
import { callToolLocal, listToolsLocal } from "./mcpLocal";
import type { RunRequest } from "./protocol";
import { proxyFetch } from "./transport";
import * as browser from "./browser";
import * as computer from "./computer";
import { pcWords } from "./pcWords";
import * as orgo from "./orgo";
import * as privateDesktop from "./privateDesktop";
import * as remoteComputer from "./remoteComputer";
import * as memory from "./memory";
import * as serviceKeys from "./serviceKeys";
import * as learning from "./learning";
import { defaultVision } from "./visionDefault";
import type { Vision } from "./vision";
import { canSeeImages } from "../lib/vision";
import type { ToolOutcome } from "../lib/tools";
import { applyCanvasOps, CANVAS_COLORS, emptyScene, isCanvasPath, parseScene, summarizeScene, type CanvasOp } from "./canvas";

export interface FileApi {
  list(rel: string, botId?: string): { path: string; dir: boolean; size: number }[];
  read(rel: string, botId?: string): string;
  write(rel: string, content: string, botId?: string): { path: string; bytes: number };
  /** the agent's own folder if it has one, else the shared working folder */
  root(botId?: string): string | null;
}

/** A tool plus the server it came from, so the engine can key its permission. */
export type HostTool = ClientTool & {
  mcpServerId?: string;
  preview?: (input: Record<string, unknown>) => string | undefined;
  /** the permission key, when the tool's name alone doesn't say (My computer's shell is "remote.act") */
  key?: string;
  /** runs before the approval card (Task 6): may rewrite the input, or answer in its place */
  prepare?: (input: Record<string, unknown>) => Promise<{ input: Record<string, unknown> } | { refuse: ToolOutcome }>;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

const fetchUrl: HostTool = {
  name: "fetch_url",
  description: "Fetch a web page or text file over HTTPS and return its readable text (up to 20,000 characters).",
  schema: {
    type: "object",
    properties: { url: { type: "string", description: "Absolute https:// URL" } },
    required: ["url"],
    additionalProperties: false,
  },
  describe: (input) => str(input.url).replace(/^https?:\/\//, "").slice(0, 60),
  run: async (input, ctx) => {
    const url = str(input.url);
    if (!/^https:\/\//i.test(url)) return { text: "Only https:// URLs can be fetched.", isError: true };
    const res = await proxyFetch(url, {
      method: "GET",
      headers: { accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5", "user-agent": "Clowder" },
      signal: ctx.signal,
    });
    if (!res.ok) return { text: `The page answered ${res.status} ${res.statusText}.`, isError: true };
    const type = res.headers.get("content-type") ?? "";
    if (!/text|json|xml|javascript/.test(type)) return { text: `Not a text page (${type || "unknown type"}).`, isError: true };
    const raw = (await res.text()).slice(0, 2_000_000);
    const text = /html/.test(type) ? htmlToText(raw) : raw;
    return { text: text.slice(0, 20_000) + (text.length > 20_000 ? "\n…(truncated)" : "") };
  },
};

function fileTools(files: FileApi, botId: string): HostTool[] {
  const api = { list: (rel: string) => files.list(rel, botId), read: (rel: string) => files.read(rel, botId), write: (rel: string, content: string) => files.write(rel, content, botId) };
  return [
    {
      name: "list_files",
      description: "List files and folders in the user's working folder (or a sub-folder of it).",
      schema: {
        type: "object",
        properties: { path: { type: "string", description: "Folder relative to the working folder; '.' for the top" } },
        required: [],
        additionalProperties: false,
      },
      describe: (input) => str(input.path) || ".",
      run: async (input) => {
        const entries = api.list(str(input.path) || ".");
        if (!entries.length) return { text: "(empty folder)" };
        return { text: entries.map((e) => (e.dir ? `${e.path}/` : `${e.path} (${e.size} bytes)`)).join("\n") };
      },
    },
    {
      name: "read_file",
      description: "Read a UTF-8 text file from the working folder.",
      schema: {
        type: "object",
        properties: { path: { type: "string", description: "File path relative to the working folder" } },
        required: ["path"],
        additionalProperties: false,
      },
      describe: (input) => str(input.path),
      run: async (input) => ({ text: api.read(str(input.path)).slice(0, 100_000) }),
    },
    {
      name: "write_file",
      description: "Create or overwrite a UTF-8 text file in the working folder. The user may be asked to approve it.",
      schema: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the working folder" },
          content: { type: "string", description: "The complete file contents" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      describe: (input) => `${str(input.path)} (${str(input.content).length.toLocaleString()} characters)`,
      preview: (input) => str(input.content).slice(0, 1200),
      run: async (input) => {
        const done = api.write(str(input.path), str(input.content));
        return { text: `Wrote ${done.path} (${done.bytes} bytes).`, path: done.path };
      },
    },
    ...canvasTools(api),
  ];
}

/* ---- Excalidraw canvases (.excalidraw files the user can also edit by hand in the canvas window) */

const CANVAS_OP_SCHEMA = {
  type: "object",
  properties: {
    op: { type: "string", enum: ["add", "connect", "update", "delete"] },
    id: { type: "string", description: "Your own short id for the shape or arrow, e.g. 'api', 'db', 'api-db'. Reuse it to update, connect or delete." },
    label: { type: "string", description: "Text inside the shape or on the arrow" },
    shape: { type: "string", enum: ["box", "ellipse", "diamond", "text"], description: "add only; default box" },
    x: { type: "number", description: "Optional; leave x and y out to place it automatically" },
    y: { type: "number" },
    width: { type: "number" },
    height: { type: "number" },
    color: { type: "string", enum: CANVAS_COLORS },
    from: { type: "string", description: "connect: id of the start shape" },
    to: { type: "string", description: "connect: id of the end shape" },
    style: { type: "string", enum: ["solid", "dashed"], description: "connect/update arrows" },
  },
  required: ["op", "id"],
  additionalProperties: false,
};

function describeOps(ops: CanvasOp[]): string {
  return ops
    .map((o) => {
      const label = o.label ? ` "${o.label}"` : "";
      if (o.op === "connect") return `connect ${o.id}: ${o.from} -> ${o.to}${label}`;
      return `${o.op} ${o.id}${o.shape && o.op === "add" ? ` (${o.shape})` : ""}${label}`;
    })
    .join("\n");
}

function canvasTools(api: { read: (rel: string) => string; write: (rel: string, content: string) => { path: string; bytes: number } }): HostTool[] {
  const load = (path: string) => {
    if (!isCanvasPath(path)) throw new Error("Canvas files end in .excalidraw, e.g. docs/diagrams/system.excalidraw.");
    try {
      return { scene: parseScene(api.read(path)), exists: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/ENOENT|no such file/i.test(msg)) return { scene: emptyScene(), exists: false };
      throw e;
    }
  };
  return [
    {
      name: "canvas_read",
      description:
        "Read an Excalidraw canvas (.excalidraw file in the working folder) as a short list of its shapes and arrows with their ids, labels and positions. Read a canvas before editing it.",
      schema: {
        type: "object",
        properties: { path: { type: "string", description: "Canvas file relative to the working folder, ending in .excalidraw" } },
        required: ["path"],
        additionalProperties: false,
      },
      describe: (input) => str(input.path),
      run: async (input) => {
        const { scene, exists } = load(str(input.path));
        return { text: exists ? summarizeScene(scene) : "(no such canvas yet: canvas_edit creates it)" };
      },
    },
    {
      name: "canvas_edit",
      description:
        "Create or change an Excalidraw canvas the user can rearrange by hand in Clowder's canvas window. Give a list of operations, applied in order (all or nothing): add a shape, connect two shapes with an arrow, update a shape or arrow, or delete one (arrows to it go too). Pick your own short ids so later operations in the same call can use them. Leave out x and y to place shapes automatically. The user may be asked to approve it.",
      schema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Canvas file relative to the working folder, ending in .excalidraw, e.g. docs/diagrams/system.excalidraw" },
          operations: { type: "array", items: CANVAS_OP_SCHEMA, description: "1 to 200 operations" },
        },
        required: ["path", "operations"],
        additionalProperties: false,
      },
      describe: (input) => `${str(input.path)} (${Array.isArray(input.operations) ? input.operations.length : 0} changes)`,
      preview: (input) => (Array.isArray(input.operations) ? describeOps(input.operations as CanvasOp[]) : "").slice(0, 1200),
      run: async (input) => {
        const path = str(input.path);
        const ops = Array.isArray(input.operations) ? (input.operations as CanvasOp[]) : [];
        if (!ops.length) throw new Error("Give at least one operation.");
        if (ops.length > 200) throw new Error("At most 200 operations per call; split the work.");
        const { scene } = load(path);
        const next = applyCanvasOps(scene, ops);
        const done = api.write(path, JSON.stringify(next, null, 2));
        return { text: `Saved ${done.path} (${ops.length} changes). Now:\n${summarizeScene(next)}`, path: done.path };
      },
    },
  ];
}

const mcpCache = new Map<string, { at: number; tools: McpTool[] }>();

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 16) || "server";
}

async function mcpTools(server: McpServer, signal: AbortSignal): Promise<HostTool[]> {
  let cached = mcpCache.get(server.id);
  if (!cached || Date.now() - cached.at > 60_000) {
    const local = server.transport === "stdio";
    cached = { at: Date.now(), tools: local ? await listToolsLocal(server, signal) : await listTools(server, signal) };
    mcpCache.set(server.id, cached);
  }
  return cached.tools.map((tool) => {
    const schema = (tool.inputSchema ?? {}) as { properties?: Record<string, unknown>; required?: string[] };
    return {
      name: `mcp_${slug(server.name)}_${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
      description: `[${server.name}] ${tool.description ?? tool.name}`.slice(0, 1000),
      schema: { type: "object" as const, properties: schema.properties ?? {}, required: schema.required ?? [] },
      describe: () => `${server.name} · ${tool.name}`,
      preview: (input) => JSON.stringify(input, null, 2).slice(0, 1200),
      mcpServerId: server.id,
      run: async (input, ctx) => {
        const result =
          server.transport === "stdio"
            ? await callToolLocal(server, tool.name, input, ctx.signal)
            : await callTool(server, tool.name, input, ctx.signal);
        return { text: result.text || "(no output)", isError: result.isError };
      },
    };
  });
}

/* ------------------------------------------------------- the browser */

const num = (v: unknown) => (typeof v === "number" ? v : Number(v));

function browserTools(key: string): HostTool[] {
  const obj = (props: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  return [
    {
      name: "browser_open",
      description:
        "Open a web page in the built-in browser (shown live to the user in the Browser tab). Pass a URL or search words. Use it for pages you need to see, click or scroll, including sites the user is signed into there.",
      schema: obj({ url: { type: "string", description: "URL, domain, or search words" } }, ["url"]),
      describe: (input) => str(input.url).slice(0, 80),
      run: async (input) => ({ text: await browser.open(str(input.url), key) }),
    },
    {
      name: "browser_read",
      description: "Read the page open in the built-in browser: its text, plus a numbered list of links, buttons and fields to use with browser_click and browser_type.",
      schema: obj(),
      describe: () => "the current page",
      run: async () => ({ text: await browser.readPage(key) }),
    },
    {
      name: "browser_click",
      description: "Click a link or button in the built-in browser by its number from browser_read.",
      schema: obj({ element: { type: "number", description: "The [number] from browser_read" } }, ["element"]),
      describe: (input) => "element [" + num(input.element) + "]" + quoted(browser.elementName(num(input.element), key)),
      run: async (input) => ({ text: await browser.click(num(input.element), key) }),
    },
    {
      name: "browser_type",
      description: "Type into a field in the built-in browser by its number from browser_read, optionally pressing Enter afterwards.",
      schema: obj(
        {
          element: { type: "number", description: "The [number] from browser_read" },
          text: { type: "string" },
          submit: { type: "boolean", description: "Press Enter after typing" },
        },
        ["element", "text"],
      ),
      describe: (input) => '"' + str(input.text).slice(0, 40) + '" into [' + num(input.element) + "]" + (input.submit ? " + Enter" : ""),
      run: async (input) => ({ text: await browser.typeInto(num(input.element), str(input.text), input.submit === true, key) }),
    },
    {
      name: "browser_scroll",
      description: "Scroll the page in the built-in browser.",
      schema: obj({ direction: { type: "string", enum: ["down", "up", "top", "bottom"] } }, ["direction"]),
      describe: (input) => str(input.direction) || "down",
      run: async (input) => {
        const d = str(input.direction);
        return { text: await browser.scroll(d === "up" || d === "top" || d === "bottom" ? d : "down", key) };
      },
    },
    {
      name: "browser_back",
      description: "Go back to the previous page in the built-in browser.",
      schema: obj(),
      describe: () => "previous page",
      run: async () => ({ text: await browser.back(key) }),
    },
  ];
}

/* ---------------------------------------------------- workspace data */

let workspaceQuery: ((sql: string) => Promise<string>) | null = null;

/** The page answers queries: the data lives there, and its sandbox has no file access. */
/** ' "Name"' for a click's summary (the always-confirm list reads it), or nothing. */
function quoted(name: string | undefined): string {
  return name ? ` "${name.replace(/"/g, "'").slice(0, CLICK_NAME_MAX)}"` : "";
}

/** ' in "Untitled - Notepad"': where the keys will go, so nobody is asked to approve a bare "enter". */
function inWindow(handle?: number): string {
  const title = quoted(computer.windowTitle(handle)?.replace(/\s+/g, " "));
  return title ? " in" + title : "";
}

export function setWorkspaceQuery(fn: (sql: string) => Promise<string>): void {
  workspaceQuery = fn;
}

const dataTool: HostTool = {
  name: "query_workspace",
  description:
    "Run a read-only SQL SELECT over this workspace's data. Tables: agents(id,name,role,model,chief,paused,budget), threads(id,agent,title,parent_id,status,messages,updated), messages(thread_id,agent,author,kind,text,at), handoffs(from_agent,to_agent,status,question), usage(connection,model,agent,input,output,at), tasks(key,title,owner,status,parent,goal,blocker,updated), goals(id,title,status), automations(name,agent,schedule,enabled,next_run,last_run), plus any file the user loaded in the Data tab.",
  schema: { type: "object", properties: { sql: { type: "string", description: "One SELECT statement" } }, required: ["sql"], additionalProperties: false },
  describe: (input) => str(input.sql).replace(/\s+/g, " ").slice(0, 80),
  run: async (input) => {
    if (!workspaceQuery) return { text: "Workspace data isn't available right now.", isError: true };
    return { text: await workspaceQuery(str(input.sql)) };
  },
};

/* ---------------------------------------------------------- this PC */

export function computerTools(platform: NodeJS.Platform = process.platform): HostTool[] {
  const words = pcWords(platform);
  const mac = platform === "darwin";
  const obj = (props: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  return [
    {
      name: "computer_windows",
      description: "List the open windows on the user's computer, with a handle number for each.",
      schema: obj(),
      describe: () => "open windows",
      run: async () => ({ text: await computer.listWindows() }),
    },
    {
      name: "computer_read",
      description:
        "Read a window's controls (buttons, fields, list items, text) as a numbered list. Leave out the window to read the one you just opened, focused or typed into: in the same reply as computer_open or computer_type, that is how to check the result, since the new window's number isn't known yet.",
      schema: obj({ window: { type: "number", description: "Handle from computer_windows; leave out for the window in use" } }, []),
      describe: (input) => (input.window ? "window " + num(input.window) : "the window in use" + quoted(computer.windowTitle())),
      run: async (input) => ({ text: await computer.readWindow(num(input.window) || computer.screenNow().target) }),
    },
    {
      name: "computer_open",
      description:
        "Open an app from the " + words.appSource + " by its name, e.g. " + (mac ? "TextEdit" : "Notepad") + ", in a new window. Returns the new window's handle and what's in it, ready for computer_type. Always use this to start an app; never start one by typing into a terminal or another window.",
      schema: obj({ app: { type: "string", description: "The app's name only: no path, command or web address" } }, ["app"]),
      describe: (input) => quoted(str(input.app)).trim(),
      run: async (input, ctx) => ({ text: await computer.openApp(str(input.app), ctx.signal) }),
    },
    // macOS doesn't let other apps control what's playing: on a Mac the player's own button is clicked instead
    ...(mac ? [] : [{
      name: "computer_media",
      description:
        "Pause or play a video or music on " + words.machine + ", e.g. a YouTube video in any browser tab, without touching its window; \"list\" shows what is playing. Always use this instead of pressing a key: it checks that it worked.",
      schema: obj({ action: { type: "string", enum: ["pause", "play", "list"] }, which: { type: "string", description: "Part of the title or the app's name, only when several are playing" } }, ["action"]),
      describe: (input) => str(input.action) + quoted(str(input.which)),
      run: async (input) => {
        const action = str(input.action);
        if (action !== "pause" && action !== "play" && action !== "list") return { text: 'action must be "pause", "play" or "list".', isError: true };
        return { text: await computer.controlMedia(action, str(input.which)) };
      },
    } satisfies HostTool]),
    {
      name: "computer_focus",
      description: "Bring a window to the front and make it the one computer_type and computer_key act on. Fails honestly if " + words.os + " won't allow it.",
      schema: obj({ window: { type: "number" } }, ["window"]),
      describe: (input) => "window " + num(input.window) + quoted(computer.windowTitle(num(input.window))),
      run: async (input) => ({ text: await computer.focusWindow(num(input.window)) }),
    },
    {
      name: "computer_click",
      description: "Click a control by its number from the last computer_read. Numbers can shift after each click, so read again before the next click. When the task is entering text, numbers or a sum, prefer one computer_type instead of clicking button by button." + (mac ? " To pause or play a video or music, read its window and click its own Pause or Play button." : ""),
      schema: obj({ control: { type: "number" } }, ["control"]),
      describe: (input) => "control [" + num(input.control) + "]" + quoted(computer.controlName(num(input.control))),
      run: async (input) => ({ text: await computer.clickControl(num(input.control)) }),
    },
    {
      name: "computer_type",
      description: "Type text into the window you last focused or read (it's brought to the front first; if that fails, nothing is typed and you're told), or into a control by its number from the last computer_read. Usually the fastest way to act: one call can enter a whole value, e.g. \"12*8=\" in Calculator or a full line in a form.",
      schema: obj({ text: { type: "string" }, control: { type: "number", description: "Optional control number to type into" } }, ["text"]),
      describe: (input) => '"' + str(input.text).slice(0, 40) + '"' + (input.control ? " into [" + num(input.control) + "]" : "") + inWindow(input.control ? computer.controlWindow() : undefined),
      preview: (input) => str(input.text).slice(0, 1200),
      run: async (input, ctx) => ({ text: await computer.typeText(str(input.text), input.control ? num(input.control) : undefined, ctx.signal) }),
    },
    {
      name: "computer_key",
      description: mac
        ? "Press a key or shortcut in the window you last focused or read, e.g. enter, tab, esc, cmd+s, f5. Use cmd for Mac shortcuts (cmd+s, cmd+a); ctrl is the Control key, not Command. The Mac \"delete\" key (erase left) is backspace; delete is forward delete."
        : "Press a key or shortcut in the window you last focused or read, e.g. enter, tab, esc, ctrl+s, f5.",
      schema: obj({ keys: { type: "string" } }, ["keys"]),
      describe: (input) => str(input.keys) + inWindow(),
      run: async (input) => ({ text: await computer.pressKey(str(input.keys)) }),
    },
  ];
}

/* ---------------------------------------------- the window as a picture */

let sharedVision: Vision | undefined;
const vision = (): Vision => (sharedVision ??= defaultVision());
/** test seam: stands in for the shared Vision */
export function setVisionForTests(v: Vision | undefined): void { sharedVision = v; }

const SCREEN_WHEN = " Try computer_read first. Use this when its control list lacks what you need, a click by number changed nothing, or the task is visual (a game, canvas, map, slider, drawing, dragging).";
const TARGET = { type: "string", description: 'What you\'re aiming at, e.g. "the e2 pawn" or "the Save button".' };

export function screenTools(): HostTool[] {
  const obj = (props: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const bad = (text: string): ToolOutcome => ({ text, isError: true });
  const field = (v: unknown, k: string): number | undefined => { const o = (v ?? {}) as Record<string, unknown>; return fin(o[k]) ? (o[k] as number) : undefined; };
  /** the point in `v` (or in the input itself when `name` is empty), or the refusal naming what is missing */
  const point = (v: unknown, name: string): { x: number; y: number } | ToolOutcome => {
    const x = field(v, "x"), y = field(v, "y");
    return x === undefined || y === undefined ? bad(`Give ${name ? name + " as " : ""}x and y (numbers, in picture pixels).`) : { x, y };
  };
  const isPt = (p: { x: number; y: number } | ToolOutcome): p is { x: number; y: number } => !("text" in p);
  const where = (i: Record<string, unknown>) => `${n(i.x)}, ${n(i.y)}`;
  const clean = (v: unknown) => str(v).replace(/[\r\n"]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  type Named = { name?: string; type?: string };
  /** `"Buy now" (button)`, or nothing without a name */
  const label = (v: unknown) => {
    const o = (v ?? {}) as { name?: unknown; type?: unknown };
    const name = clean(o.name), type = clean(o.type).toLowerCase().replace(/[()]/g, "");
    return name ? `"${name}"${type ? ` (${type})` : ""}` : "";
  };
  /**
   * What the step aims at: the control under the point (set by prepare, before the card) wins and the model's words
   * are shown beside it, `"Buy now" (button), model says "the e2 pawn"`; a drag also names where it drops,
   * `"report.pdf" (list item) onto "Trash" (list item), model says "the report"`. Without a name, the model's words alone.
   */
  const aim = (i: Record<string, unknown>) => {
    const at = (i._at ?? {}) as Named & { onto?: Named };
    const said = clean(i.target), from = label(at), onto = label(at.onto);
    if (!from && !onto) return said ? ` "${said}"` : "";
    return `${from ? " " + from : ""}${onto ? ` onto ${onto}` : ""}${said ? `, model says "${said}"` : ""}`;
  };
  const named = (r: Named): Named => ({ ...(r.name ? { name: r.name } : {}), ...(r.type ? { type: r.type } : {}) });
  /**
   * What is under each point, before the card (no focus): the first point's control, and for a drag (`drop`) the
   * second's too. A missing point or a refusal answers in the tool's place. A name the model sent itself is dropped.
   */
  const hits = async (
    points: ({ x: number; y: number } | { box: number } | ToolOutcome)[],
    input: Record<string, unknown>,
    drop = false,
  ): Promise<{ input: Record<string, unknown> } | { refuse: ToolOutcome }> => {
    const { _at: _forged, ...i } = input;
    const found: Named[] = [];
    for (const p of points) if ("text" in p) return { refuse: p };
    for (const p of points as ({ x: number; y: number } | { box: number })[]) {
      const r = await vision().at(p);
      if ("refused" in r) return { refuse: bad(r.refused) };
      found.push(named(r));
    }
    const onto = drop ? found[1] : undefined;
    return { input: { ...i, _at: { ...named(found[0] ?? {}), ...(onto?.name ? { onto } : {}) } } };
  };
  /** the point of an x,y action, or the refusal its run would give */
  const onePoint = (i: Record<string, unknown>) => point(i, "");
  const xy = { x: { type: "number", description: "Across, in picture pixels" }, y: { type: "number", description: "Down, in picture pixels" } };
  const pair = obj({ x: { type: "number" }, y: { type: "number" } }, ["x", "y"]);
  return [
    {
      name: "screen_look",
      description: "Look at the window you are working in as a picture, with numbered boxes on its controls (the numbers are the same as computer_read's)." + SCREEN_WHEN,
      schema: obj({ plain: { type: "boolean", description: "A picture without the numbered boxes" } }),
      describe: (i) => (i.plain ? "look at the window (no boxes)" : "look at the window"),
      run: async (i) => vision().look({ plain: i.plain === true }),
    },
    {
      name: "screen_click",
      description: "Click a point in the last picture (x, y in picture pixels) or a numbered box (box)." + SCREEN_WHEN,
      schema: obj({ ...xy, box: { type: "number", description: "A box number from the last picture, instead of x and y" }, button: { type: "string", enum: ["left", "right", "middle"] }, count: { type: "number", enum: [1, 2, 3], description: "2 for a double-click" }, target: TARGET }, ["target"]),
      describe: (i) => `${n(i.count) > 1 ? "double-click" : "click"}${aim(i)} at ${i.box ? "box " + n(i.box) : where(i)}`,
      prepare: async (i) => {
        if (fin(i.box)) return hits([{ box: i.box }], i);
        const at = onePoint(i);
        return hits([isPt(at) ? at : bad("Give x and y, or a box number.")], i);
      },
      run: async (i) => {
        const button = i.button === "right" || i.button === "middle" ? i.button : "left";
        const count = i.count === 2 || i.count === 3 ? i.count : 1;
        if (fin(i.box)) return vision().click({ box: i.box, button, count });
        const at = point(i, "");
        if (!isPt(at)) return bad("Give x and y, or a box number.");
        return vision().click({ at, button, count });
      },
    },
    {
      name: "screen_drag",
      description: "Drag from one point in the last picture to another (picture pixels)." + SCREEN_WHEN,
      schema: obj({ from: pair, to: pair, target: TARGET }, ["from", "to", "target"]),
      describe: (i) => `drag${aim(i)} from ${where(i.from as Record<string, unknown> ?? {})} to ${where(i.to as Record<string, unknown> ?? {})}`,
      prepare: async (i) => hits([point(i.from, "from"), point(i.to, "to")], i, true),
      run: async (i) => {
        const from = point(i.from, "from"), to = point(i.to, "to");
        if (!isPt(from)) return from;
        if (!isPt(to)) return to;
        return vision().drag({ from, to });
      },
    },
    {
      name: "screen_move",
      description: "Move the pointer to a point in the last picture without clicking (to hover)." + SCREEN_WHEN,
      schema: obj({ ...xy, target: TARGET }, ["x", "y", "target"]),
      describe: (i) => `move to${aim(i)} at ${where(i)}`,
      prepare: async (i) => hits([onePoint(i)], i),
      run: async (i) => {
        const at = point(i, "");
        return isPt(at) ? vision().move({ at }) : at;
      },
    },
    {
      name: "screen_scroll",
      description: "Scroll at a point in the last picture." + SCREEN_WHEN,
      schema: obj({ ...xy, direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "number", description: "Notches; default 3" }, target: TARGET }, ["x", "y", "direction", "target"]),
      describe: (i) => `scroll ${str(i.direction)}${aim(i)} at ${where(i)}`,
      prepare: async (i) => hits([onePoint(i)], i),
      run: async (i) => {
        const direction = i.direction === "up" || i.direction === "left" || i.direction === "right" ? i.direction : "down";
        const at = point(i, "");
        if (!isPt(at)) return at;
        return vision().scroll({ at, direction, ...(typeof i.amount === "number" ? { amount: i.amount } : {}) });
      },
    },
    {
      name: "screen_zoom",
      description: "Look closer at a rectangle of the last picture (x, y, w, h in picture pixels), at full detail." + SCREEN_WHEN,
      schema: obj({ ...xy, w: { type: "number" }, h: { type: "number" } }, ["x", "y", "w", "h"]),
      describe: (i) => `zoom into ${n(i.w)}x${n(i.h)} at ${where(i)}`,
      run: async (i) => {
        const [x, y, w, h] = ["x", "y", "w", "h"].map((k) => field(i, k));
        if (x === undefined || y === undefined || w === undefined || h === undefined) return bad("Give x, y, w and h (numbers, in picture pixels).");
        return vision().zoom({ region: { x, y, w, h } });
      },
    },
  ];
}

/* ------------------------------------------------ workspace changes */

let workspaceAction: ((action: string, input: Record<string, unknown>, botId: string, threadId: string) => Promise<{ ok: boolean; text: string }>) | null = null;

/** The page carries out the change, with the same functions its UI uses. */
export function setWorkspaceAction(fn: (action: string, input: Record<string, unknown>, botId: string, threadId: string) => Promise<{ ok: boolean; text: string }>): void {
  workspaceAction = fn;
}

function lines(input: Record<string, unknown>): string {
  return Object.entries(input)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => k.replace(/_/g, " ") + ": " + (Array.isArray(v) ? v.join(", ") : String(v)))
    .join("\n")
    .slice(0, 1500);
}

function workspaceTools(): HostTool[] {
  const obj = (props: Record<string, unknown>, required: string[]) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  const tool = (action: string, description: string, props: Record<string, unknown>, required: string[], describe: (i: Record<string, unknown>) => string): HostTool => ({
    name: "workspace_" + action,
    description,
    schema: obj(props, required),
    describe,
    preview: lines,
    run: async (input, ctx) => {
      if (!workspaceAction) return { text: "The workspace isn't available right now.", isError: true };
      const res = await workspaceAction(action, input, ctx.botId, ctx.threadId);
      return { text: res.text, isError: !res.ok };
    },
  });
  const s = { type: "string" };
  return [
    tool(
      "set_theme",
      "Restyle the Clowder app when the user asks for a different look: save a theme and switch to it. Give #hex colours for dark and/or light mode. Keys: canvas (window background), rail (sidebar), panel, card, surface, raised, field (inputs), sunken, line (borders), ink (text), inkSecondary, inkTertiary, accent. Text (ink) must stay easy to read on canvas.",
      {
        name: s,
        dark: { type: "object", description: "Colours for dark mode, e.g. { canvas: '#0b1210', rail: '#0f1814', ink: '#e8f0ec', accent: '#3fbf7f' }" },
        light: { type: "object", description: "Colours for light mode" },
      },
      ["name"],
      (i) => 'theme "' + str(i.name) + '"',
    ),
    tool(
      "create_agent",
      "Create a new agent on the team. Use when the user asks for a new agent/bot/assistant.",
      { name: s, role: { type: "string", description: "Short job title" }, instructions: { type: "string", description: "Standing instructions" }, model: { type: "string", description: "Optional model name; default is your own model" } },
      ["name", "role"],
      (i) => '"' + str(i.name) + '" · ' + str(i.role),
    ),
    tool(
      "update_agent",
      "Change an existing agent: rename it, its role, instructions or model, set a monthly budget in US dollars (0 removes it), or pause/resume it.",
      { agent: { type: "string", description: "Agent name" }, name: s, role: s, instructions: s, model: s, budget: { type: "number" }, paused: { type: "boolean" } },
      ["agent"],
      (i) => str(i.agent),
    ),
    tool(
      "create_automation",
      "Create a scheduled automation (routine) that an agent runs on its own, e.g. a daily reminder. 'when' is plain words: 'every day at 8am', 'weekdays at 9:30', 'every monday at 10', 'every 30 minutes', 'tomorrow at 3pm'.",
      {
        name: { type: "string", description: "Short title" },
        agent: { type: "string", description: "Agent that runs it (default: you)" },
        instructions: { type: "string", description: "What the agent does each run" },
        when: s,
        type: { type: "string", enum: ["task", "goal"] },
        post_to_main: { type: "boolean", description: "Also post the result in the agent's main thread" },
        goal: { type: "string", description: "Goal it serves (created if new)" },
      },
      ["name", "instructions", "when"],
      (i) => '"' + str(i.name) + '" · ' + str(i.when),
    ),
    tool(
      "update_automation",
      "Change an automation by name: switch it on or off, rename it, change its instructions, schedule ('when') or agent, or delete it.",
      { automation: { type: "string", description: "Automation name" }, enabled: { type: "boolean" }, name: s, instructions: s, when: s, agent: s, delete: { type: "boolean" } },
      ["automation"],
      (i) => '"' + str(i.automation) + '"' + (i.delete ? " · delete" : typeof i.enabled === "boolean" ? (i.enabled ? " · on" : " · off") : ""),
    ),
    tool(
      "create_task",
      "Add a task to the Tasks board with an owner (an agent, or 'user'), an optional reviewer, and start it. The owner works until it's done, blocked or ready for review.",
      {
        title: s,
        owner: { type: "string", description: "Agent name, or 'user'" },
        done: { type: "string", description: "Definition of done" },
        reviewer: { type: "string", description: "Agent that reviews it" },
        you_approve: { type: "boolean", description: "The user approves before it's done" },
        blocked_by: { type: "array", items: { type: "string" }, description: "Task keys like CLW-3" },
        parent: { type: "string", description: "Parent task key" },
        goal: { type: "string", description: "Goal it serves (created if new)" },
        start: { type: "boolean", description: "Start now (default true)" },
      },
      ["title", "owner"],
      (i) => '"' + str(i.title) + '" → ' + str(i.owner),
    ),
    tool(
      "update_task",
      "Change a task by key (e.g. CLW-3): reassign it, edit its title or definition of done, comment on it (wakes the owner), or set status todo / in_progress / blocked / in_review / cancelled / reopen.",
      { task: s, owner: s, title: s, done: s, comment: s, status: { type: "string", enum: ["todo", "in_progress", "blocked", "in_review", "cancelled", "reopen"] } },
      ["task"],
      (i) => str(i.task),
    ),
  ];
}

/* -------------------------------------------------------------- memory */

let recallPage: ((botId: string, threadId: string, query: string) => Promise<string>) | null = null;

/** The page searches old threads and tasks: that history lives there. */
export function setRecall(fn: (botId: string, threadId: string, query: string) => Promise<string>): void {
  recallPage = fn;
}

/** Lessons, playbooks and looking up past work; the Chief can also share with the team. */
function learningTools(botId: string, threadId: string, chief: boolean): HostTool[] {
  const obj = (props: Record<string, unknown>, required: string[]) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  const tools: HostTool[] = [
    {
      name: "lesson_save",
      description:
        "Save a lesson for next time: something a result, a review or the user's correction taught you to do differently (e.g. 'Use sources from the last 6 months for market research'). One sentence; not facts about the user (memory_save is for those).",
      schema: obj({ lesson: { type: "string" }, tags: { type: "array", items: { type: "string" }, description: "A few keywords for when it applies" } }, ["lesson"]),
      describe: (i) => str(i.lesson).slice(0, 60),
      run: async (i) => ({ text: learning.addLesson(botId, str(i.lesson), Array.isArray(i.tags) ? i.tags.map(String) : [], "its own note") }),
    },
    {
      name: "playbook_save",
      description:
        "Save (or update) a playbook: the steps of a multi-step job that worked and will likely come up again, so next time you start from it. Include which tools/sites/files you used and any pitfalls.",
      schema: obj(
        {
          name: { type: "string", description: "Short name, e.g. 'Weekly sales recap'" },
          when: { type: "string", description: "When to use it, in one sentence" },
          steps: { type: "string", description: "Numbered markdown steps" },
        },
        ["name", "when", "steps"],
      ),
      describe: (i) => str(i.name),
      preview: (i) => str(i.steps).slice(0, 1500),
      run: async (i) => ({ text: learning.savePlaybook(botId, { name: str(i.name), when: str(i.when), steps: str(i.steps) }, "its own note") }),
    },
    {
      name: "playbook_read",
      description: "Open one of your playbooks (or the team's) by name and follow it.",
      schema: obj({ name: { type: "string" } }, ["name"]),
      describe: (i) => str(i.name),
      run: async (i) => ({ text: learning.readPlaybook(botId, str(i.name)) }),
    },
    {
      name: "recall_past_work",
      description:
        "Search your earlier conversations, finished tasks and routine runs for similar work, to reuse or update an earlier answer instead of redoing it. Returns the best matches with their dates.",
      schema: obj({ query: { type: "string", description: "Key words for the work you're looking for" } }, ["query"]),
      describe: (i) => str(i.query).slice(0, 60),
      run: async (i) => {
        if (!recallPage) return { text: "Past work can't be searched right now.", isError: true };
        return { text: await recallPage(botId, threadId, str(i.query).slice(0, 300)) };
      },
    },
  ];
  if (chief) {
    tools.push({
      name: "share_with_team",
      description: "As Chief of Staff, share one of your lessons or playbooks with every agent on the team.",
      schema: obj({ kind: { type: "string", enum: ["lesson", "playbook"] }, match: { type: "string", description: "The playbook name, or words from the lesson" } }, ["kind", "match"]),
      describe: (i) => str(i.kind) + ": " + str(i.match).slice(0, 50),
      run: async (i) => ({ text: learning.shareByName(botId, str(i.kind) === "playbook" ? "playbook" : "lesson", str(i.match), "the Chief of Staff") }),
    });
  }
  return tools;
}

function memoryTools(botId: string): HostTool[] {
  const obj = (props: Record<string, unknown>, required: string[]) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  const topic = { type: "string", description: "Optional topic file for detail, e.g. 'projects' or 'people'; leave out for MEMORY.md" };
  return [
    {
      name: "memory_save",
      description: "Save a lasting fact to your memory (a preference, a person, a project, a decision, how the user likes things done). One short sentence per note.",
      schema: obj({ note: { type: "string" }, topic }, ["note"]),
      describe: (i) => str(i.note).slice(0, 60),
      run: async (i) => ({ text: memory.save(botId, str(i.note), str(i.topic) || undefined) }),
    },
    {
      name: "memory_read",
      description: "Read one of your topic notes (MEMORY.md is already in your instructions).",
      schema: obj({ topic: { type: "string" } }, ["topic"]),
      describe: (i) => str(i.topic),
      run: async (i) => ({ text: memory.readTopic(botId, str(i.topic)) }),
    },
    {
      name: "memory_forget",
      description: "Remove notes that are wrong or out of date: every line containing the given words.",
      schema: obj({ text: { type: "string", description: "A few words from the note" }, topic }, ["text"]),
      describe: (i) => str(i.text).slice(0, 60),
      run: async (i) => ({ text: memory.forget(botId, str(i.text), str(i.topic) || undefined) }),
    },
    {
      name: "memory_rewrite",
      description: "Replace a whole memory file with a tidied version (merge duplicates, drop stale notes, move detail to topics). Use only when tidying; the old version is kept for undo.",
      schema: obj({ content: { type: "string", description: "The complete new markdown" }, topic }, ["content"]),
      describe: (i) => (str(i.topic) || "MEMORY.md") + " (" + str(i.content).split("\n").length + " lines)",
      preview: (i) => str(i.content).slice(0, 1500),
      run: async (i) => ({ text: memory.rewrite(botId, str(i.content), str(i.topic) || undefined) }),
    },
  ];
}

/** Roughly how many tokens each tool group adds to every message (descriptions + schemas). */
export function toolSizes(): Record<string, number> {
  const fakeFiles: FileApi = { list: () => [], read: () => "", write: () => ({ path: "", bytes: 0 }), root: () => null };
  const groups: Record<string, HostTool[]> = {
    // call_api rides on the web switch and grows with each saved key
    web: [fetchUrl, ...[serviceKeys.apiTool()].filter((t): t is HostTool => !!t)],
    files: fileTools(fakeFiles, "x"),
    browser: browserTools("shared"),
    data: [dataTool],
    computer: computerTools(),
    cloud: cloudTools(orgoDriver("00000000-0000-0000-0000-000000000000"), "cloud computer"),
    memory: [...memoryTools("x"), ...learningTools("x", "x", false)],
    workspace: workspaceTools(),
  };
  const out: Record<string, number> = {};
  for (const [k, list] of Object.entries(groups)) {
    out[k] = Math.round(list.reduce((n, t) => n + JSON.stringify({ name: t.name, description: t.description, schema: t.schema }).length, 0) / 4);
  }
  return out;
}

export function clearMcpCache(): void {
  mcpCache.clear();
}

export async function buildHostTools(
  req: RunRequest,
  protocol: "anthropic" | "openai",
  files: FileApi,
  signal: AbortSignal,
): Promise<{ set: ToolSet; tools: HostTool[] }> {
  if (req.tools.disabled) return { set: { client: [], serverWeb: false }, tools: [] };
  const tools: HostTool[] = [];
  const connectionOffer = appConnectionTool(req.tools.appConnections ?? []);
  if (connectionOffer) tools.push(connectionOffer);
  if (req.tools.web && protocol === "openai") tools.push(fetchUrl);
  // saved service keys ride on the web switch; none on a cloud desktop
  const api = req.tools.web ? serviceKeys.apiTool() : null;
  if (api) tools.push(api);
  if (req.tools.files && files.root(req.botId)) tools.push(...fileTools(files, req.botId));
  if (req.tools.browser) tools.push(...browserTools(browser.browserKey(req.tools.browserKey)));
  if (req.tools.data) tools.push(dataTool);
  if (req.tools.computer && computer.computerSupported()) {
    tools.push(...computerTools());
    if (canSeeImages(req.connection.kind, req.modelId)) tools.push(...screenTools());
  }
  const remote = remoteComputer.parseRemote(req.tools.cloud);
  if (remote) tools.push(...cloudTools(remoteDriver(remote.user, remote.host), `computer ${remote.host.split(".")[0]}`));
  else if (req.tools.cloud === privateDesktop.PRIVATE_ID) tools.push(...cloudTools(privateDriver, "private desktop"));
  else if (req.tools.cloud && orgo.isComputerId(req.tools.cloud)) tools.push(...cloudTools(orgoDriver(req.tools.cloud), "cloud computer"));
  if (req.tools.workspace) tools.push(...workspaceTools());
  if (req.tools.memory) tools.push(...memoryTools(req.botId), ...learningTools(req.botId, req.threadId, !!req.tools.workspace));
  // servers described by the page never carry headers or borrow the apps id
  const servers: McpServer[] = (req.tools.mcpServers ?? [])
    .filter((s) => s && s.id !== "composio")
    .map((s) => ({ ...s, extraHeaders: undefined }));
  try {
    const apps = await mcpServerFor(Array.isArray(req.tools.apps) ? req.tools.apps : []);
    if (apps) servers.push(apps);
  } catch {
    /* Composio unreachable: the reply goes on without app tools */
  }
  for (const server of servers) {
    try {
      tools.push(...(await mcpTools(server, signal)));
    } catch {
      /* an unreachable server shouldn't stop the reply */
    }
  }
  return { set: { client: tools, serverWeb: req.tools.web && protocol === "anthropic" }, tools };
}

/** A Linux desktop an agent sees through screenshots and drives with clicks, keys and commands. */
interface DesktopDriver {
  screenshot?: (opts: { quality?: number }) => Promise<orgo.Screenshot>;
  click?: (x: number, y: number, button: "left" | "right" | "middle", double: boolean) => Promise<string>;
  typeText?: (text: string) => Promise<string>;
  pressKey?: (key: string) => Promise<string>;
  scroll?: (x: number, y: number, direction: "up" | "down", amount: number) => Promise<string>;
  bash: (command: string, timeout: number) => Promise<string>;
  /** extra notes for the shell tool */
  shellNote?: string;
  /** permission key for its actions, instead of "cloud.act" (the user's own computers) */
  actKey?: string;
}

const orgoDriver = (id: string): DesktopDriver => ({
  screenshot: (o) => orgo.screenshot(id, o),
  click: (x, y, b, d) => orgo.click(id, x, y, b, d),
  typeText: (t) => orgo.typeText(id, t),
  pressKey: (k) => orgo.pressKey(id, k),
  scroll: (x, y, dir, n) => orgo.scroll(id, x, y, dir, n),
  bash: (c, t) => orgo.bash(id, c, t),
});

const privateDriver: DesktopDriver = {
  screenshot: (o) => privateDesktop.screenshot(o),
  click: (x, y, b, d) => privateDesktop.click(x, y, b, d),
  typeText: (t) => privateDesktop.typeText(t),
  pressKey: (k) => privateDesktop.pressKey(k),
  scroll: (x, y, dir, n) => privateDesktop.scroll(x, y, dir, n),
  bash: (c, t) => privateDesktop.bash(c, t),
  shellNote:
    " You are a normal user without admin rights (no sudo). Commands end with the call, background jobs too: to open an app on the screen, run clowder-open APP (for example clowder-open epiphany-browser https://example.com, or clowder-open xfce4-terminal).",
};

/** One of the user's own computers on their tailnet: only the shell, over Tailscale SSH. */
const remoteDriver = (user: string, host: string): DesktopDriver => ({
  bash: (c, t) => remoteComputer.runRemote(user, host, c, t),
  actKey: "remote.act",
  shellNote:
    " This is the user's own computer, reached over their private Tailscale network: work carefully, never delete or overwrite files you didn't create unless asked, and say what you changed. There is no screen to look at, only this shell.",
});

/** The agent's Linux desktop (an Orgo cloud computer, the private desktop on this PC, or the user's own computer): screenshots, clicks, keys and commands. */
function cloudTools(d: DesktopDriver, where: string): HostTool[] {
  const obj = (props: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object" as const, properties: props, required, additionalProperties: false });
  const n = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  // what a click hits, in the agent's words: the approval card shows it and a voice request is judged by it
  const target = (i: Record<string, unknown>) => quoted(str(i.target).replace(/\s+/g, " ").trim());
  const at = (i: Record<string, unknown>) => `${Math.round(n(i.x))}, ${Math.round(n(i.y))}`;
  const xy = { x: { type: "number", description: "Pixels from the left edge of the screenshot" }, y: { type: "number", description: "Pixels from the top edge of the screenshot" } };
  const all: HostTool[] = [
    {
      name: "cloud_screenshot",
      description:
        `Take a screenshot of your ${where} (a Linux desktop, normally 1280x720). Look before you act and after each step to check it worked. Coordinates for the other cloud tools are pixels in this picture, from its top-left corner.`,
      schema: obj(),
      describe: () => "screenshot",
      run: async () => {
        const shot = await d.screenshot!({ quality: 70 });
        return { text: `Screenshot of the ${where}, ${shot.width}x${shot.height}.`, image: { data: shot.data, mediaType: shot.mediaType } };
      },
    },
    {
      name: "cloud_click",
      description: `Click on the ${where}'s screen at x, y (from the latest screenshot). target: what you are clicking, in its own words, e.g. Send button. Set double for a double-click, or button for right/middle click.`,
      schema: obj({ ...xy, target: { type: "string", description: "What you are clicking, in its own words, e.g. Send button" }, button: { type: "string", enum: ["left", "right", "middle"] }, double: { type: "boolean" } }, ["x", "y", "target"]),
      describe: (i) => `${i.double ? "double-click" : "click"}${target(i) && `${target(i)} at`} ${at(i)}`,
      preview: (i) => `${i.double ? "Double-click" : "Click"}${target(i)} at ${at(i)} on the ${where}`,
      run: async (i) => ({ text: await d.click!(n(i.x), n(i.y), i.button === "right" || i.button === "middle" ? i.button : "left", i.double === true) }),
    },
    {
      name: "cloud_type",
      description: `Type text on the ${where}, into whatever has focus (click a field first).`,
      schema: obj({ text: { type: "string" } }, ["text"]),
      describe: (i) => `type ${str(i.text).length} characters`,
      preview: (i) => `Type on the ${where}: ${str(i.text).slice(0, 300)}`,
      run: async (i) => ({ text: await d.typeText!(str(i.text)) }),
    },
    {
      name: "cloud_key",
      description: `Press a key or combination on the ${where}. X11 key names, case-sensitive, joined with +: "Return", "Tab", "Escape", "BackSpace", "Page_Down", "ctrl+c", "ctrl+shift+t", "alt+F4".`,
      schema: obj({ key: { type: "string" } }, ["key"]),
      describe: (i) => str(i.key),
      preview: (i) => `Press ${str(i.key)} on the ${where}`,
      run: async (i) => ({ text: await d.pressKey!(str(i.key)) }),
    },
    {
      name: "cloud_scroll",
      description: `Scroll on the ${where} with the pointer at x, y. amount is the number of wheel steps (1-20).`,
      schema: obj({ ...xy, direction: { type: "string", enum: ["up", "down"] }, amount: { type: "number" } }, ["x", "y", "direction"]),
      describe: (i) => `scroll ${str(i.direction)} ${Math.round(n(i.amount, 3))}`,
      preview: (i) => `Scroll ${str(i.direction)} on the ${where}`,
      run: async (i) => ({ text: await d.scroll!(n(i.x), n(i.y), i.direction === "up" ? "up" : "down", n(i.amount, 3)) }),
    },
    {
      name: "cloud_bash",
      description:
        `Run a shell command on the ${where} (Linux, bash) and get its output and exit code. Faster than clicking for files, installs and scripts. timeout is in seconds (max 300).${d.shellNote ?? ""}`,
      schema: obj({ command: { type: "string" }, timeout: { type: "number" } }, ["command"]),
      describe: (i) => str(i.command).slice(0, 80),
      preview: (i) => `Run on the ${where}:
${str(i.command).slice(0, 1000)}`,
      run: async (i) => ({ text: await d.bash(str(i.command), n(i.timeout, 120)) }),
    },
  ];
  // a computer with no screen here (the user's own, over SSH) gets only the shell
  const tools = d.screenshot ? all : all.filter((t) => t.name === "cloud_bash");
  return d.actKey ? tools.map((t) => (t.name === "cloud_screenshot" ? t : { ...t, key: d.actKey })) : tools;
}
