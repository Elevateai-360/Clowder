import { createHash } from "node:crypto";
import type { ExternalWatch } from "../types";
import type { ExternalRecord } from "../lib/externalEvents";

export type WatchRead = (app: string, account: string, endpoint: string, query: Record<string, string>, signal: AbortSignal) => Promise<unknown>;
type Obj = Record<string, any>;
function object(v: unknown): Obj { if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Unexpected app response."); return v as Obj; }
function rows(v: Obj, key: string): Obj[] {
  if (v[key] === undefined) return [];
  if (!Array.isArray(v[key])) throw Error("Unexpected app response.");
  return v[key].map(object);
}
export const digest = (v: string) => createHash("sha256").update(v).digest("hex");

/** Explicit connection check: minimal read, no event queue or model run. */
export async function testWatchRead(w: Exclude<ExternalWatch, { kind: "file" }>, read: WatchRead, signal: AbortSignal): Promise<void> {
  if (w.kind === "gmail") await read("gmail", w.accountId!, "https://gmail.googleapis.com/gmail/v1/users/me/messages", { maxResults: "1", fields: "messages/id", ...(w.query ? { q: w.query } : {}) }, signal);
  else if (w.kind === "calendar") await read("calendar", w.accountId!, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(w.calendarId)}/events`, { maxResults: "1", fields: "items/id", ...(w.query ? { q: w.query } : {}) }, signal);
  else await read("github", w.accountId!, `https://api.github.com/repos/${w.owner}/${w.repo}/events`, { per_page: "1" }, signal);
}

/** Bounded reads fail without advancing the cursor when the filter is too broad. */
export async function readExternal(w: Exclude<ExternalWatch, { kind: "file" }>, since: number, read: WatchRead, signal: AbortSignal, seen: string[] = []): Promise<ExternalRecord[]> {
  const records: ExternalRecord[] = [];
  const push = (r: ExternalRecord) => { if (!Number.isFinite(r.at)) throw Error("The app returned an event without a date."); if (r.at >= since && !seen.includes(r.id)) records.push(r); if (records.length > 50) throw Error("More than 50 changes matched. Narrow the filter, then edit and save the watch."); };
  if (w.kind === "github") {
    for (let page = 1; page <= 3; page++) {
      const raw = await read("github", w.accountId!, `https://api.github.com/repos/${w.owner}/${w.repo}/events`, { per_page: "100", page: String(page) }, signal);
      if (!Array.isArray(raw)) throw Error("Unexpected GitHub response.");
      for (const item of raw) {
        const r = object(item), p = r.payload ?? {}, at = Date.parse(r.created_at);
        if (typeof r.id !== "string") throw Error("Unexpected GitHub event.");
        const matches = w.event === "all" || w.event === "push" && r.type === "PushEvent" || w.event === "pull-request-opened" && r.type === "PullRequestEvent" && p.action === "opened" || w.event === "issue-opened" && r.type === "IssuesEvent" && p.action === "opened";
        if (matches) push({ id: String(r.id), at, kind: String(r.type), data: { repository: `${w.owner}/${w.repo}`, actor: r.actor?.login, action: p.action, title: p.pull_request?.title ?? p.issue?.title, url: p.pull_request?.html_url ?? p.issue?.html_url, ref: p.ref, head: p.head } });
      }
      if (raw.length < 100 || Date.parse(raw.at(-1)?.created_at) < since) return records;
    }
    throw Error("GitHub's recent event window is full. Narrow the watch or save it again to start from now.");
  }
  let pageToken = "";
  for (let page = 0; page < 5; page++) {
    if (w.kind === "gmail") {
      const endpoint = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
      const list = object(await read("gmail", w.accountId!, endpoint, { q: `${w.query ? `(${w.query}) ` : ""}after:${Math.floor(since / 1000)}`, maxResults: "50", ...(pageToken ? { pageToken } : {}) }, signal));
      for (const m of rows(list, "messages")) {
        if (typeof m.id !== "string") throw Error("Unexpected Gmail message.");
        if (seen.includes(`gmail:${m.id}`)) continue;
        const r = object(await read("gmail", w.accountId!, `${endpoint}/${encodeURIComponent(m.id)}`, { format: "metadata", fields: "id,threadId,internalDate,payload/headers" }, signal));
        const headers = rows(r.payload ?? {}, "headers");
        const header = (name: string) => String(headers.find((h) => String(h.name).toLowerCase() === name)?.value ?? "").slice(0, 1000);
        push({ id: `gmail:${r.id}`, at: Number(r.internalDate), kind: "gmail", data: { messageId: r.id, threadId: r.threadId, subject: header("subject"), from: header("from"), url: `https://mail.google.com/mail/u/0/#inbox/${r.id}` } });
      }
      pageToken = list.nextPageToken ?? "";
    } else {
      const list = object(await read("calendar", w.accountId!, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(w.calendarId)}/events`, { updatedMin: new Date(since).toISOString(), maxResults: "100", showDeleted: "true", ...(w.query ? { q: w.query } : {}), ...(pageToken ? { pageToken } : {}) }, signal));
      for (const r of rows(list, "items")) {
        if (typeof r.id !== "string" || !r.updated) throw Error("Unexpected Calendar event.");
        push({ id: `calendar:${r.id}:${r.etag ?? r.updated}`, at: Date.parse(r.updated), kind: "calendar", data: { eventId: r.id, title: String(r.summary ?? "(untitled)").slice(0, 1000), status: r.status, start: r.start, end: r.end, url: r.htmlLink } });
      }
      pageToken = list.nextPageToken ?? "";
    }
    if (!pageToken) return records;
    if (typeof pageToken !== "string") throw Error("Unexpected pagination response.");
  }
  throw Error("Too many changes matched. Narrow the filter and save the watch again.");
}
