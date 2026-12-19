// Run: npx esbuild src/lib/speakEarly.check.ts --bundle --platform=node --outfile=node_modules/.cache/speakEarly.cjs && node node_modules/.cache/speakEarly.cjs
// 18 Dec, 7:27: "Let me open a fresh one." was written 9 s in and only spoken at 22 s, when the whole reply was done.
import assert from "node:assert/strict";
import { endsSentence, nextToSay, readySentences, REST_LINE } from "./speakEarly";

const ready = (text: string, final = false) => readySentences(text, final);

// a sentence is ready once something follows it; the last one only when the reply is done
assert.deepEqual(ready("Notepad isn't open. Let me open"), ["Notepad isn't open."]);
assert.deepEqual(ready("Notepad isn't open. Let me open a fresh one."), ["Notepad isn't open."]);
assert.deepEqual(ready("Notepad isn't open. Let me open a fresh one.", true), ["Notepad isn't open.", "Let me open a fresh one."]);
assert.deepEqual(ready("Is it on? Yes! Done"), ["Is it on?", "Yes!"]);
// once a tool is used, text that ends a sentence is finished (the app shows streamed text in batches, so where
// the text was when the tool appeared can be mid-word)
assert.equal(endsSentence("Notepad isn't open. Let me open a fresh one."), true);
assert.equal(endsSentence("Done, it's typed. ✅ "), true);
assert.equal(endsSentence("Is it on?"), true);
assert.equal(endsSentence("Let me open"), false);
assert.equal(endsSentence("It costs 3."), false, "maybe 3.5");
assert.equal(endsSentence("Try a tool, e.g."), false);
assert.equal(endsSentence("Ask J."), false);
assert.equal(endsSentence(""), false);
// a finished line is ready; the line being written is not
assert.deepEqual(ready("Here's the plan\n- open Notepad\n- type hel"), ["Here's the plan", "- open Notepad"]);
assert.deepEqual(ready("Steps:\n1. Open Notepad\n2. Type it", true), ["Steps:", "1. Open Notepad", "2. Type it"]);

// not the end of a sentence
assert.deepEqual(ready("It costs 3.5 dollars, e.g. on Monday at 5 p.m. tomorrow. Next"), ["It costs 3.5 dollars, e.g. on Monday at 5 p.m. tomorrow."]);
assert.deepEqual(ready("Ask Dr. Rao and Mr. Lee etc. today. Next"), ["Ask Dr. Rao and Mr. Lee etc. today."]);
assert.deepEqual(ready("See example.com/a.b for it. Next"), ["See example.com/a.b for it."]);
assert.deepEqual(ready("Version 1.2.3 is out. Next"), ["Version 1.2.3 is out."]);

// hand-offs are never spoken, not even half of one
assert.deepEqual(ready("I'm busy with the report.\n@ask(Sam): draft the email\n", false), ["I'm busy with the report."]);
assert.deepEqual(ready("I'm busy with the report.\n@as", false), ["I'm busy with the report."]);
assert.deepEqual(ready("I'm busy with the report.\n@", false), ["I'm busy with the report."]);
assert.deepEqual(ready("Sam will do it.\n@tell(Sam): heads up", true), ["Sam will do it."]);
// code is skipped, and an unfinished block holds back nothing before it
assert.deepEqual(ready("Here it is.\n```\nconsole.log(1)\n```\nThat's all.", true), ["Here it is.", "That's all."]);
assert.deepEqual(ready("Here it is.\n```\nconsole.log(1). x", false), ["Here it is."]);
// 18 Dec, 8:12: "> [!TIP]" was read out. A callout's marker isn't said; its text is
assert.deepEqual(ready("Here you go.\n\n> [!TIP]\n> Pause for a second first.\n\nNext?", true), ["Here you go.", "> Pause for a second first.", "Next?"]);
assert.deepEqual(ready("> [!warning] Careful with that.", true), ["> Careful with that."]);
// nothing to say in an emoji on its own
assert.deepEqual(ready("Done — typed. ✅", true), ["Done — typed."]);
assert.deepEqual(ready("", true), []);

