// Preload for the hidden mic window. MessagePorts cannot cross contextBridge,
// so the port is re-posted to the page with window.postMessage.
const { ipcRenderer, contextBridge } = require("electron");

ipcRenderer.on("voice:port", (e) => {
  window.postMessage("voice:port", "*", e.ports);
});

contextBridge.exposeInMainWorld("voiceCapture", {
  started(info) {
    ipcRenderer.send("voice:capture-started", { fallback: !!(info && info.fallback === true) });
  },
  onChime(cb) {
    ipcRenderer.on("voice:chime", (_e, samples) => cb(samples));
  },
  failed(reason, message) {
    ipcRenderer.send("voice:capture-failed", reason, String(message || ""));
  },
});
