// Run: npx esbuild src/host/visionWire.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/visionWire.cjs && node node_modules/.cache/visionWire.cjs
// Vision mode's helper calls: what goes over the wire to the PowerShell (or Swift) helper and what comes back.
import assert from "node:assert/strict";
import { captureWindow, controlName, hitTest, pointer, screenNow, setComputerSendForTests, windowRect } from "./computer";

async function main() {
  const sent: { op: string; args: Record<string, unknown> }[] = [];
  let reply: Record<string, unknown> = {};
  setComputerSendForTests(async (op, args) => {
    sent.push({ op, args });
    return { id: 1, ok: true, ...reply };
  });

  // capture with boxes: the exact request, the reply as given, and the control numbers refilled
  const marks = [
    { i: 1, name: "Save", type: "Button", rect: { x: 10, y: 20, w: 80, h: 24 } },
    { i: 2, name: "", type: "Edit", rect: { x: 10, y: 60, w: 300, h: 200 } },
  ];
  reply = { data: "/9j/AAA=", width: 1280, height: 720, rect: { x: -1920, y: 100, w: 2560, h: 1440 }, marks };
  const shot = await captureWindow(5, { marks: true });
  assert.deepEqual(sent.at(-1), { op: "capture", args: { handle: 5, max: 1280, marks: true } });
  assert.deepEqual(shot, { data: "/9j/AAA=", width: 1280, height: 720, rect: { x: -1920, y: 100, w: 2560, h: 1440 }, marks });
  assert.equal(controlName(1), "Save", "box 1 is control 1");
  assert.equal(controlName(2), undefined, "no name: none kept");
  assert.deepEqual([...screenNow().controls], [1, 2]);
  assert.equal(screenNow().target, 5);

  // a control the walk numbered but that has no box on screen: its number still works, it just isn't drawn
  reply = { data: "x", width: 10, height: 10, rect: { x: 0, y: 0, w: 10, h: 10 }, marks: [...marks, { i: 3, name: "Hidden", type: "Button", rect: null }] };
  const boxed = await captureWindow(5, { marks: true });
  assert.deepEqual(boxed.marks, marks, "only controls with a box come back as marks");
  assert.deepEqual([...screenNow().controls], [1, 2, 3], "but every walked number is a control");
  assert.equal(controlName(3), "Hidden");

  // a broken reply is an error, not a picture with NaN in it
  for (const bad of [
    { data: "x", width: "wide", height: 10, rect: { x: 0, y: 0, w: 10, h: 10 }, marks: [] },
    { data: "", width: 10, height: 10, rect: { x: 0, y: 0, w: 10, h: 10 }, marks: [] },
    { data: "x", width: 10, height: 10, rect: null, marks: [] },
    { data: "x", width: 10, height: 10, rect: { x: 0, y: 0, w: 10, h: 10 }, marks: [{ i: "one", name: "", type: "", rect: null }] },
  ]) {
    reply = bad;
    await assert.rejects(captureWindow(5), /unexpected answer/);
  }
  reply = { handle: "x", top: 1, root: 1, pid: 1, own: false };
  await assert.rejects(hitTest({ x: 1, y: 1 }), /unexpected answer/);
  reply = { handle: 1, root: 1, pid: 1, own: false }; // no top-level window
  await assert.rejects(hitTest({ x: 1, y: 1 }), /unexpected answer/);
  reply = { rect: { x: 1, y: 2, w: "3", h: 4 } };
  await assert.rejects(windowRect(9), /unexpected answer/);

  // a plain zoom: region and max as asked, no marks key, and the controls stay as they were
  reply = { data: "x", width: 400, height: 300, rect: { x: 0, y: 0, w: 800, h: 600 }, marks: [] };
  await captureWindow(5, { region: { x: 100, y: 50, w: 400, h: 300 }, max: 800 });
  assert.deepEqual(sent.at(-1), { op: "capture", args: { handle: 5, max: 800, region: { x: 100, y: 50, w: 400, h: 300 } } });
  assert.equal(controlName(1), "Save", "a capture without boxes leaves the numbers alone");

  // pointer: the drag path goes over unchanged
  const path = [
    { x: 1, y: 2 },
    { x: 5, y: 7 },
    { x: 9, y: 12 },
  ];
  reply = {};
  await pointer({ kind: "drag", path });
  assert.deepEqual(sent.at(-1), { op: "pointer", args: { kind: "drag", path } });
  await pointer({ kind: "click", at: { x: 3, y: 4 }, button: "right", count: 2 });
  assert.deepEqual(sent.at(-1), { op: "pointer", args: { kind: "click", at: { x: 3, y: 4 }, button: "right", count: 2 } });
  await pointer({ kind: "scroll", at: { x: 3, y: 4 }, dx: 0, dy: -3 });
  assert.deepEqual(sent.at(-1), { op: "pointer", args: { kind: "scroll", at: { x: 3, y: 4 }, dx: 0, dy: -3 } });

  // hit test: own as given, name/type only when there is one; top = the top-level window under the point
  reply = { handle: 77, top: 71, root: 70, pid: 1234, own: true, name: "Approve", type: "Button" };
  assert.deepEqual(await hitTest({ x: 300, y: 400 }), { handle: 77, top: 71, root: 70, pid: 1234, own: true, name: "Approve", type: "Button" });
  assert.deepEqual(sent.at(-1), { op: "hit", args: { at: { x: 300, y: 400 } } });
  reply = { handle: 8, top: 8, root: 8, pid: 99, own: false, name: "", type: "" };
  assert.deepEqual(await hitTest({ x: 1, y: 1 }), { handle: 8, top: 8, root: 8, pid: 99, own: false });

  // rect: null when gone or minimised
  reply = { rect: { x: 1, y: 2, w: 3, h: 4 } };
  assert.deepEqual(await windowRect(9), { x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual(sent.at(-1), { op: "rect", args: { handle: 9 } });
  reply = { rect: null };
  assert.equal(await windowRect(9), null);

  setComputerSendForTests(null);
  console.log("visionWire: ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
