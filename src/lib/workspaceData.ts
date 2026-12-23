/**
 * The workspace as SQL tables: what the Data tab shows you and what agents
 * query with query_workspace. Queries run in the page (alasql in the browser
 * sandbox) and are read-only: one SELECT, no file, network or table-changing
 * statements.
 */
import { describeSchedule } from "./schedule";
import { getState } from "../state/store";

export type Row = Record<string, unknown>;

/** Files you loaded in the Data tab, visible to agents too until the app closes. */
const loaded: Record<string, Row[]> = {};

export function loadedTables(): Record<string, Row[]> {
  return loaded;
}

export function addLoadedTable(name: string, rows: Row[]): void {
  loaded[name] = rows;
}

export function snapshotTables(): Record<string, Row[]> {
  const s = getState();
  const nameOf = (id: string) => (id === "user" ? "you" : (s.bots.find((b) => b.id === id)?.name ?? id));
  const threads = Object.values(s.threads);
  const messages: Row[] = [];
  const handoffs: Row[] = [];
  for (const t of threads) {
    for (const m of t.messages) {
      messages.push({
        thread_id: t.id,
        agent: nameOf(t.botId),
        author: m.author === "bot" ? nameOf(m.botId ?? t.botId) : m.author,
        kind: m.body.kind,
        text: m.body.kind === "text" ? m.body.text : m.body.kind === "handoff" ? m.body.question : "",
        at: new Date(m.at).toISOString(),
      });
      if (m.body.kind === "handoff") {
        handoffs.push({ from_agent: nameOf(m.body.fromBotId), to_agent: nameOf(m.body.toBotId), status: m.body.status, question: m.body.question });
      }
    }
  }
  const taskKey = (id?: string) => (id ? (s.tasks.find((t) => t.id === id)?.key ?? null) : null);
  return {
    agents: s.bots.map((b) => ({ id: b.id, name: b.name, role: b.role, model: b.modelId, chief: !!b.chief, thinking: b.thinking, paused: !!b.paused, budget: b.budget ?? null })),
    threads: threads.map((t) => ({
      id: t.id,
      agent: nameOf(t.botId),
      title: t.title,
      parent_id: t.parentId ?? null,
      status: t.status,
      messages: t.messages.length,
      updated: new Date(t.at).toISOString(),
    })),
    messages,
    handoffs,
    usage: s.usage.map((u) => ({ connection: u.connectionId, model: u.model, agent: nameOf(u.botId), input: u.input, output: u.output, at: new Date(u.at).toISOString() })),
    // proposed tasks are the user's to accept; agents don't see them
    tasks: s.tasks.filter((t) => !t.proposed).map((t) => ({
      key: t.key,
      title: t.title,
      owner: nameOf(t.ownerId),
      status: t.status,
      parent: taskKey(t.parentId),
      goal: s.goals.find((g) => g.id === t.goalId)?.title ?? null,
      blocker: t.blocker ?? null,
      updated: new Date(t.updatedAt).toISOString(),
    })),
    goals: s.goals.map((g) => ({ id: g.id, title: g.title, status: g.status })),
    automations: s.automations.map((a) => ({
      name: a.name,
      agent: nameOf(a.botId),
      schedule: describeSchedule(a.schedule),
      enabled: a.enabled,
      next_run: new Date(a.nextRun).toISOString(),
      last_run: a.lastRun ? new Date(a.lastRun).toISOString() : null,
    })),
  };
}

// one list for the Data tab and for wrapping query results from imported files (src/lib/outsideData.ts)
export { BUILT_IN_TABLES } from "./outsideData";

// alasql can read and write files and URLs (CSV(), INTO XLSX(), REQUIRE…) and change tables
const FORBIDDEN = /\b(INTO|CSV|TSV|TAB|XLSX?|JSON|TXT|FILE|HTML|ATTACH|DETACH|REQUIRE|SOURCE|LOAD|CREATE|DROP|INSERT|UPDATE|DELETE|ALTER|TRUNCATE|DECLARE|EXEC|SET|USE|RECORDSET|PROMISE|ASSERT)\b|[`;]|->/i;

export interface QueryResult {
  rows: Row[];
  columns: string[];
  ms: number;
}

/** Run one read-only query over the workspace (and loaded files). */
export async function runWorkspaceQuery(sql: string): Promise<QueryResult> {
  const query = sql.trim().replace(/;+\s*$/, "");
  if (!/^(SELECT|WITH)\b/i.test(query)) throw new Error("Only SELECT queries are allowed.");
  if (FORBIDDEN.test(query)) throw new Error("That query uses something that isn't allowed here (files, URLs or changing tables). Use a plain SELECT.");
  const started = performance.now();
  const { default: alasql } = await import("alasql");
  const db = new alasql.Database();
  const tables = { ...snapshotTables(), ...loaded };
  for (const [name, rows] of Object.entries(tables)) {
    db.exec(`CREATE TABLE ${name}`);
    (db.tables as Record<string, { data: Row[] }>)[name]!.data = rows.map((r) => ({ ...r }));
  }
  const out = db.exec(query) as unknown;
  const rows = Array.isArray(out) ? (out as Row[]) : [{ result: out }];
  const columns = [...new Set(rows.flatMap((r) => (r && typeof r === "object" ? Object.keys(r) : ["value"])))];
  return { rows, columns, ms: performance.now() - started };
}

/** Rows as a compact text table for an agent. */
export function rowsAsText(result: QueryResult, limit = 100): string {
  if (!result.rows.length) return "No rows.";
  const cell = (v: unknown) => (v === null || v === undefined ? "null" : String(v).replace(/\s+/g, " ").slice(0, 160));
  const lines = [result.columns.join(" | "), ...result.rows.slice(0, limit).map((r) => result.columns.map((c) => cell(r[c])).join(" | "))];
  return lines.join("\n") + (result.rows.length > limit ? `\n…${result.rows.length - limit} more rows (add LIMIT or filter)` : "");
}

/** Answer agents' query_workspace calls from the desktop host. */
export function answerWorkspaceQueries(): () => void {
  const api = window.desktop?.data;
  if (!api) return () => undefined;
  return api.onQuery((id, sql) => {
    runWorkspaceQuery(sql)
      .then((result) => api.answer(id, rowsAsText(result)))
      .catch((error: unknown) => api.answer(id, `Query failed: ${error instanceof Error ? error.message : String(error)}`));
  });
}
