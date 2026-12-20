// Run: bash .superpowers/all.sh riskCheck
import assert from "node:assert/strict";
import { relaxedCategory, relaxedOutcome, riskAuditLine, riskCheck, riskOutcome } from "./riskJudge";

const judge = { connection: { id: "g", name: "Groq", kind: "groq" } as never, modelId: "openai/gpt-oss-20b", request: "search for flights" };
const view = { title: "Flights - Chrome", lines: ['[2] Edit "Search"', "[4] Button"], typed: [{ text: "flights to Rome", into: '[2] Edit "Search"' }] as { text: string; into?: string }[] };
let seenControl: number | undefined | "unset" = "unset";
let on = true;
const deps = (answer: string | Error | "hang") => ({
  enabled: () => on,
  view: (_c: unknown, control?: number) => ((seenControl = control), view),
  ask: (_m: unknown, _s: string, _p: string, signal: AbortSignal) =>
    answer === "hang"
      ? new Promise<never>((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))))
      : answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve({ text: answer, input: 900, output: 12 }),
});

async function main() {
  const enter = { voice: "chief" as const, key: "computer.act", what: 'computer_key enter in "Flights - Chrome"', judge };
  const low = await riskCheck(enter, deps('{"risk":0.08,"why":"search box"}'));
  assert.equal(low?.go, true);
  assert.equal(low?.input, 900);
  assert.equal(riskAuditLine(low!), 'Risk check: Enter in "Flights - Chrome" · 0.08 · search box · went ahead');
  const mid = await riskCheck(enter, deps('{"risk":0.3,"why":"maybe"}'));
  assert.equal(mid?.go, false, "0.3 asks");
  assert.equal(riskAuditLine(mid!), 'Risk check: Enter in "Flights - Chrome" · 0.30 · maybe · asked');
  assert.equal((await riskCheck(enter, deps("I think it's fine")))?.reason, "failed", "unreadable asks");
  const t0 = Date.now();
  const slow = await riskCheck(enter, deps("hang"));
  assert.equal(slow?.reason, "timeout");
  assert.equal(slow?.go, false);
  assert.ok(Date.now() - t0 < 2900, "gives up at 2.5 s");
  assert.match(riskAuditLine(slow!), / · timed out · asked$/);
  // a call that ignores the signal still times out
  const deaf = { ...deps('{"risk":0}'), ask: () => new Promise<never>(() => undefined) };
  assert.equal((await riskCheck(enter, deaf))?.reason, "timeout");
  const gone = await riskCheck(enter, deps(new Error("401")));
  assert.equal(gone?.reason, "failed", "a gone key asks");
  assert.match(riskAuditLine(gone!), / · failed · asked$/);
  assert.equal(await riskCheck({ ...enter, voice: undefined }, deps('{"risk":0}')), null, "not a voice run");
  // "Allow for this task in this window": a typed run's granted step is still fast-checked
  assert.equal((await riskCheck({ ...enter, voice: undefined, granted: true }, deps('{"risk":0,"why":"x"}')))?.go, true, "a granted typed step is judged");
  assert.equal((await riskCheck({ ...enter, voice: "teammate" }, deps('{"risk":0,"why":"x"}')))?.go, true, "a teammate's run is judged too");
  assert.equal(await riskCheck({ ...enter, judge: undefined }, deps('{"risk":0}')), null, "no fast model");
  assert.equal(await riskCheck({ ...enter, what: 'computer_click control [4] "Send"' }, deps('{"risk":0}')), null, "the floor: never asked");
  const click = await riskCheck({ ...enter, what: "computer_click control [4]", control: 4 }, deps('{"risk":0.9,"why":"submits"}'));
  assert.equal(riskAuditLine(click!), "Risk check: Click [4] Button · 0.90 · submits · asked");
  const typed = await riskCheck({ ...enter, what: 'computer_type "hi all" into [2] in "Chat"', preview: "hi\nall", control: 2 }, deps('{"risk":0.8,"why":"sends"}'));
  assert.equal(typed?.action, 'Type "hi⏎all" (1 line break; each presses Enter) into [2] Edit "Search"');
  assert.equal(seenControl, 2, "the control comes from the tool input");

  /* ---- final review fixes ---- */
  // a Stop while the judge was asked: the step stops, it never falls through to a card
  const goV = (await riskCheck(enter, deps('{"risk":0.01,"why":"x"}')))!;
  const askV = (await riskCheck(enter, deps('{"risk":0.9,"why":"x"}')))!;
  assert.equal(riskOutcome(goV, true), "stop");
  assert.equal(riskOutcome(askV, true), "stop");
  assert.equal(riskOutcome(null, true), "stop");
  assert.equal(riskOutcome(goV, false), "go");
  assert.equal(riskOutcome(askV, false), "ask");
  assert.equal(riskOutcome(null, false), "ask");
  // a line break past the first 200 characters is still shown to the judge
  const long = "x".repeat(250) + "\n";
  const longV = await riskCheck({ ...enter, what: 'computer_type "xxx" in "Teams"', preview: long }, deps('{"risk":0.9,"why":"x"}'));
  assert.ok(longV?.action.includes("⏎") && longV.action.includes("1 line break"), longV?.action);
  // the agent's own text can't pick the control: "into [2]" inside the typed text isn't the tool's control
  seenControl = "unset";
  const sly = await riskCheck({ ...enter, what: 'computer_type "put it into [2] boxes thanks" in "Chat"', preview: "put it into [2] boxes\nthanks" }, deps('{"risk":0.9,"why":"x"}'));
  assert.equal(seenControl, undefined, "no control given");
  assert.ok(!sly?.action.includes('Edit "Search"'), sly?.action);
  // a terminal: Enter there runs a command, always asked
  const shellView = { ...view, title: "Windows PowerShell" };
  assert.equal(await riskCheck({ ...enter, what: 'computer_key enter in "Windows PowerShell"' }, { ...deps('{"risk":0}'), view: () => shellView }), null, "a shell window always asks");
  // Enter straight after a read, nothing typed: where the caret is isn't known, so it asks
  assert.equal(await riskCheck(enter, { ...deps('{"risk":0}'), view: () => ({ ...view, typed: [] }) }), null, "Enter with nothing typed since the read");

  on = false;
  assert.equal(await riskCheck(enter, deps('{"risk":0}')), null, "switch read on every step");
  on = true;
  assert.equal(await riskCheck(enter, { ...deps('{"risk":0}'), view: () => null }), null, "no fresh view: asks as today");
  let asked = 0;
  const base = deps('{"risk":0.05,"why":"x"}');
  const counting = { ...base, ask: (...a: Parameters<typeof base.ask>) => (asked++, base.ask(...a)) };
  await riskCheck(enter, counting);
  await riskCheck(enter, counting);
  assert.equal(asked, 2, "no verdict reused");

  // Relaxed (spec 2026-12-19-voice-approval-modes): only paying or deleting asks, so the judge is asked that alone
  let system = "";
  const seeing = (answer: string) => ({ ...deps(answer), ask: (m: unknown, s: string, p: string, sig: AbortSignal) => ((system = s), deps(answer).ask(m, s, p, sig)) });
  const relaxed = { ...enter, mode: "relaxed" as const };
  await riskCheck(relaxed, seeing('{"risk":0.1}'));
  assert.match(system, /pay for something or delete/);
  assert.match(system, /Sending a message[^.]*is not/);
  await riskCheck(enter, seeing('{"risk":0.1}'));
  assert.match(system, /send, submit, post, delete, pay/, "Strict keeps its question");
  // a terminal is judged in Relaxed (a typed delete command must not slip through), still not in Strict
  const shellRelaxed = await riskCheck({ ...relaxed, what: 'computer_key enter in "Windows PowerShell"' }, { ...deps('{"risk":0.9,"why":"deletes files"}'), view: () => shellView });
  assert.equal(shellRelaxed?.go, false);
  assert.equal(shellRelaxed?.reason, "scored");
  // what permit() does with a Relaxed verdict: only a scored "risky" asks; a judge that can't tell lets it run
  const scored = (risk: number) => ({ go: risk < 0.3, score: risk, why: "", reason: "scored" as const, action: "x", input: 0, output: 0 });
  assert.equal(relaxedOutcome(scored(0.9), false), "ask");
  assert.equal(relaxedOutcome(scored(0.1), false), "go");
  assert.equal(relaxedOutcome({ ...scored(1), go: false, score: null, reason: "timeout" }, false), "go");
  assert.equal(relaxedOutcome({ ...scored(1), go: false, score: null, reason: "failed" }, false), "go");
  assert.equal(relaxedOutcome(null, false), "go");
  assert.equal(relaxedOutcome(scored(0.9), true), "stop");
  // the audit line says what happened: a Relaxed step that timed out went ahead
  assert.match(riskAuditLine({ ...scored(1), go: false, score: null, reason: "timeout" }, true), / · timed out · went ahead$/);
  assert.match(riskAuditLine(scored(0.9), false), / · asked$/);
  // a delete typed into a terminal asks by its words alone, without waiting for the model
  const delView = { ...shellView, typed: [{ text: "del /s *.docx" }] };
  const t1 = Date.now();
  const byWords = await riskCheck({ ...relaxed, what: 'computer_key enter in "Windows PowerShell"' }, { ...deps("hang"), view: () => delView });
  assert.equal(byWords?.go, false);
  assert.equal(byWords?.reason, "scored");
  assert.ok(Date.now() - t1 < 500, "no model wait");
  assert.equal(relaxedCategory(byWords!), "delete");
  // the card names what the judge saw: paying or deleting
  assert.equal(relaxedCategory({ ...scored(0.9), why: "buys the tickets" }), "pay");
  assert.equal(relaxedCategory({ ...scored(0.9), why: "places the order" }), "pay");
  assert.equal(relaxedCategory({ ...scored(0.9), why: "empties the trash" }), "delete");
  // Stop during the check ends it at once
  const stopper = new AbortController();
  const t2 = Date.now();
  const pending = riskCheck({ ...relaxed, signal: stopper.signal }, { ...deps('{"risk":0}'), ask: () => new Promise<never>(() => undefined) });
  setTimeout(() => stopper.abort(), 50);
  await pending;
  assert.ok(Date.now() - t2 < 500, "stopped, not timed out");
  stopper.abort();
  assert.equal(await riskCheck({ ...relaxed, signal: stopper.signal }, deps('{"risk":0}')), null, "already stopped: not asked");

  // PC vision mode: a click at a point with no real name reaches the judge in Relaxed, as text only
  let prompt = "";
  let screenView: unknown = "unset";
  const pointDeps = {
    ...deps('{"risk":0.9,"why":"buys it"}'),
    view: (_c: unknown, _control?: number, screen?: boolean) => ((screenView = screen), { title: "Checkout - Chrome", lines: [], typed: [] }),
    ask: (m: unknown, s: string, p: string, sig: AbortSignal) => ((prompt = p), deps('{"risk":0.9,"why":"buys it"}').ask(m, s, p, sig)),
  };
  const point = await riskCheck({ ...relaxed, what: 'screen_click click "the e2 pawn" at 10, 20' }, pointDeps);
  assert.equal(point?.reason, "scored", "the judge was asked");
  assert.equal(screenView, true, "the screen's own view");
  assert.match(prompt, /Checkout - Chrome/);
  assert.match(prompt, /the e2 pawn/);
  assert.doesNotMatch(prompt, /data:image|base64/);
  assert.equal(point?.action, 'Click "the e2 pawn" at 10, 20');
  const dragged = await riskCheck({ ...relaxed, what: 'screen_drag drag "the file" from 1, 2 to 3, 4' }, pointDeps);
  assert.equal(dragged?.action, 'Drag "the file" from 1, 2 to 3, 4');
  // a real, plain name settles it: the judge isn't asked
  assert.equal(await riskCheck({ ...relaxed, what: 'screen_click click "e2 pawn" (image), model says "x" at 10, 20' }, pointDeps), null);
  console.log("riskCheck checks passed");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
