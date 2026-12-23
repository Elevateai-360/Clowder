// Run: bash .superpowers/all.sh costForecast
// Before an automation runs, what one run and a month of runs will cost (spec docs/superpowers/specs/2026-12-19-cost-forecast-design.md).
import assert from "node:assert/strict";
import type { Automation, Bot, Message, ProviderConnection, Thread, UsageRecord } from "../types";
import { describeForecast, describeReply, forecastAll, forecastAutomation, forecastReply, pastRuns, runsPerMonth, type ForecastState } from "./costForecast";
import { setListPrices } from "./pricing";

setListPrices({ "~deepseek/deepseek-flash-latest": { input: 0.1, output: 0.5 } }); // 100k in + 5k out = $0.0125
const NOW = new Date(2026, 11, 19, 12).getTime();
const DAY = 86_400_000;
const conn = (id: string, kind: string, name: string): ProviderConnection => ({ id, kind, name, enabled: true, hasKey: true, baseUrl: "https://x.test", models: [] }) as unknown as ProviderConnection;
const bot = (id: string, name: string, modelId: string, budget?: number): Bot => ({ id, name, modelId, budget }) as unknown as Bot;
const auto = (id: string, extra: Partial<Automation> = {}): Automation => ({
  id, name: id, botId: "brody", prompt: "p", enabled: true, nextRun: 0, schedule: { kind: "daily", time: "08:00", start: NOW - 60 * DAY }, ...extra,
});
const botMsg = (at: number, streaming = false): Message => ({ id: `m${at}`, author: "bot", at, body: { kind: "text", text: "done" }, streaming }) as unknown as Message;
function base(): ForecastState {
  return {
    automations: [], threads: {}, usage: [],
    bots: [bot("brody", "Brody", "ds::deepseek-flash", 5), bot("coach", "Coach", "gpt::gpt-6.2-sol"), bot("lm", "Local", "ol::llama"), bot("odd", "Odd", "ds::mystery")],
    connections: [conn("ds", "deepseek", "DeepSeek"), conn("gpt", "chatgpt", "ChatGPT plan"), conn("ol", "ollama", "Ollama")],
    prefs: { prices: {}, spendLimits: {} },
  };
}
/** a finished run thread at `at` with one usage record a minute later */
function addRun(s: ForecastState, a: Automation, at: number, input = 100_000, output = 5_000, opts: { tagged?: boolean; streaming?: boolean; botId?: string } = {}) {
  const tagged = opts.tagged ?? true;
  const id = `t${Object.keys(s.threads).length}`;
  s.threads[id] = { id, botId: a.botId, title: `⏱ ${a.name}`, at, status: "active", messages: [botMsg(at + 1000, opts.streaming)], ...(tagged ? { automationId: a.id } : {}) } as Thread;
  s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: opts.botId ?? a.botId, at: at + 60_000, input, output, ...(tagged ? { automationId: a.id } : {}) } as UsageRecord);
  return id;
}
const near = (x: number | undefined, y: number, eps = 1e-9) => assert.ok(x !== undefined && Math.abs(x - y) <= eps, `${x} ≈ ${y}`);

