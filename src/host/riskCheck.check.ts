// Run: bash .superpowers/all.sh riskCheck
import assert from "node:assert/strict";
import { riskAuditLine, riskCheck, riskOutcome } from "./riskJudge";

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
  console.log("riskCheck checks passed");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
