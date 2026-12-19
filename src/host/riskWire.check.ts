// Run: bash .superpowers/all.sh riskWire
import assert from "node:assert/strict";
import { validRiskJudge } from "../lib/riskJudge";

const ok = { connection: { id: "g", kind: "groq" }, modelId: "openai/gpt-oss-20b", request: "search" };
assert.deepEqual(validRiskJudge(ok), ok);
for (const bad of [null, "x", { ...ok, connection: null }, { ...ok, connection: { id: 1, kind: "groq" } }, { ...ok, modelId: 5 }, { ...ok, modelId: "m".repeat(201) }, { ...ok, request: "x".repeat(2001) }, { ...ok, request: 3 }])
  assert.equal(validRiskJudge(bad), undefined, JSON.stringify(bad)?.slice(0, 60));
console.log("riskWire checks passed");
