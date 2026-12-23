// The ChatGPT plan share: headers, limit replies, the count when nothing is readable, and the pick of a model.
import assert from "node:assert/strict";
import { applySignal, clockTime, COUNT_WINDOW, EMPTY_PLAN_SHARE, holdingOffText, isPlanLimitCode, LIMIT_PAUSE, limitResetFrom, lookLine, noteRun, pickBackgroundModel, planLook, planWait, readPlanHeaders, shareSetting, waitSummary, type PlanShareState } from "./planShare";

const now = new Date(2026, 11, 23, 12, 0, 0).getTime();
const headers = (h: Record<string, string>) => (name: string) => h[name] ?? null;

// headers: both windows, reset times in every form
{
  const w = readPlanHeaders(
    headers({
      "x-codex-primary-used-percent": "84.5",
      "x-codex-primary-window-minutes": "300",
      "x-codex-primary-reset-after-seconds": "3600",
      "x-codex-secondary-used-percent": "40",
      "x-codex-secondary-window-minutes": "10080",
      "x-codex-secondary-reset-at": String(Math.round((now + 3 * 86_400_000) / 1000)),
    }),
    now,
  )!;
  assert.deepEqual(w, [
    { window: "5-hour", percent: 84.5, resetsAt: now + 3_600_000 },
    { window: "weekly", percent: 40, resetsAt: now + 3 * 86_400_000 },
  ]);
  assert.equal(readPlanHeaders(headers({}), now), undefined, "no headers: nothing readable");
  assert.equal(readPlanHeaders(headers({ "x-codex-primary-used-percent": "lots" }), now), undefined);
  assert.deepEqual(readPlanHeaders(headers({ "x-codex-primary-used-percent": "120" }), now), [{ window: "5-hour", percent: 100 }]);
}

// a limit reply's reset: from its body, its headers, or none
{
  assert.equal(limitResetFrom({ resets_in_seconds: 600 }, headers({}), now), now + 600_000);
  assert.equal(limitResetFrom({ resets_at: Math.round(now / 1000) + 60 }, headers({}), now), now + 60_000);
  assert.equal(limitResetFrom({}, headers({ "x-codex-primary-reset-after-seconds": "120" }), now), now + 120_000);
  assert.equal(limitResetFrom({}, headers({ "retry-after": "30" }), now), now + 30_000);
  assert.equal(limitResetFrom(undefined, headers({}), now), undefined);
  assert.ok(isPlanLimitCode("usage_limit_reached") && isPlanLimitCode("subscription_sharing_usage_limit_exceeded") && !isPlanLimitCode("rate_limit_exceeded"));
}

// a limit error with a reset time waits until then; without one, an hour
{
  const withReset = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "limit", until: now + 20 * 60_000 }, now);
  assert.equal(planWait(withReset, "gpt", 80, now)?.until, now + 20 * 60_000);
  assert.equal(planWait(withReset, "gpt", 80, now + 20 * 60_000), null, "after the reset it goes");
  const without = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "limit" }, now);
  assert.equal(planWait(without, "gpt", 80, now)?.until, now + LIMIT_PAUSE);
  assert.match(waitSummary(planWait(without, "gpt", 80, now)!, 80, now), /^Waiting: your ChatGPT plan reached its usage limit, background work is kept under 80%\. Tries again after 1:00 pm$/);
  assert.equal(planWait(without, "other", 80, now), null, "per connection");
  assert.equal(planWait(without, "gpt", 0, now), null, "the setting off: never held back");
}

// headers over the share: wait until that window resets; the worse window is the one shown
{
  const s = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "reading", windows: [{ window: "5-hour", percent: 84, resetsAt: now + 3_600_000 + 40 * 60_000 }, { window: "weekly", percent: 50, resetsAt: now + 86_400_000 }] }, now);
  const w = planWait(s, "gpt", 80, now)!;
  assert.equal(w.until, now + 100 * 60_000);
  assert.equal(waitSummary(w, 80, now), "Waiting: your ChatGPT plan is at 84% (5-hour window), background work is kept under 80%. Tries again after 1:40 pm");
  assert.equal(planWait(s, "gpt", 90, now), null, "under a 90% share");
  assert.equal(planWait(s, "gpt", 80, now + 100 * 60_000), null, "the window reset");
  // the weekly window over too: both have to reset
  const both = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "reading", windows: [{ window: "5-hour", percent: 95, resetsAt: now + 3_600_000 }, { window: "weekly", percent: 85, resetsAt: now + 86_400_000 }] }, now);
  assert.equal(planWait(both, "gpt", 80, now)!.until, now + 86_400_000);
  assert.match(lookLine(planLook(both, "gpt", 80, now), now), /^95% used \(5-hour window\), resets 1:00 pm · from ChatGPT's replies$/);
  // headers present: the count isn't used, however many runs there were
  let busy = s;
  for (let i = 0; i < 50; i++) busy = noteRun(busy, "gpt", now - i * 1000);
  assert.equal(planWait(busy, "gpt", 90, now), null);
}

