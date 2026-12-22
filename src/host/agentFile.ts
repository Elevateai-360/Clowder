/// <reference types="node" />
/**
 * Export an agent to a readable folder, and import one back (src/lib/agentExport.ts).
 * The package is the one "Share agent" builds (share.pack: secrets scrubbed), written
 * to disk instead of uploaded; Import checks it like a downloaded share and installs
 * it through the same path (share.writeSnapshot).
 */
import fs from "node:fs";
import path from "node:path";
import { EXPORT_FILE, exportFiles, exportFolderName, MAX_IMPORT_BYTES, parseExport } from "../lib/agentExport";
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

const opened = new Map<string, AgentSnapshot>();
let seq = 0;
/** folders this session exported: the only ones "show the folder" opens */
const exported = new Set<string>();

/** Open an exported folder in Explorer / Finder. Anything else is refused. */
export function exportedFolder(folder: unknown): string | null {
  return typeof folder === "string" && exported.has(folder) ? folder : null;
}

/** Read and check an exported package. Kept here until it's added or the app closes. */
export function openExport(file: string): OpenedShare & { id: string } {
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
  const snapshot = parseExport(fs.readFileSync(target, "utf8"));
  const id = `file-${++seq}`;
  // one import at a time: an earlier one that was never added is let go
  opened.clear();
  opened.set(id, snapshot);
  return { id, snapshot: previewOf(snapshot) };
}

/** Write the opened export's memory, lessons and files for the new agent. */
export function writeLocal(deps: ShareDeps, id: unknown, newBotId: unknown): LocalWriteResult {
  if (typeof id !== "string" || !opened.has(id)) throw new Error("Pick the export again, then import it.");
  if (typeof newBotId !== "string" || !/^[\w-]{1,80}$/.test(newBotId)) throw new Error("bad agent id");
  const out = writeSnapshot(deps, opened.get(id)!, newBotId);
  opened.delete(id);
  return out;
}
