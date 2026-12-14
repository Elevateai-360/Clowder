const assert = require("node:assert/strict");
const { installMeetingCapture } = require("../electron/meeting-capture.cjs");
async function main() {
  const handlers = {}, events = {}, mainFrame = { routingId: 1, processId: 1 };
  let display, blocked = false, throttle = true, stopped = false;
  const wc = { mainFrame, session: { setDisplayMediaRequestHandler: (fn) => { display = fn; } }, getBackgroundThrottling: () => throttle, setBackgroundThrottling: (v) => { throttle = v; }, isDestroyed: () => false, on: (name, fn) => { events[name] = fn; } };
  const capture = installMeetingCapture({ ipcMain: { handle: (k, fn) => { handlers[k] = fn; } }, desktopCapturer: { getSources: async () => [{ id: "screen:0:0" }] }, powerSaveBlocker: { start: () => { blocked = true; return 1; }, isStarted: () => blocked, stop: () => { blocked = false; stopped = true; } }, getWindow: () => ({ webContents: wc }), platform: "win32" });
  capture.attach({ webContents: wc });
  assert.equal(capture.allowed(null), false);
  const request = (frame = mainFrame) => new Promise((resolve) => display({ frame, audioRequested: true }, resolve));
  assert.deepEqual(await request(), {}, "no capture before a user-initiated grant");
  assert.throws(() => handlers["meetings:arm-capture"]({ sender: {}, senderFrame: mainFrame }, true), /Clowder/);
  assert.throws(() => handlers["meetings:arm-capture"]({ sender: wc, senderFrame: {} }, true), /Clowder/);
  const event = { sender: wc, senderFrame: mainFrame };
  handlers["meetings:arm-capture"](event, true);
  assert.equal(throttle, false); assert.equal(blocked, true);
  assert.deepEqual(await request({ routingId: 2, processId: 1 }), {}, "an iframe cannot use the grant");
  const granted = await request(); assert.equal(granted.audio, "loopback");
  assert.deepEqual(await request(), {}, "display grants are single-use");
  handlers["meetings:capture-done"](event);
  assert.equal(throttle, true); assert.equal(stopped, true); assert.equal(capture.active(wc), false);
  handlers["meetings:arm-capture"](event, false); events["render-process-gone"](); assert.equal(capture.active(wc), false);
  console.log("Meeting capture grants passed: explicit grant, trusted main frame, one use, wake lock and crash cleanup.");
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