// 12 tagged daily runs → median of the last 10, 30 runs a month
{
  const s = base(); const a = auto("brief"); s.automations.push(a);
  for (let i = 12; i >= 1; i--) addRun(s, a, NOW - i * DAY);
  const f = forecastAutomation(a, s, NOW);
  assert.equal(f.kind, "dollars"); assert.equal(f.basis, "runs"); assert.equal(f.runsCounted, 10);
  near(f.perRun, 0.0125); assert.ok(Math.abs((f.runsPerMonth ?? 0) - 30) <= 1, String(f.runsPerMonth));
  near(f.perMonth, 0.0125 * f.runsPerMonth!); assert.equal(f.highest, undefined);
  // a runaway run: median holds, highest shows
  addRun(s, a, NOW - DAY / 2, 1_000_000, 50_000);
  const g = forecastAutomation(a, s, NOW);
  near(g.perRun, 0.0125); near(g.highest, 0.125);
  assert.equal(pastRuns(a, s).length, 10);
}
// a teammate's usage in the run counts at the teammate's own model price
{
  const s = base(); const a = auto("team"); s.automations.push(a);
  addRun(s, a, NOW - DAY);
  s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody2", at: NOW - DAY + 120_000, input: 100_000, output: 5_000, automationId: "team" });
  s.bots.push(bot("brody2", "Helper", "ds::deepseek-flash"));
  near(forecastAutomation(a, s, NOW).perRun, 0.025);
}
// first-run guesses
{
  const s = base(); const other = auto("other"); s.automations.push(other);
  for (let i = 3; i >= 1; i--) addRun(s, other, NOW - i * DAY, 200_000, 10_000);
  const fresh = auto("fresh"); s.automations.push(fresh);
  const f = forecastAutomation(fresh, s, NOW);
  assert.equal(f.basis, "other-automations"); near(f.perRun, 0.025); assert.equal(f.runsCounted, 0);
  const s2 = base(); s2.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - DAY, input: 100_000, output: 5_000 });
  assert.equal(forecastAutomation(fresh, s2, NOW).basis, "replies");
  const s3 = base();
  assert.equal(forecastAutomation(fresh, s3, NOW).kind, "none");
  assert.equal(forecastAutomation(auto("g", { type: "goal" }), s3, NOW).goal, true);
}
// free, unpriced, missing (Review Focus 1)
{
  const s = base();
  const coach = forecastAutomation(auto("c", { botId: "coach" }), s, NOW);
  assert.deepEqual([coach.kind, coach.freeReason], ["free", "plan"]);
  assert.deepEqual([forecastAutomation(auto("l", { botId: "lm" }), s, NOW).freeReason], ["local"]);
  const odd = auto("o", { botId: "odd" }); s.automations.push(odd); addRun(s, odd, NOW - DAY);
  const t = forecastAutomation(odd, s, NOW); assert.equal(t.kind, "tokens"); assert.equal(t.perRun, 105_000);
  assert.equal(forecastAutomation(auto("x", { botId: "gone" }), s, NOW).kind, "none");
  s.connections = s.connections.filter((c) => c.id !== "ds");
  assert.equal(forecastAutomation(auto("y"), s, NOW).kind, "none");
}
// legacy runs by title; unfinished ones don't count; same-name automations share once (Review Focus 2, 3)
{
  const s = base(); const a = auto("Morning brief"); s.automations.push(a);
  for (let i = 3; i >= 1; i--) addRun(s, a, NOW - i * DAY, 100_000, 5_000, { tagged: false });
  addRun(s, a, NOW - DAY / 4, 100_000, 5_000, { tagged: false, streaming: true });
  assert.equal(pastRuns(a, s).length, 3);
  near(forecastAutomation(a, s, NOW).perRun, 0.0125);
  const twin = auto("Morning brief-2", { name: "Morning brief" }); s.automations.push(twin);
  assert.equal(pastRuns(a, s).length + pastRuns(twin, s).length, 3, "counted once across both");
}
// a 15-minute interval: 2880 runs in 30 days, quickly (Review Focus 5)
{
  const s = base(); const a = auto("often", { schedule: { kind: "interval", time: "00:00", everyMinutes: 15, start: NOW - DAY } });
  const t0 = performance.now(); const n = runsPerMonth(a, s, NOW)!; const ms = performance.now() - t0;
  assert.ok(Math.abs(n - 2880) <= 4, String(n)); assert.ok(ms < 50, `${ms} ms`);
  const hook = auto("hook", { trigger: "webhook" }); s.automations.push(hook);
  assert.equal(runsPerMonth(hook, s, NOW), undefined, "no history: per run only");
  for (let i = 1; i <= 4; i++) addRun(s, hook, NOW - i * 5 * DAY);
  addRun(s, hook, NOW - 40 * DAY);
  assert.equal(runsPerMonth(hook, s, NOW), 4, "runs in the last 30 days");
}
// budget and limit warnings
{
  const s = base(); const a = auto("daily5"); s.automations.push(a);
  for (let i = 3; i >= 1; i--) addRun(s, a, NOW - i * DAY, 400_000, 20_000); // $0.05 a run
  s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - 2 * 3_600_000, input: 47_200_000, output: 0 }); // $4.72 of chat
  // spent this month: 3 × 0.05 + 4.72 = 4.87 → passes $5 on the 3rd run from now (Dec 20, 21, 22 at 08:00)
  const f = forecastAutomation(a, s, NOW);
  const w = f.warnings.find((x) => x.kind === "budget")!;
  assert.equal(w.name, "Brody"); assert.equal(w.cap, 5);
  assert.equal(new Date(w.reachedAt!).getDate(), 22);
  s.prefs.spendLimits = { ds: 5 };
  assert.ok(forecastAutomation(a, s, NOW).warnings.some((x) => x.kind === "limit" && x.name === "DeepSeek"));
  // switched off automations don't add to anyone else's warning
  assert.equal(forecastAll({ ...s, automations: [{ ...a, enabled: false }] }, NOW).perMonth, 0);
  assert.ok(forecastAll(s, NOW).perMonth > 1);
}
// the words
{
  const base0 = { warnings: [] as never[], runsCounted: 12 };
  assert.deepEqual(describeForecast({ ...base0, kind: "dollars", basis: "runs", perRun: 0.04, perMonth: 1.2, runsPerMonth: 30 }, { trigger: "schedule" }, "Brody"), { line: "≈ $0.04 a run · ≈ $1.20 a month", note: "from 12 past runs", warnings: [] });
  assert.equal(describeForecast({ ...base0, kind: "dollars", basis: "runs", perRun: 0.04, highest: 0.3, perMonth: 1.2, runsPerMonth: 30 }, { trigger: "schedule" }, "Brody").line, "≈ $0.04 a run (once $0.30) · ≈ $1.20 a month");
  assert.equal(describeForecast({ ...base0, kind: "dollars", basis: "runs", perRun: 0.04 }, { trigger: "external", externalWatch: { kind: "gmail", query: "" } }, "Brody").line, "≈ $0.04 a run, per new email");
  assert.equal(describeForecast({ ...base0, kind: "dollars", basis: "runs", perRun: 0.04 }, { trigger: "webhook" }, "Brody").line, "≈ $0.04 a run, per event");
  assert.equal(describeForecast({ ...base0, runsCounted: 0, kind: "dollars", basis: "other-automations", perRun: 0.04, perMonth: 1.2, runsPerMonth: 30 }, {}, "Brody").note, "first-run guess from Brody's other automations");
  assert.equal(describeForecast({ ...base0, runsCounted: 0, kind: "dollars", basis: "replies", perRun: 0.04 }, {}, "Brody").note, "first-run guess from Brody's recent replies");
  assert.deepEqual(describeForecast({ ...base0, kind: "tokens", basis: "runs", perRun: 8000 }, {}, "Brody"), { line: "about 8.0k tokens a run", note: "Add a price in Settings → Spending to see dollars.", warnings: [] });
  assert.equal(describeForecast({ ...base0, kind: "free", basis: "none", freeReason: "plan" }, {}, "Coach").line, "$0, covered by your ChatGPT plan");
  assert.equal(describeForecast({ ...base0, kind: "free", basis: "none", freeReason: "local" }, {}, "Local").line, "$0, runs locally");
  assert.deepEqual(describeForecast({ ...base0, runsCounted: 0, kind: "none", basis: "none" }, {}, "Brody"), { line: "No estimate yet", note: "The first run will show what it costs.", warnings: [] });
  assert.equal(describeForecast({ ...base0, runsCounted: 0, kind: "none", basis: "none", goal: true }, {}, "Brody").note, "A goal can take several replies; the first run will show.");
  const dec27 = new Date(2026, 11, 27, 8).getTime();
  assert.deepEqual(describeForecast({ ...base0, kind: "dollars", basis: "runs", perRun: 0.04, warnings: [{ kind: "budget", name: "Brody", cap: 5, reachedAt: dec27 }, { kind: "limit", name: "DeepSeek", cap: 10, reachedAt: null }] }, {}, "Brody").warnings, [
    "With this, Brody's $5.00 monthly budget would run out around Dec 27 (from automations alone).",
    "With this, DeepSeek's $10 monthly limit would be reached this month.",
  ]);
}
// refused or failed runs (a finished thread, no usage) and runs older than the oldest kept record don't count as $0
{
  const s = base(); const a = auto("refused"); s.automations.push(a);
  for (let i = 10; i >= 7; i--) addRun(s, a, NOW - i * DAY);
  for (let i = 6; i >= 1; i--) {
    const id = `r${i}`;
    s.threads[id] = { id, botId: "brody", title: "⏱ refused", at: NOW - i * DAY, status: "active", messages: [botMsg(NOW - i * DAY + 1000)], automationId: "refused" } as Thread;
  }
  const f = forecastAutomation(a, s, NOW);
  near(f.perRun, 0.0125); assert.equal(f.runsCounted, 4);
  // a full log (5000 kept) whose oldest record falls inside an old run: that run was trimmed, not counted
  s.threads.old = { id: "old", botId: "brody", title: "⏱ refused", at: NOW - 30 * DAY, status: "active", messages: [botMsg(NOW - 30 * DAY + 1000)], automationId: "refused" } as Thread;
  s.usage.unshift({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - 29 * DAY, input: 1, output: 1, automationId: "refused" } as UsageRecord);
  while (s.usage.length < 5000) s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - 3_600_000, input: 1, output: 1 });
  assert.equal(forecastAutomation(a, s, NOW).runsCounted, 4);
}
// every 5 minutes: 8640 runs in 30 days, not capped at 5000
{
  const s = base(); const a = auto("fast", { schedule: { kind: "interval", time: "00:00", everyMinutes: 5, start: NOW - DAY } });
  assert.ok(Math.abs(runsPerMonth(a, s, NOW)! - 8640) <= 4, String(runsPerMonth(a, s, NOW)));
}
// speed: 10 hourly automations, 2000 old run threads, 5000 records, budget + limit; every row and the total in one pass
{
  const s = base(); s.prefs.spendLimits = { ds: 5 };
  const autos = Array.from({ length: 10 }, (_, i) => auto(`a${i}`, { schedule: { kind: "interval", time: "00:00", everyMinutes: 60, start: NOW - DAY } }));
  s.automations.push(...autos);
  for (let k = 0; k < 2000; k++) addRun(s, autos[k % 10]!, NOW - 60 * DAY + k * 60_000 * 40, 1000, 100, { tagged: false });
  for (let k = 0; s.usage.length < 5000; k++) s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - DAY + k * 1000, input: 10, output: 1 });
  s.usage.sort((x, y) => x.at - y.at);
  const t0 = performance.now();
  for (const a of autos) forecastAutomation(a, s, NOW);
  forecastAll(s, NOW);
  const ms = performance.now() - t0;
  assert.ok(ms < 300, `one pass took ${Math.round(ms)} ms`);
}
// chat replies: median of recent chat replies on the agent's model, automation runs and side calls left out
{
  const s = base();
  const rec = (at: number, input: number, output: number, extra: Partial<UsageRecord> = {}) =>
    s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at, input, output, ...extra } as UsageRecord);
  assert.equal(forecastReply("brody", s, NOW).kind, "none");
  assert.equal(describeReply(forecastReply("brody", s, NOW)).line, "");
  for (let i = 5; i >= 1; i--) rec(NOW - i * 3_600_000, 100_000, 5_000);
  rec(NOW - 1000, 10_000_000, 500_000, { automationId: "brief" }); // an automation run: not a chat reply
  rec(NOW - 500, 200, 20, { model: "tiny-title-model" }); // an old, unmarked side call on another model
  for (let i = 0; i < 8; i++) rec(NOW - 400 + i, 300, 30, { side: true }); // titles and risk checks on its own model
  const f = forecastReply("brody", s, NOW);
  assert.equal(f.kind, "dollars"); assert.equal(f.replies, 5); near(f.perReply, 0.0125);
  assert.equal(describeReply(f).line, "≈ $0.01 a reply");
  assert.deepEqual(f.warnings, []);
  // budget $5 with $4.98 spent ($1.31 of chat + automation runs, then $3.67 more) → about 2 more replies; over it → used up
  rec(NOW - 100, 0, 0, { automationId: "x" });
  s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - 50, input: 0, output: 7_340_000, automationId: "big" });
  const w = forecastReply("brody", s, NOW);
  assert.equal(w.warnings.length, 1); assert.equal(w.warnings[0]!.kind, "budget");
  assert.match(describeReply(w).warnings[0]!, /Brody's \$5\.00 monthly budget has room for about [12] more repl/);
  s.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "brody", at: NOW - 40, input: 0, output: 200_000, automationId: "big" });
  assert.equal(describeReply(forecastReply("brody", s, NOW)).warnings[0], "Brody has used up its $5.00 monthly budget.");
  // a spend limit on the connection warns too, under its own name
  const s2 = base(); s2.prefs.spendLimits = { ds: 0.02 };
  s2.usage.push({ connectionId: "ds", model: "deepseek-flash", botId: "odd2", at: NOW - 10, input: 100_000, output: 5_000 } as UsageRecord);
  s2.bots.push(bot("odd2", "Penny", "ds::deepseek-flash"));
  assert.equal(describeReply(forecastReply("odd2", s2, NOW)).warnings[0], "This reply may go past DeepSeek's $0.02 monthly limit.");
  // free, unpriced, demo/CLI/missing
  assert.equal(describeReply(forecastReply("coach", s, NOW)).line, "$0, covered by your ChatGPT plan");
  assert.equal(describeReply(forecastReply("lm", s, NOW)).line, "$0, runs locally");
  s.usage.push({ connectionId: "ds", model: "mystery", botId: "odd", at: NOW - 10, input: 1_000, output: 200 } as UsageRecord);
  assert.equal(describeReply(forecastReply("odd", s, NOW)).line, "about 1.2k tokens a reply");
  assert.equal(forecastReply("gone", s, NOW).kind, "none");
  s.bots.push({ ...bot("cli", "Cli", "ds::deepseek-flash"), engine: { kind: "acp", preset: "claude", command: "claude" } } as Bot);
  assert.equal(forecastReply("cli", s, NOW).kind, "none");
}
console.log("costForecast checks passed");
