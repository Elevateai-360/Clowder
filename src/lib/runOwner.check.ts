// Run: bash .superpowers/all.sh runOwner
// Usage is counted toward the automation whose run it was, including teammates the run handed work to.
import assert from "node:assert/strict";
import type { Thread } from "../types";
import { automationOf } from "./runOwner";

const t = (id: string, extra: Partial<Thread> = {}): Thread => ({ id, botId: "b", title: id, messages: [], at: 0, status: "active", ...extra });
const threads: Record<string, Thread> = {
  t1: t("t1", { automationId: "a1" }),
  t2: t("t2", { origin: { botId: "b", threadId: "t1" } }),
  t3: t("t3", { parentId: "t2" }),
  plain: t("plain"),
  x: t("x", { origin: { botId: "b", threadId: "y" } }),
  y: t("y", { origin: { botId: "b", threadId: "x" } }),
  far: t("far", { parentId: "f1" }),
  f1: t("f1", { parentId: "f2" }), f2: t("f2", { parentId: "f3" }), f3: t("f3", { parentId: "f4" }), f4: t("f4", { parentId: "f5" }), f5: t("f5", { parentId: "t1" }),
};
assert.equal(automationOf(threads, "t1"), "a1");
assert.equal(automationOf(threads, "t2"), "a1", "a teammate's hand-off thread");
assert.equal(automationOf(threads, "t3"), "a1", "a sub-thread of that");
assert.equal(automationOf(threads, "plain"), undefined);
assert.equal(automationOf(threads, "missing"), undefined);
assert.equal(automationOf(threads, "x"), undefined, "a loop ends");
assert.equal(automationOf(threads, "far"), undefined, "at most 5 steps up");
console.log("runOwner checks passed");
