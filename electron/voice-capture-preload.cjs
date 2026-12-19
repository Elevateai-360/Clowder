// Preload for the hidden mic window. MessagePorts cannot cross contextBridge,
// so the port is re-posted to the page with window.postMessage.
const { ipcRenderer, contextBridge } = require("electron");

ipcRenderer.on("voice:port", (e) => {
  window.postMessage("voice:port", "*", e.ports);
});

// the host opens and closes the mic (push-to-talk only: just for a press); kept until the page listens
let micCb = null;
let micLast = null;
ipcRenderer.on("voice:mic", (_e, on) => {
  micLast = on === true;
  if (micCb) micCb(micLast);
});

contextBridge.exposeInMainWorld("voiceCapture", {
  started(info) {
    ipcRenderer.send("voice:capture-started", { fallback: !!(info && info.fallback === true), paused: !!(info && info.paused === true) });
  },
  onMic(cb) {
    micCb = cb;
    if (micLast !== null) cb(micLast);
  },
  onChime(cb) {
    ipcRenderer.on("voice:chime", (_e, samples) => cb(samples));
  },
  failed(reason, message) {
    ipcRenderer.send("voice:capture-failed", reason, String(message || ""));
  },
});