// what's left to say: never a sentence twice, even when the final text changed
assert.deepEqual(nextToSay("One. Two. Three.", true, ["One.", "Two."]), ["Three."]);
assert.deepEqual(nextToSay("One. Two", false, ["One."]), []);
assert.deepEqual(nextToSay("Let me open it.\n\nDone, typed hello.", true, ["Let me open it."]), ["Done, typed hello."]);
assert.deepEqual(nextToSay("Opening it now. Done.", true, ["Let me open it."]), ["Opening it now.", "Done."], "a retry rewrote it: say what's new");
assert.deepEqual(nextToSay("one.  TWO.", true, ["One.", "two."]), [], "same words, other spacing or case");

// voice thread: a list is spoken as its first three items, then the rest line, and nothing after it
const S = { short: true };
const list = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. Item ${i + 1} here.`).join("\n");
assert.deepEqual(readySentences(`Top news:\n${list(10)}\nWant more?`, true, S), ["Top news:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE], "ten items: three, then the rest line, nothing after");
assert.deepEqual(readySentences(`Top:\n${list(3)}\nAnything else?`, true, S), ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", "Anything else?"], "exactly three: all, no rest line, reply goes on");
assert.deepEqual(readySentences(`Top:\n${list(3)}\n4. `, false, S), ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE], "fourth marker seen while streaming: rest line once");
assert.equal(readySentences(`Top:\n${list(3)}`, false, S).includes(REST_LINE), false, "three so far while streaming: no rest line yet");
assert.deepEqual(readySentences("- a.\n  - nested.\n- b.\n- c.\n- d.", true, S), ["- a.", "- b.", "- c.", REST_LINE], "nested items aren't items or spoken");
assert.deepEqual(readySentences("Two:\n- a.\n- b.\nThen:\n1. x.\n2. y.\n3. z.\n4. w.", true, S), ["Two:", "- a.", "- b.", "Then:", "1. x.", "2. y.", "3. z.", REST_LINE], "second list cut the same way");
assert.deepEqual(readySentences("Done.\n> [!TIP]\n> Windows blocks it.\n| a | b |\n|---|---|\n| 1 | 2 |\n![img](x.png)\nhttps://x.com", true, S), ["Done."], "callouts, tables, images, bare links skipped");
assert.deepEqual(readySentences(`Top:\n${list(10)}`, true), readySentences(`Top:\n${list(10)}`, true, {}), "default unchanged");
assert.equal(readySentences(`Top:\n${list(10)}`, true).length, 11, "without short every item is read");
{
  // streaming then final: no repeats, the same pieces
  const spoken: string[] = [];
  for (const cut of [20, 45, 70, 999]) spoken.push(...nextToSay(`Top:\n${list(6)}`.slice(0, cut), cut === 999, spoken, S));
  assert.deepEqual(spoken, ["Top:", "1. Item 1 here.", "2. Item 2 here.", "3. Item 3 here.", REST_LINE]);
}
// 19 Dec: each item took 6-7 s to read. An item with a heading ("**Name** — details" or "Name: details") is read
// as its heading only; the details stay in the chat
{
  const animals = "Here are ten animals:\n1. **African elephant** — the largest land animal; known for its trunk.\n2. **Bengal tiger** – the biggest cat.\n3. Blue whale: the largest animal ever, about 30 m long.\n4. **Owl** — hunts at night.";
  assert.deepEqual(readySentences(animals, true, S), ["Here are ten animals:", "1. African elephant.", "2. Bengal tiger.", "3. Blue whale.", REST_LINE]);
  assert.deepEqual(readySentences("Top:\n1. **African elephant** — the lar", false, S), ["Top:", "1. African elephant."], "the heading is said once its dash is written");
  assert.deepEqual(readySentences("Top:\n1. **African elephant** the lar", false, S), ["Top:"], "no heading yet: the item waits for its line to end");
  assert.deepEqual(readySentences("- Pack light: one bag.\n- Book early.", true, S), ["- Pack light.", "- Book early."], "an item without a heading is read whole");
  assert.deepEqual(readySentences("1. **Coal mine blast in India kills 42** — few hopes for trapped workers.", true, S), ["1. Coal mine blast in India kills 42."], "a headline");
  const long = "1. The cheapest way to get there in the morning is the train — about 40 minutes.";
  assert.deepEqual(readySentences(long, true, S), [long], "a long first part isn't a heading");
  assert.ok(readySentences(animals, true).some((x) => x.includes("known for its trunk")), "the long form keeps the details");
}
console.log("speakEarly ok");
