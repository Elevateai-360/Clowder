// Run: bash .superpowers/all.sh costEstimate
// The automation editor shows the cost estimate and any budget warning before you save.
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { CostEstimate } from "./CostEstimate";

const dec27 = new Date(2026, 11, 27, 8).getTime();
const html = renderToStaticMarkup(
  <CostEstimate
    forecast={{ kind: "dollars", basis: "runs", runsCounted: 12, perRun: 0.04, perMonth: 1.2, runsPerMonth: 30, warnings: [{ kind: "budget", name: "Brody", cap: 5, reachedAt: dec27 }] }}
    automation={{ trigger: "schedule" }}
    botName="Brody"
  />,
);
for (const want of ["Estimated cost", "≈ $0.04 a run · ≈ $1.20 a month", "from 12 past runs", "budget would run out around Dec 27", 'role="status"']) assert.ok(html.includes(want), want);
const empty = renderToStaticMarkup(<CostEstimate forecast={{ kind: "none", basis: "none", runsCounted: 0, warnings: [] }} automation={{}} botName="Brody" />);
assert.ok(empty.includes("No estimate yet") && !empty.includes('role="status"'));
console.log("costEstimate checks passed");
