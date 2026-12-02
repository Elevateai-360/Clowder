// Writes every state as a standalone, self-contained SVG file.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { STATES, buildCatSvg } from "../cat-studio/cat-icons.js";

const out = path.resolve(import.meta.dirname, "..", "cat-studio", "svg");
mkdirSync(out, { recursive: true });

for (const state of STATES) {
  const markup = buildCatSvg(state, `ci-${state.id}`, { size: 512 });
  const file = path.join(out, `cat-state-${state.id}.svg`);
  writeFileSync(file, markup, "utf8");
  console.log(`${state.id.padEnd(10)} ${String(markup.length).padStart(5)} bytes  -> ${file}`);
}
console.log(`\n${STATES.length} files written to ${out}`);
