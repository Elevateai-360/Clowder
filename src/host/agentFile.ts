/// <reference types="node" />
/**
 * Export an agent to a readable folder, and import one back (src/lib/agentExport.ts).
 * The package is the one "Share agent" builds (share.pack: secrets scrubbed), written
 * to disk instead of uploaded; Import checks it like a downloaded share and installs
 * it through the same path (share.writeSnapshot).
 */
import fs from "node:fs";
import path from "node:path";
import { EXPORT_FILE, EXPORT_MARK, exportFiles, exportFolderName, MAX_IMPORT_BYTES, parseExport, readBackEdits, type EditedPart, type ExportFolder } from "../lib/agentExport";
import type { AgentSnapshot, ShareSummary } from "../lib/agentSnapshot";
import { pack, previewOf, writeSnapshot, type LocalWriteResult, type OpenedShare, type ShareDeps, type SharePayload } from "./share";

export interface ExportResult {
  folder: string;
  summary: ShareSummary;
}

/** A folder that doesn't exist yet: "Nova (Clowder agent)", then "… 2", "… 3". */
function freshFolder(parent: string, name: string): string {
  let target = path.join(parent, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(parent, `${name} ${i}`);
  return target;
}

/** Write the agent's export folder inside `parent`. Never overwrites: a new folder each time. */
export function exportAgent(deps: ShareDeps, payload: SharePayload, parts: unknown, parent: string): ExportResult {
  if (typeof parent !== "string" || !path.isAbsolute(parent) || !fs.existsSync(parent)) throw new Error("Pick a folder to export to.");
  const { snapshot, summary } = pack(deps, payload, parts);
  const folder = freshFolder(parent, exportFolderName(snapshot.agent.name));
  for (const f of exportFiles(snapshot)) {
    const target = path.resolve(folder, f.path);
    // exportFiles only makes relative paths without "..", but check anyway
    if (target !== folder && !target.startsWith(folder + path.sep)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content, "utf8");
  }
  exported.add(folder);
  return { folder, summary };
}

/** Limits on what Import reads back from the folder's Markdown and files/. */
const MAX_READ_FILE = 2 * 1024 * 1024;
// room for the package's own 30 MB of files plus the Markdown around them
const MAX_READ_TOTAL = 64 * 1024 * 1024;
// above the 500 files an export can hold, so a full export plus a few added files is listed whole
const MAX_LISTED = 2000;
const MAX_DEPTH = 20;

/** The export folder as readBackEdits sees it: text files inside it only, no links, within the limits. */
function folderReader(root: string): ExportFolder {
  let total = 0;
  const inside = (rel: string) => {
    const full = path.resolve(root, rel);
    return full === root || full.startsWith(root + path.sep) ? full : null;
  };
  return {
    read(rel) {
      const full = inside(rel);
      if (!full) return null;
      try {
        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
        } catch {
          return null; // not there
        }
        if (!st.isFile()) return null; // a folder or a link: not a file the export wrote
        // there, but too big, over the budget or binary: undefined keeps the package's copy
        if (st.size > MAX_READ_FILE || total + st.size > MAX_READ_TOTAL) return undefined;
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) return undefined;
        total += st.size;
        return buf.toString("utf8");
      } catch {
        return undefined;
      }
    },
    list(dir) {
      const base = inside(dir);
      if (!base) return null;
      try {
        if (!fs.lstatSync(base).isDirectory()) return null;
      } catch {
        return null;
      }
      const out: string[] = [];
      let seen = 0; // files and folders: a folder of empty folders can't keep it busy
      const walk = (abs: string, rel: string, depth: number) => {
        for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
          if (out.length >= MAX_LISTED || ++seen > MAX_LISTED * 4) return;
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) {
            if (depth < MAX_DEPTH) walk(path.join(abs, e.name), r, depth + 1);
          } else if (e.isFile()) out.push(r); // links are skipped
        }
      };
      try {
        walk(base, "", 0);
      } catch {
        /* unreadable part: what was listed so far */
      }
      return out;
    },
  };
}

/** A folder Export made: its README.md carries the "Exported from Clowder" line. */
function isExportFolder(dir: string): boolean {
  try {
    const readme = path.join(dir, "README.md");
    const st = fs.lstatSync(readme);
    if (!st.isFile() || st.size > MAX_READ_FILE) return false;
    return fs.readFileSync(readme, "utf8").includes(EXPORT_MARK);
  } catch {
    return false;
  }
}

const opened = new Map<string, AgentSnapshot>();
let seq = 0;
/** folders this session exported: the only ones "show the folder" opens */
const exported = new Set<string>();

/** Open an exported folder in Explorer / Finder. Anything else is refused. */
export function exportedFolder(folder: unknown): string | null {
  return typeof folder === "string" && exported.has(folder) ? folder : null;
}

/** Read and check an exported package. Kept here until it's added or the app closes. */
export function openExport(file: string): OpenedShare & { id: string; edited: EditedPart[] } {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error("Pick an exported agent.");
  // a folder picked by mistake: look for the package inside it
  const target = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, EXPORT_FILE) : file;
  let size: number;
  try {
    size = fs.statSync(target).size;
  } catch {
    throw new Error(`No ${EXPORT_FILE} there. Pick the ${EXPORT_FILE} file inside an exported folder.`);
  }
  if (size > MAX_IMPORT_BYTES) throw new Error("This export is larger than Clowder allows.");
  // the Markdown next to it may have been edited: read it back over the package, but only
  // in an export folder (its README says so), never from a json dropped among other files
  const pkg = parseExport(fs.readFileSync(target, "utf8"));
  const dir = path.dirname(target);
  const { snapshot, edited } = isExportFolder(dir) ? readBackEdits(pkg, folderReader(dir)) : { snapshot: pkg, edited: [] as EditedPart[] };
  const id = `file-${++seq}`;
  // one import at a time: an earlier one that was never added is let go
  opened.clear();
  opened.set(id, snapshot);
  return { id, snapshot: previewOf(snapshot), edited };
}

/** Write the opened export's memory, lessons and files for the new agent. */
export function writeLocal(deps: ShareDeps, id: unknown, newBotId: unknown): LocalWriteResult {
  if (typeof id !== "string" || !opened.has(id)) throw new Error("Pick the export again, then import it.");
  if (typeof newBotId !== "string" || !/^[\w-]{1,80}$/.test(newBotId)) throw new Error("bad agent id");
  const out = writeSnapshot(deps, opened.get(id)!, newBotId);
  opened.delete(id);
  return out;
}
