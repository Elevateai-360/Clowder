// Run: npx esbuild src/host/screenSteps.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/screenSteps.cjs && node node_modules/.cache/screenSteps.cjs
// An Enter after typing that failed went to the wrong place (17 Dec): it is refused until the agent has typed or looked again.
import assert from "node:assert/strict";
import { cantRun, EnterGuard, inOrder, readInstead, type ScreenNow } from "./screenSteps";

async function main() {
  const ok = { text: 'Typed 5 characters into "Untitled - Notepad".' };
  const g = new EnterGuard();
  const key = (keys: string) => g.refuse("a", "computer_key", { keys });

  assert.equal(key("enter"), null, "nothing typed yet: Enter is the agent's own choice");
  g.ran("a", "computer_type", ok);
  assert.equal(key("enter"), null);

  // thrown (no outcome), an error, held, declined, stopped partway: none of them typed it all
  const failed = [undefined, { text: "x", isError: true }, { text: "Paused", held: true }, { text: "no", denied: true }, { text: "s", stopped: true },
    { text: "Stopped after 24 of 90 characters because the user started using the computer." }];
  for (const outcome of failed) {
    g.ran("a", "computer_type", outcome);
    assert.match(key("enter")?.text ?? "", /NOT pressed/);
    assert.equal(key("enter")?.isError, true, "not \"held\": that would say the user took over");
    assert.ok(key("ctrl+Enter"), "a modifier doesn't change what Enter does");
    assert.ok(key("return"));
    assert.equal(key("esc"), null, "other keys still work");
    assert.equal(key("ctrl+a"), null);
    assert.equal(g.refuse("b", "computer_key", { keys: "enter" }), null, "only the agent whose typing failed");
    g.ran("a", "computer_focus", { text: "Brought window 5 to the front." });
    assert.ok(key("enter"), "bringing a window forward doesn't show whether the text is there");
    g.ran("a", "computer_read", undefined);
    assert.ok(key("enter"), "a read that failed showed nothing");
    g.ran("a", "computer_read", { text: "Untitled - Notepad" });
    assert.equal(key("enter"), null, "it has looked");
  }
  g.ran("a", "computer_type", undefined);
  g.ran("a", "computer_type", ok);
  assert.equal(key("enter"), null, "typed on the second try");
  g.ran("a", "computer_type", undefined);
  g.ran("a", "computer_open", { text: "Opened" });
  assert.equal(key("enter"), null, "a new window was opened and read");
  // typing that ends in a newline presses Enter itself, but is its own whole attempt
  g.ran("a", "computer_type", undefined);
  assert.equal(g.refuse("a", "computer_type", { text: "hi\n" }), null);

  // 17 Dec: the user was asked to approve "enter" before any window was chosen, and reading a window from an
  // earlier chat that was long closed. Neither could work, so neither is asked about.
  const now = (o: Partial<ScreenNow>): ScreenNow => ({ target: 0, controls: new Set(), open: async (h) => h === 5, ...o });
  const no = async (tool: string, input: Record<string, unknown>, o: Partial<ScreenNow> = {}) => (await cantRun(tool, input, now(o)))?.text ?? null;
  assert.match((await no("computer_key", { keys: "enter" })) ?? "", /no window.*Nothing was pressed/is);
  assert.match((await no("computer_type", { text: "hello" })) ?? "", /no window.*Nothing was typed/is);
  assert.equal(await no("computer_key", { keys: "enter" }, { target: 5 }), null);
  assert.equal(await no("computer_type", { text: "hello" }, { target: 5 }), null);
  assert.match((await no("computer_key", { keys: "enter" }, { target: 9 })) ?? "", /closed/, "the chosen window is gone");
  for (const tool of ["computer_read", "computer_focus"]) {
    assert.match((await no(tool, { window: 3933222 })) ?? "", /3933222.*computer_windows/s);
    assert.equal(await no(tool, { window: 5 }), null);
  }
  // 18 Dec: sent with computer_open in one reply, a read guessed the new window's number, was refused, and cost
  // a round. Without a number it reads the window in use, which by its turn is the one just opened.
  assert.equal(await no("computer_read", {}, { target: 5 }), null);
  assert.match((await no("computer_read", {}, { target: 9 })) ?? "", /closed/);
  assert.match((await no("computer_read", {})) ?? "", /No window is chosen.*computer_windows/s);
  // 18 Dec, 7:28: told not to, the agent still sent a read with a guessed number in the same reply as computer_open.
  // A read only looks, so it reads the window this run just opened, instead of costing a round.
  const opened = (o: Partial<ScreenNow>) => now({ target: 5, ...o });
  assert.equal(await readInstead("computer_read", { window: 4711068 }, opened({}), 5), 5);
  assert.equal(await readInstead("computer_read", { window: 5 }, opened({}), 5), null, "the right number");
  assert.equal(await readInstead("computer_read", { window: 4711068 }, opened({}), 0), null, "nothing opened in this run");
  assert.equal(await readInstead("computer_read", { window: 4711068 }, opened({}), 9), null, "the opened window is closed too");
  assert.equal(await readInstead("computer_read", {}, opened({}), 5), null, "no number: already the window in use");
  for (const tool of ["computer_focus", "computer_click", "computer_type"]) assert.equal(await readInstead(tool, { window: 4711068 }, opened({}), 5), null, `${tool} acts: never redirected`);
  assert.match((await no("computer_click", { control: 3 })) ?? "", /\[3\].*computer_read/s);
  assert.equal(await no("computer_click", { control: 3 }, { controls: new Set([3]) }), null);
  assert.match((await no("computer_type", { text: "a", control: 3 }, { target: 5 })) ?? "", /\[3\]/);
  assert.equal(await no("computer_type", { text: "a", control: 3 }, { controls: new Set([3]) }), null, "its window comes with the control");

  // 18 Dec: told to use computer_media, the agent still pressed K on a YouTube video (it had done so before in
  // the same chat) and said "Paused". K and Space flip play and pause, so nobody knows which one it became.
  const title = "(3) Game Theory Explained - YouTube - Brave";
  const playing = [{ app: "Brave", title: "Game Theory Explained", artist: "A", status: "Playing" }];
  const tube = { target: 5, title: async () => title, media: async () => playing };
  for (const keys of ["k", "K", "space", " "]) assert.match((await no("computer_key", { keys }, tube)) ?? "", /Nothing was pressed.*computer_media/s, `"${keys}"`);
  for (const text of ["k", " "]) assert.match((await no("computer_type", { text }, tube)) ?? "", /Nothing was typed.*computer_media/s, "typing it is the same key");
  for (const keys of ["ctrl+k", "enter", "f", "m"]) assert.equal(await no("computer_key", { keys }, tube), null, `"${keys}" doesn't play or pause`);
  assert.equal(await no("computer_type", { text: "kittens" }, tube), null);
  assert.equal(await no("computer_type", { text: "k", control: 3 }, { ...tube, controls: new Set([3]) }), null, "into a box: it's text");
  assert.equal(await no("computer_key", { keys: "k" }, { ...tube, title: async () => "Untitled - Notepad" }), null, "another window than the video's");
  assert.equal(await no("computer_key", { keys: "k" }, { ...tube, media: async () => [{ ...playing[0]!, title: "" }] }), null, "no title to go by");
  assert.equal(await no("computer_key", { keys: "k" }, { ...tube, media: async () => { throw new Error("no media controls"); } }), null, "can't tell: the key still works");
  assert.equal(await no("computer_windows", {}), null);
  assert.equal(await no("computer_open", { app: "Notepad" }), null);
  assert.equal((await cantRun("computer_key", { keys: "enter" }, now({})))?.isError, true);

  // calls from one reply arrive together: they run one after the other, in the order asked
  const log: string[] = [];
  const step = (n: string, ms: number) => inOrder("r1", async () => { log.push("start " + n); await new Promise((r) => setTimeout(r, ms)); log.push("end " + n); return n; });
  const other = inOrder("r2", async () => { log.push("other run"); });
  assert.deepEqual(await Promise.all([step("type", 30), step("enter", 1)]), ["type", "enter"]);
  await other;
  assert.deepEqual(log.filter((l) => l !== "other run"), ["start type", "end type", "start enter", "end enter"]);
  assert.ok(log.indexOf("other run") < log.indexOf("end type"), "another run isn't held up by it");
  // a step that fails doesn't stop the next, and its error still reaches the caller
  const bad = inOrder("r1", async () => { throw new Error("no window"); });
  const next = inOrder("r1", async () => "ran");
  await assert.rejects(bad, /no window/);
  assert.equal(await next, "ran");
  console.log("screenSteps ok");
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
