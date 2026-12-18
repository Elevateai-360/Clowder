// Run: npx esbuild src/lib/speakEarly.check.ts --bundle --platform=node --outfile=node_modules/.cache/speakEarly.cjs && node node_modules/.cache/speakEarly.cjs
// 18 Dec, 7:27: "Let me open a fresh one." was written 9 s in and only spoken at 22 s, when the whole reply was done.
import assert from "node:assert/strict";
import { endsSentence, nextToSay, readySentences } from "./speakEarly";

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
console.log("speakEarly ok");
