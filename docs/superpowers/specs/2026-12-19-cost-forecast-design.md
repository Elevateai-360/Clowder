# Cost forecast for automations

Status: approved 2026-12-19. To-do: "Ideas from Skydive (Anything)" item 3.

## Why

Skydive's top complaints were hidden pricing and an expensive first day. Clowder
users bring their own keys, so a scheduled agent that quietly spends money while
nobody watches is the moment a surprise bill happens. The user wants a cost
estimate **before automations and scheduled work run**; the rest of the design was
left to me ("your picks for the rest").

Success: before saving or switching on an automation, the user sees roughly what one
run and a month of runs will cost, and is warned if that would go past the agent's
monthly budget.

## Goals

- An estimate per automation: cost per run, and cost per month.
- Shown in the automation editor (before Save / switching it on) and on each
  automation's row in the Automations panel.
- A warning when the estimate would take the agent past its monthly budget.
- A total for all switched-on automations in Settings → Spending.
- Prices for models Clowder doesn't know yet, so the estimate is a dollar figure
  for most users (today only Anthropic models and Clowder credits have prices; the
  user's own 425 recorded requests are all unpriced).

## Non-goals

- No estimate before ordinary chat messages (user's choice of where it shows).
- No extra AI call to predict cost (approach B, dropped).
- No hard spending cap per run (approach C, a possible later item next to the
  existing time cap `maxMinutes`).
- No change to the budget rules themselves (refuse at 100%, toast at 80%); they
  now see list prices too (see 1).
- No Crew credits balance forecast (credits cost is included in the estimate via
  the existing markup; a "credits will run out" warning is later).

## Anti-goals

- A confident number that's badly wrong. Every figure is labelled as an estimate
  and says what it's based on ("from 12 past runs", "first-run guess").
- Sending anything about the user to a third party to get prices.

## Approaches

- **A. From past runs (chosen, my pick).** Per-run cost from the automation's own
  past runs; a new automation uses its agent's recent work. Runs per month from
  the schedule. Prices fall back to OpenRouter's public price list. Free to run,
  improves with use.
- **B. Ask a model to predict.** Dropped: every forecast is itself a paid call, and
  a model's guess at how long an agent works is unreliable.
- **C. A spending cap per run.** Dropped as the answer to this request: it limits
  cost, it doesn't tell the user what it will be. Can come later.

## Design

### 1. Prices for unknown models (`src/lib/pricing.ts` + a small cache)

Order, first hit wins: the user's own prices (`prefs.prices`) → free kinds (local,
demo, ChatGPT plan) → built-in Anthropic list → **OpenRouter public list** → none
(today's order, with the list added at the end).

- The list is `GET https://openrouter.ai/api/v1/models` (public, no key, no user
  data sent). Fetched at most once a day, only when an estimate needs a price it
  doesn't have; cached with its fetch time in local storage. A failed fetch keeps
  the old cache and retries next day.
- Matching a connection's model id to the list, in order:
  1. the id itself if it has a `/` (OpenRouter, credits, Groq's `openai/gpt-oss-20b`);
  2. `<vendor>/<id>`, vendor from the connection kind (deepseek → `deepseek`,
     gemini → `google`, openai → `openai`, anthropic → `anthropic`, xai → `x-ai`);
  3. `~<vendor>/<id>-latest` (OpenRouter's aliases: DeepSeek's `deepseek-flash`
     → `~deepseek/deepseek-flash-latest`).
  Variants after `:` (`:batch`, `:tee`, `:free`) are never matched. Negative
  prices (OpenRouter uses -1 for "varies") count as none.
- Prices found this way are marked as **OpenRouter list prices**; the estimate
  says "≈" and the Spending page shows where the price came from, so the user can
  overwrite it. **They count everywhere** (user's decision, 2026-12-19): the
  forecast, past spend, reply costs, agent budgets and connection spend limits.
  An agent with a small budget may find itself over it for the month right after
  the update; the release notes say so.
- Cache reads are billed as OpenRouter's `input_cache_read` when present, else
  the existing 10% rule.

### 2. Which usage belongs to which run

- New: `UsageRecord.automationId?: string`, set when the reply was written for an
  automation run (the run's thread carries the id; delegated teammates' replies in
  that run inherit it). New: `Thread.automationId?: string` on run threads.
- Older runs: a thread of the automation's agent titled `⏱ <name>` counts as a run;
  its usage is the agent's usage records between the thread's start and its last
  message. Marked as matched by title; used only until 5 tagged runs exist.

### 3. The estimate (`src/lib/costForecast.ts`, pure)

`forecastAutomation(automation, state, now) → Forecast`:

- **Per run.** The median cost of its last 10 finished runs (median, so one runaway
  run doesn't dominate; the highest is shown too: "usually $0.04, once $0.30").
  Each usage record in a run is costed at **today's** price of **its own agent's
  current** model, so a model change takes effect at once and a teammate on a
  dearer model is counted at its price *(my call, from the builder check)*.
  Teammates' share is part of the run's cost; the after-run learning call
  (`learnFromJob`) isn't tagged to the run *(my call)*.
- **No runs yet** (first-run guess): the median tokens of this agent's runs of its
  other automations; failing that, the median tokens of its last 20 replies; failing
  that, "no estimate yet". A goal automation (keeps going until done) says "can take
  several replies; the first run will show".
- **Runs per month.** Scheduled: count `nextAutomationRun` steps over the next 30
  days (`once` = 1). Triggered (webhook, task status, Gmail/calendar/GitHub/file):
  runs in the last 30 days if it has history ("about 40 runs a month so far"),
  else per run only ("per new email").
- **Unpriced model:** tokens only ("about 8k tokens a run; add a price in
  Spending to see dollars").
- **ChatGPT plan / local models:** "$0, covered by your plan" / "$0, runs locally".
- **Connection spend limit** *(my call, from the builder check)*: if the agent's
  connection has a monthly limit (`prefs.spendLimits`), the same projection is made
  for every switched-on automation on that connection, since several agents can
  share one key and that limit is what actually blocks requests.
- **Budget.** If the agent has a monthly budget (only its own share of each run
  counts here, matching how the budget check sums by agent): spent so far this month + this
  automation's remaining runs this month + its other switched-on automations'
  remaining runs this month. Over the budget → warning with the date it would be
  reached ("Brody's $5 budget would run out around Dec 27"). The agent's chat
  use isn't forecast; the warning says "from automations alone".

### 4. Where it shows

```
Automation editor, under the schedule:
  Estimated cost  ≈ $0.04 a run · ≈ $1.20 a month   (from 12 past runs)
  ⚠ With this, Brody's $5 monthly budget would run out around Dec 27.

Automations panel row:      Morning inbox brief   Weekdays 8:00   ≈ $1.20/mo

Settings → Spending:        Switched-on automations, next 30 days: ≈ $6.40
```

- The editor updates as the agent, model or schedule change.
- Nothing blocks saving; the warning is information only.

## Constraints

- Local-first: the forecast is computed in the page from data already stored; the
  only network call is the public price list.
- Existing price overrides always win. The budget refusal and 80% toast rules are
  unchanged, but now count list prices.
- Usage history is capped at the last 5000 records; older runs simply don't count.

## Left to the builder

- Exact wording and layout within the existing editor and panel styles.
- How the price cache is stored (local storage key, shape).
- The test fixtures.
