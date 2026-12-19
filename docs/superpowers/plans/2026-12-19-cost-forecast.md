# Cost Forecast for Automations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before an automation runs, show what one run and a month of runs will cost, warn when that would pass the agent's budget or the connection's spend limit, and price models Clowder doesn't know from OpenRouter's public list.

**Architecture:** `lib/listPrices.ts` parses and matches OpenRouter's public price list; `lib/pricing.ts` consults it (module state, like the credits markup), so every existing caller (budgets, limits, reply costs, Spending) counts list prices. Run threads and usage records get an `automationId`. `lib/costForecast.ts` is a pure function from an automation and app state to a forecast; the editor, the Automations panel and Settings → Spending show it.

**Tech Stack:** TypeScript, React, the app store (`src/state/store.ts`), checks run with `bash .superpowers/all.sh <basename>` (esbuild + node).

**Spec:** `docs/superpowers/specs/2026-12-19-cost-forecast-design.md`

## Global Constraints

- Price order, first hit wins: `prefs.prices` → free kinds (ollama, lmstudio, demo, chatgpt) → built-in Anthropic list → OpenRouter list → none.
- List prices count everywhere: forecast, past spend, reply costs, agent budgets, connection spend limits.
- Price list: `GET https://openrouter.ai/api/v1/models`, no key, no user data; at most once a day; a failed fetch keeps the old cache.
- Never match a variant after `:` (`:batch`, `:tee`, `:free`); a negative price counts as none.
- Every figure is an estimate and says what it's based on ("from 12 past runs", "first-run guess").
- Nothing blocks saving an automation; warnings are information only.
- Per run = median of the last 10 finished runs; each usage record costed at today's price of **its own agent's current** model.
- `learnFromJob` usage is not tagged to a run.
- LF line endings; Python writes use `newline=''`. Don't run prettier on whole files.

## Review Focus

1. An automation whose agent was deleted or whose model's connection is gone: the forecast says "no estimate yet", never throws (test in Task 4).
2. A legacy run thread still streaming / with no bot messages (unfinished run): not counted as a finished run (test in Task 4).
3. Two automations with the same name on one agent (the user has two "Important Gmail notifications"): legacy title matching must not double-count (test in Task 4).
4. A price list entry with prices as strings, `"-1"`, or missing `input_cache_read`: parsed per spec, never NaN in a cost (test in Task 1).
5. Interval schedules every 15 minutes: ~2880 runs in 30 days; counting is capped (5000 steps) and fast (test in Task 4).

---

### Task 1: OpenRouter list prices in `pricing.ts`

**Files:**
- Create: `src/lib/listPrices.ts`, `src/lib/listPrices.check.ts`
- Modify: `src/lib/pricing.ts`, `src/types.ts:590-594` (`Price`)