// the count when nothing is readable: share% × 40 runs per rolling 5 hours
{
  let s: PlanShareState = EMPTY_PLAN_SHARE;
  const start = now - 4 * 3_600_000;
  for (let i = 0; i < 31; i++) s = noteRun(s, "gpt", start + i * 60_000);
  assert.equal(planWait(s, "gpt", 80, now), null, "31 of 32");
  s = noteRun(s, "gpt", now);
  const w = planWait(s, "gpt", 80, now)!;
  assert.ok(w, "32 of 32: waits");
  assert.equal(w.until, start + COUNT_WINDOW, "until the oldest leaves the window");
  assert.equal(w.look.source, "count");
  assert.match(waitSummary(w, 80, now), /^Waiting: background work made 32 runs on your ChatGPT plan in the last 5 hours \(about 80%\), background work is kept under 80%\. Tries again after 1:00 pm$/);
  assert.equal(planWait(s, "gpt", 80, start + COUNT_WINDOW), null, "one left the window");
  assert.ok(planWait(s, "gpt", 50, now), "50%: 20 runs");
  assert.equal(planLook(s, "gpt", 80, now).allowed, 32);
  // old runs fall out when a new one is noted
  assert.equal(noteRun(s, "gpt", now + COUNT_WINDOW).runs.gpt!.length, 1);
}

// the setting
{
  assert.equal(shareSetting(undefined), 80);
  assert.equal(shareSetting(0), 0);
  assert.equal(shareSetting(70), 70);
  assert.equal(shareSetting(65), 80, "not a choice: the default");
}

// a backup model on a connection that isn't held back
{
  const s = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "limit" }, now);
  const cands = [
    { ref: "gpt::5", connectionId: "gpt", plan: true },
    { ref: "or::m", connectionId: "or", plan: false },
  ];
  assert.deepEqual(pickBackgroundModel(cands, s, 80, now), { ref: "or::m", connectionId: "or" });
  assert.deepEqual(pickBackgroundModel(cands, EMPTY_PLAN_SHARE, 80, now), { ref: "gpt::5", connectionId: "gpt" });
  const only = pickBackgroundModel([cands[0]!], s, 80, now);
  assert.ok("wait" in only && only.wait.until === now + LIMIT_PAUSE);
}

// a demo backup (or a backup on a removed connection) is never picked; a demo primary is still the agent's own
{
  const s = applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "limit" }, now);
  const demoBackup = [
    { ref: "gpt::5", connectionId: "gpt", plan: true, own: true },
    { ref: "gone::x", connectionId: "demo", plan: false, demo: true },
    { ref: "or::m", connectionId: "or", plan: false },
  ];
  assert.deepEqual(pickBackgroundModel(demoBackup, s, 80, now), { ref: "or::m", connectionId: "or" });
  const onlyDemo = pickBackgroundModel(demoBackup.slice(0, 2), s, 80, now);
  assert.ok("wait" in onlyDemo, "no real backup: it waits rather than answer offline");
  assert.deepEqual(pickBackgroundModel([{ ref: "demo::d", connectionId: "demo", plan: false, demo: true, own: true }], s, 80, now), { ref: "demo::d", connectionId: "demo" });
  // an agent with no model of its own: a demo backup is not treated as its own
  const noOwn = pickBackgroundModel([{ ref: "gone::x", connectionId: "demo", plan: false, demo: true }, { ref: "or::m", connectionId: "or", plan: false }], s, 80, now);
  assert.deepEqual(noOwn, { ref: "or::m", connectionId: "or" });
  assert.deepEqual(pickBackgroundModel([{ ref: "gone::x", connectionId: "demo", plan: false, demo: true }], s, 80, now), { ref: "", connectionId: "" });
}

// the readings line with the share off, and the Slack wording
{
  let s: PlanShareState = EMPTY_PLAN_SHARE;
  for (let i = 0; i < 3; i++) s = noteRun(s, "gpt", now - i);
  assert.equal(lookLine(planLook(s, "gpt", 0, now), now, 0), "3 background runs in the last 5 hours · not limited");
  assert.match(lookLine(planLook(s, "gpt", 80, now), now, 80), /^3 of 32 background runs/);
  const w = planWait(applySignal(EMPTY_PLAN_SHARE, "gpt", { kind: "limit", until: now + 3_600_000 }, now), "gpt", 80, now)!;
  assert.equal(holdingOffText(w, 80, now), "Holding off: your ChatGPT plan reached its usage limit, background work is kept under 80%. Ask again after 1:00 pm.");
}

assert.equal(clockTime(now + 86_400_000 + 15 * 60_000, now).endsWith("12:15 pm"), true);
console.log("planShare checks passed");
