import type { Automation, ExternalWatch } from "../types";

export interface ExternalRecord {
  id: string;
  at: number;
  kind: string;
  data: Record<string, unknown>;
}
export interface ExternalBatch { id: string; records: ExternalRecord[]; at: number; manual?: boolean }
export interface ExternalWatchStatus {
  phase: "saving" | "off" | "watching" | "checking" | "queued" | "running" | "attention" | "error";
  lastCheck?: number;
  nextCheck?: number;
  error?: string;
  pending: number;
  batch?: ExternalBatch;
  flight?: { id: string; at: number; threadId?: string };
}

export const EXTERNAL_LABEL = { gmail: "New Gmail messages", calendar: "Calendar changes", github: "GitHub activity", file: "File contents change" } as const;
export const watchApp = (w: ExternalWatch) => w.kind === "file" ? undefined : w.kind;

export function defaultWatch(kind: ExternalWatch["kind"]): ExternalWatch {
  if (kind === "gmail") return { kind, query: "in:inbox" };
  if (kind === "calendar") return { kind, calendarId: "primary", query: "" };
  if (kind === "github") return { kind, owner: "", repo: "", event: "pull-request-opened" };
  return { kind, path: "" };
}

/** Rebuild known fields only; paths, credentials and arbitrary endpoints cannot be smuggled in. */
export function parseExternalWatch(value: unknown, bound = false): ExternalWatch {
  if (!value || typeof value !== "object") throw Error("Choose what to watch.");
  const x = value as Record<string, unknown>;
  const string = (key: string, max: number, fallback = ""): string => {
    const v = x[key] ?? fallback;
    if (typeof v !== "string" || v.length > max || /[\u0000-\u001f]/.test(v)) throw Error(`Check the watch's ${key}.`);
    return v.trim();
  };
  let w: ExternalWatch;
  if (x.kind === "gmail") w = { kind: x.kind, query: string("query", 500), accountId: string("accountId", 200) || undefined };
  else if (x.kind === "calendar") w = { kind: x.kind, calendarId: string("calendarId", 200, "primary") || "primary", query: string("query", 300), accountId: string("accountId", 200) || undefined };
  else if (x.kind === "github") {
    const owner = string("owner", 100), repo = string("repo", 100);
    if (!/^[A-Za-z0-9_-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo) || repo === "." || repo === "..") throw Error("Enter a GitHub owner and repository name.");
    if (!["all", "pull-request-opened", "issue-opened", "push"].includes(String(x.event))) throw Error("Choose a GitHub event.");
    w = { kind: x.kind, owner, repo, event: x.event as "all", accountId: string("accountId", 200) || undefined };
  } else if (x.kind === "file") {
    const path = string("path", 500).replace(/\\/g, "/");
    if (!path || path.startsWith("/") || path.includes(":") || path.split("/").some((s) => !s || s === "." || s === "..")) throw Error("Use a file path inside the agent's working folder, such as notes/report.md.");
    w = { kind: x.kind, path, deviceId: string("deviceId", 200) || undefined };
  } else throw Error("Choose Gmail, Calendar, GitHub or a file.");
  if (x.armedAt !== undefined) {
    if (typeof x.armedAt !== "number" || !Number.isFinite(x.armedAt) || x.armedAt <= 0) throw Error("Save the watch to set its start time.");
    w.armedAt = x.armedAt;
  }
  if (bound && (!w.armedAt || (w.kind === "file" ? !w.deviceId : !w.accountId))) throw Error("Edit and save this watch on the computer/account that should run it.");
  return w;
}

export function externalSignature(a: Pick<Automation, "botId" | "prompt" | "externalWatch" | "runOn" | "type" | "attachments" | "maxMinutes" | "postTo">): string {
  return JSON.stringify({ botId: a.botId, prompt: a.prompt, watch: parseExternalWatch(a.externalWatch), runOn: a.runOn, type: a.type, attachments: a.attachments, maxMinutes: a.maxMinutes, postTo: a.postTo });
}

export function describeExternal(w: ExternalWatch | undefined): string {
  if (!w) return "Choose an external event";
  if (w.kind === "file") return `When ${w.path || "a file"} changes`;
  if (w.kind === "github") return `GitHub · ${w.owner}/${w.repo}`;
  return EXTERNAL_LABEL[w.kind];
}