**Interfaces:**
- Produces:
  - `Price` gains `cacheRead?: number` ($ per million cached input tokens).
  - `type ListPrices = Record<string, Price>` (OpenRouter id → price).
  - `parseListPrices(json: unknown): ListPrices` — from `{data:[{id, pricing:{prompt, completion, input_cache_read?}}]}`; per-token strings × 1e6; skips ids containing `:`, negative or non-numeric prompt/completion.
  - `matchListPrice(model: string, kind: string, list: ListPrices): Price | null` — tries `model` if it contains `/`; else `${vendor}/${model}` then `~${vendor}/${model}-latest`; vendors: `deepseek→deepseek, gemini→google, openai→openai, anthropic→anthropic, xai→x-ai`; other kinds only the `/` rule.
  - In `pricing.ts`: `setListPrices(list: ListPrices): void`; `priceSource(model, connection, overrides): "yours" | "free" | "built-in" | "list" | null`; `priceFor` returns the list match last. `costOf` bills `cacheRead` tokens at `price.cacheRead` when set, else `price.input × 0.1` (today's rule).
  - Cache helpers: `LIST_PRICES_KEY = "clowder.listPrices"`; `readListPriceCache(): { at: number; list: ListPrices } | null`; `writeListPriceCache(at: number, list: ListPrices): void` (localStorage, errors swallowed); `listPricesStale(at: number | undefined, now: number): boolean` (missing or older than 24 h).

- [ ] **Step 1: Write the failing test** `src/lib/listPrices.check.ts`

```ts
// Run: bash .superpowers/all.sh listPrices
const json = { data: [
  { id: "~deepseek/deepseek-flash-latest", pricing: { prompt: "0.000000034", completion: "0.00000075", input_cache_read: "0.000000018" } },
  { id: "deepseek/deepseek-v4-pro", pricing: { prompt: "0.000000881228", completion: "0.0000015082" } },
  { id: "openai/gpt-oss-20b", pricing: { prompt: "0.00000003", completion: "0.00000015" } },
  { id: "google/gemini-3.5-flash-lite", pricing: { prompt: "0.0000003", completion: "0.0000025" } },
  { id: "deepseek/deepseek-v4-pro:batch", pricing: { prompt: "0.00000001", completion: "0.00000001" } },
  { id: "~unbiased/pareto-latest", pricing: { prompt: "-1", completion: "-1" } },
  { id: "junk", pricing: { prompt: "abc", completion: "1" } },
] };
const list = parseListPrices(json);
// round(p) rounds each field of a Price to 6 places; round1(n) rounds one number to 6 places (test helpers)
// compare rounded to 6 places
assert.deepEqual(round(list["~deepseek/deepseek-flash-latest"]), { input: 0.034, output: 0.75, cacheRead: 0.018 });
assert.ok(!("deepseek/deepseek-v4-pro:batch" in list) && !("~unbiased/pareto-latest" in list) && !("junk" in list));
assert.equal(round1(matchListPrice("deepseek-flash", "deepseek", list)?.output), 0.75);      // alias
assert.equal(round1(matchListPrice("deepseek-v4-pro", "deepseek", list)?.input), 0.881228);  // vendor prefix
assert.equal(round1(matchListPrice("openai/gpt-oss-20b", "groq", list)?.input), 0.03);       // id has "/"
assert.equal(round1(matchListPrice("gemini-3.5-flash-lite", "gemini", list)?.output), 2.5);
assert.equal(matchListPrice("mystery", "deepseek", list), null);
assert.deepEqual(parseListPrices(null), {}); assert.deepEqual(parseListPrices({ data: "x" }), {});
// pricing.ts order and sources
setListPrices(list);
const ds = { kind: "deepseek" } as const;
assert.equal(priceSource("deepseek-flash", ds, {}), "list");
assert.equal(priceSource("deepseek-flash", ds, { "deepseek-flash": { input: 1, output: 2 } }), "yours");
assert.equal(priceSource("anything", { kind: "chatgpt" }, {}), "free");
assert.equal(priceSource("claude-haiku-5-5", { kind: "anthropic" }, {}), "built-in");
assert.equal(priceSource("mystery", ds, {}), null);
// cache reads billed at the list's cache price, else 10% of input; no NaN
assert.equal(costFor({ model: "deepseek-flash", input: 1_000_000, output: 0, cacheRead: 1_000_000 }, ds, {})!.toFixed(3), "0.052");
assert.equal(costFor({ model: "deepseek-v4-pro", input: 0, output: 0, cacheRead: 1_000_000 }, ds, {})!.toFixed(4), "0.0881");
assert.ok(listPricesStale(undefined, 0) && listPricesStale(0, 86_400_001) && !listPricesStale(0, 1000));
console.log("listPrices checks passed");
```

- [ ] **Step 2: Run it** — `bash .superpowers/all.sh listPrices` → FAIL (module not found).
- [ ] **Step 3: Implement** `src/lib/listPrices.ts` and the `pricing.ts` changes per Interfaces. Keep `priceFor`'s signature; it calls `matchListPrice(model, connection.kind, current list)` last (no connection → the `/` rule only).
- [ ] **Step 4: Run** `bash .superpowers/all.sh listPrices cachedUsage` → both pass.
- [ ] **Step 5: Commit** — `git commit -m "Pricing: OpenRouter list prices for models Clowder doesn't know"`

### Task 2: Fetch the list, show where prices come from

**Files:**
- Create: `src/state/listPrices.ts`, `src/state/listPriceFetch.check.ts` (basenames must be unique)
- Modify: `src/state/store.ts` (`AppState.listPricesEpoch: number`, initial 0, excluded in `persisted()` like `taskEventEpoch`), the app's startup (where other startup refreshes are kicked off; call once), `src/components/SettingsPanel.tsx:538-556` (Prices group)

**Interfaces:**
- Consumes: Task 1 `parseListPrices`, `setListPrices`, cache helpers, `priceSource`.
- Produces: `refreshListPrices(opts?: { now?: number; fetcher?: typeof fetch }): Promise<boolean>` — loads the cache into `setListPrices` on first call; if stale, fetches `https://openrouter.ai/api/v1/models` with `proxyFetch` (or `opts.fetcher`); on a 200 with ≥1 parsed price writes the cache, calls `setListPrices`, bumps `listPricesEpoch`, returns true; on any failure keeps the old list and returns false. Single-flight (a call while one runs returns the same promise).

- [ ] **Step 1: Failing test** `src/state/listPriceFetch.check.ts` (shim `window`/`localStorage` like `cachedUsage.check.ts`):
  - fresh cache (at = now − 1 h) → fetcher not called, returns false, cached prices used by `priceFor`;
  - stale cache → fetcher called once with the URL above, returns true, cache rewritten, `listPricesEpoch` increased;
  - fetcher rejects / 500 / `{data:[]}` → returns false, old cache still used by `priceFor`;
  - two concurrent calls → one fetch.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**; call `refreshListPrices()` once at app start (fire and forget). Components that show money read `useApp((s) => s.listPricesEpoch)` so they re-render (SettingsPanel spending, ModelPicker, SpendDashboard, Task 5's views).
- [ ] **Step 4: Settings → Spending, Prices group:** a model whose `priceSource` is `"list"` gets a small `list price` tag (same style as `no price`, tertiary colour), title "From OpenRouter's public price list. Type your own to override." Footnote becomes: "Claude prices are built in. Local servers and your ChatGPT plan are free. Other models use OpenRouter's public list prices until you enter your own."
- [ ] **Step 5: Run** `bash .superpowers/all.sh listPrices listPriceFetch` and `npx tsc -p tsconfig.json --noEmit` → pass.
- [ ] **Step 6: Commit** — `git commit -m "Pricing: fetch the public price list once a day; Spending shows list prices"`


### Task 3: Tag runs and their usage with the automation

**Files:**
- Modify: `src/types.ts` (`Thread.automationId?: string`, `UsageRecord.automationId?: string`), `src/state/actions.ts` (`newThread` opts gain `automationId`; `runRoutine` passes `routine.id`; the usage record at `actions.ts:~742`)
- Create: `src/lib/runOwner.ts`, `src/lib/runOwner.check.ts`

**Interfaces:**
- Produces: `automationOf(threads: Record<string, Thread>, threadId: string): string | undefined` — the thread's `automationId`, else walk `origin.threadId` (then `parentId`) up to 5 steps. The usage record written at run end sets `automationId: automationOf(s.threads, ctx.threadId)` when defined.

- [ ] **Step 1: Failing test** `runOwner.check.ts`: run thread `t1 {automationId:"a1"}`; hand-off thread `t2 {origin:{threadId:"t1"}}`; sub-thread `t3 {parentId:"t2"}` → all `"a1"`; plain thread → undefined; a cycle `x.origin→y, y.origin→x` → undefined without hanging.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `automationOf`; wire `newThread(..., { automationId })` in `runRoutine` and the usage record field.
- [ ] **Step 4: Run** `bash .superpowers/all.sh runOwner` + tsc → pass.
- [ ] **Step 5: Commit** — `git commit -m "Automations: tag run threads and their usage"`

### Task 4: The forecast

**Files:**
- Create: `src/lib/costForecast.ts`, `src/lib/costForecast.check.ts`

**Interfaces:**
- Consumes: `priceFor`, `costFor`, `markupFor`, `spendSince`, `startOfMonth` (pricing); `nextAutomationRun`, `isScheduled` (taskTriggers); the helper `actions.ts` uses to get a bot's connection and model id (`resolveModel` / `splitModelRef`).
- Produces:

```ts
export interface RunUsage { at: number; records: UsageRecord[] }   // one finished run
export interface Forecast {
  kind: "dollars" | "tokens" | "free" | "none";
  basis: "runs" | "other-automations" | "replies" | "none";
  runsCounted: number;            // finished runs used
  perRun?: number;                // $ (dollars) or tokens (tokens), median
  highest?: number;               // highest single run, same unit, when > 2× median
  perMonth?: number;              // perRun × runsPerMonth
  runsPerMonth?: number;          // scheduled: next 30 days; triggered: last 30 days' runs if history
  freeReason?: "plan" | "local";
  goal?: boolean;                 // goal automation with no runs yet
  warnings: { kind: "budget" | "limit"; name: string; cap: number; reachedAt: number | null }[];
}
type ForecastState = Pick<AppState, "automations" | "threads" | "usage" | "bots" | "connections" | "prefs">;
export function pastRuns(a: Automation, s: ForecastState): RunUsage[];   // newest first, finished only, ≤ 10
export function runsPerMonth(a: Automation, s: ForecastState, now: number): number | undefined;
export function forecastAutomation(a: Automation, s: ForecastState, now: number): Forecast;
export function forecastAll(s: ForecastState, now: number): { perMonth: number; unpricedTokens: number };   // switched-on only
export function describeForecast(f: Forecast, a: Pick<Automation, "trigger" | "externalWatch">, botName: string): { line: string; note?: string; warnings: string[] };
```

Rules (from the spec):
- `pastRuns`: tagged usage (`automationId === a.id`) grouped by thread. If fewer than 5 tagged runs, add legacy runs: threads with `botId === a.botId`, title `` `⏱ ${a.name}` ``, no `automationId`, finished (no `streaming` message, at least one bot message); usage = records of `a.botId` with `at` in `[thread.at, last message at]`. With two same-named automations on one agent, a legacy thread belongs to the automation whose `lastThreadId` it is, else to the one with the lowest id (counted once).
- Per-run cost: each record costed with `priceFor(currentModelOf(record.botId), connectionOf(record.botId))` × `markupFor`; median across runs; `highest` only when > 2× median.
- No runs: other automations of the same agent (their runs' median tokens, costed at this agent's current model) → `basis "other-automations"`; else the agent's last 20 usage records' median tokens → `basis "replies"`; else `kind "none"`. `type === "goal"` with no runs sets `goal: true`.
- Free: agent's connection kind `chatgpt` → `freeReason "plan"`; `ollama`/`lmstudio` → `"local"`. Priced nowhere → `kind "tokens"`. Missing agent or connection → `kind "none"`.
- `runsPerMonth`: scheduled → count `nextAutomationRun` steps from `now` to `now + 30 d` (cap 5000 steps; `once` ≤ 1; counted even while switched off, for the editor). Triggered → finished runs in the last 30 days if any, else `undefined`.
- Warnings (switched-on automations plus `a` itself): for the agent's budget, its spend this month (`spendSince` by `botId`) + the remaining runs this month (now → next month start) of each such automation of that agent × that automation's per-run cost from **the agent's own records only**; passing `bot.budget` → `{kind:"budget", name: bot.name}` with `reachedAt` = the run time where the sum first passes (scheduled runs walked in time order; triggered ones spread evenly over the rest of the month; `null` if it can't be placed). Same for `prefs.spendLimits[connectionId]` over every switched-on automation whose agent uses that connection, all records → `{kind:"limit", name: connection.name}`.
- `describeForecast` copy (exact):
  - dollars: `≈ $0.04 a run · ≈ $1.20 a month`; triggered with no rate: `≈ $0.04 a run, per new email` (external gmail) or `, per event` (others); with `highest`: `≈ $0.04 a run (once $0.30) · …`.
  - note: `from 12 past runs` | `first-run guess from Brody's other automations` | `first-run guess from Brody's recent replies`.
  - tokens: `about 8k tokens a run` + note `Add a price in Settings → Spending to see dollars.`
  - free: `$0, covered by your ChatGPT plan` / `$0, runs locally`.
  - none: `No estimate yet` + note `The first run will show what it costs.`; goal with no runs: note `A goal can take several replies; the first run will show.`
  - warnings: `With this, Brody's $5 monthly budget would run out around Dec 27 (from automations alone).` / `With this, DeepSeek's $10 monthly limit would be reached around Dec 27.`; `reachedAt` null → `this month` instead of `around <date>`.
  - Money via `formatUsd`, tokens via `formatTokens`, dates `toLocaleDateString("en-US", { month: "short", day: "numeric" })`.

- [ ] **Step 1: Failing test** `costForecast.check.ts` with a fixture state built in the test (a DeepSeek connection priced via `setListPrices`; agents Brody (deepseek-flash, budget $5) and Coach (ChatGPT plan)):
  - daily automation with 12 tagged runs of 100k input / 5k output → `kind "dollars"`, `basis "runs"`, `runsCounted 10`, `runsPerMonth` 30 (±1), `perMonth ≈ perRun × runsPerMonth`;
  - one runaway run of 10× → median unchanged, `highest` set;
  - new automation for Brody with another automation's runs → `basis "other-automations"`; only plain chat usage → `basis "replies"`; nothing → `kind "none"`; goal with nothing → `goal true`;
  - Coach → `kind "free"`, `freeReason "plan"`; an unpriced model → `kind "tokens"`;
  - legacy: 3 threads titled `⏱ Morning brief` with usage inside their windows → counted; one with a streaming message → not counted; two same-name automations → each legacy thread counted once across both (Review Focus 2, 3);
  - deleted agent / missing connection → `kind "none"` (Review Focus 1);
  - every-15-minutes interval → `runsPerMonth` 2880 (±4) in under 50 ms (Review Focus 5);
  - budget: Brody spent $4.90 this month, a daily automation at $0.05 a run, now = Dec 19 → a `budget` warning with `reachedAt` Dec 20–22; a $5 limit on the DeepSeek connection → a `limit` warning;
  - `describeForecast` strings for dollars, tokens, free, none, a triggered gmail automation, and a budget warning equal the copy above.
- [ ] **Step 2: Run** `bash .superpowers/all.sh costForecast` → FAIL.
- [ ] **Step 3: Implement** `src/lib/costForecast.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Automations: forecast what a run and a month of runs cost"`

### Task 5: Show it

**Files:**
- Modify: `src/components/AutomationEditor.tsx` (a section after "Repeats", before "Advanced", always shown), `src/components/AutomationsPanel.tsx` (row `status` line), `src/components/SettingsPanel.tsx` (Spending, top group)
- Create: `src/components/costEstimate.check.tsx` (render with `react-dom/server`, like `voiceSection.check.tsx`)

**Interfaces:**
- Consumes: Task 4 `forecastAutomation`, `forecastAll`, `describeForecast`; Task 2 `listPricesEpoch`.
- Produces: `CostEstimate({ forecast, automation, botName }): JSX.Element` exported from `AutomationEditor.tsx` — a `Section title="Estimated cost"`: the line, the note in tertiary text, each warning in amber with `AlertTriangle`, warnings in a `role="status"` element.

- [ ] **Step 1: Failing test** `costEstimate.check.tsx`: render `CostEstimate` with a dollars forecast + budget warning → HTML contains `Estimated cost`, `≈ $0.04 a run`, `from 12 past runs`, the warning text and `role="status"`; a `none` forecast → `No estimate yet`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**:
  - Editor: `forecastAutomation({ ...d, schedule, enabled: true } as Automation, state, Date.now())` in a `useMemo` over the draft, `schedule`, the agent, `listPricesEpoch` and `usage.length`.
  - Panel row: append `≈ $1.20/mo` (triggered with no rate: `≈ $0.04/run`; free: `$0`; nothing for tokens/none) to `status`; a warning adds `may pass budget` (or `may pass limit`) in amber.
  - Spending: in the top group add `Stat label="Automations, next 30 days"` with value `≈ $6.40` (`forecastAll`) and sub `+ 120k tokens without a price` when any.
- [ ] **Step 4: Run** `bash .superpowers/all.sh costEstimate` plus any existing check that renders the editor or panel, and tsc → pass.
- [ ] **Step 5: Commit** — `git commit -m "Automations: estimated cost in the editor, the list and Spending"`

### Task 6: Docs, full suite, build, live price match

**Files:** `docs/features.md` (Automations row: forecast + new files; Spending: list prices), `docs/todo.md` (Skydive (Anything) item 3 → built on `feat/cost-forecast` 2026-12-19, link the spec).

- [ ] **Step 1:** Update the docs.
- [ ] **Step 2:** Full suite (the repo's usual command, `keyWatch`/`pushKeys` excluded) → all pass; `npx tsc -p tsconfig.json --noEmit` → clean; `npm run build` → 0.
- [ ] **Step 3:** One live fetch of the public list (no key, no user data) through `parseListPrices`/`matchListPrice` for the user's models `deepseek-flash`, `deepseek-v4-pro` (kind deepseek), `openai/gpt-oss-20b` (groq), `gemini-3.5-flash-lite` (gemini) → all four match; record the prices for the PR.
- [ ] **Step 4: Commit** — `git commit -m "Docs: cost forecast"`. The next release notes must say budgets and spend limits now count list prices.
