// Run: npx esbuild src/lib/endOfSpeech.check.ts --bundle --platform=node --outfile=node_modules/.cache/endOfSpeech.cjs && node node_modules/.cache/endOfSpeech.cjs
import assert from "node:assert/strict";
import { justAnOpening, looksFinished } from "./endOfSpeech";

for (const t of ["What time is it?", "Open my calendar.", "Yes.", "Stop", "okay", "No!", "Read that one."]) assert.equal(looksFinished(t), true, t);
// no sentence end, or a last word that expects more: keep listening
for (const t of ["", "...", "Open my calendar", "Send it to.", "Email Sam and.", "Book a table for.", "Draft an email to the.", "Um.", "Yes and", "Tell him that."]) assert.equal(looksFinished(t), false, t);

// only the opening of a request, however it's punctuated (both from a live test): the rest is still coming
for (const t of ["can you tell me", "Chief, can you tell me?", "Can you?", "Could you please", "Um, can you, uh, show me...", "I want you to tell me", "Will you help me?"]) {
  assert.equal(justAnOpening(t), true, t);
  assert.equal(looksFinished(t), false, t);
}
for (const t of ["", "Yes.", "Can you tell me the time?", "Tell me a joke.", "Can you hear me?", "Help me.", "Chief, stop.", "What can you do?"]) assert.equal(justAnOpening(t), false, t);

console.log("endOfSpeech checks passed");
