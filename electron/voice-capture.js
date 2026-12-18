// Hidden mic window page: captures the mic at 16 kHz mono and sends
// 1600-sample Float32Array frames to the main process over a MessagePort.
(() => {
  let stream = null;
  let ctx = null;
  let port = null;
  let began = false;
  let failedOnce = false;

  function fail(reason, message) {
    if (failedOnce) return;
    failedOnce = true;
    release();
    try {
      window.voiceCapture.failed(reason, message);
    } catch {}
  }

  function release() {
    try {
      if (stream) stream.getTracks().forEach((t) => t.stop());
    } catch {}
    stream = null;
    try {
      if (ctx && ctx.state !== "closed") ctx.close();
    } catch {}
    ctx = null;
  }

  function classify(err) {
    const name = err && err.name;
    if (name === "NotFoundError" || name === "OverconstrainedError") return "no-device";
    if (name === "NotAllowedError") return "denied";
    return "other";
  }

  function open(id) {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: id ? { exact: id } : undefined,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
  }

  function stopAll(s) {
    try {
      s.getTracks().forEach((t) => t.stop());
    } catch {}
  }

  // Device ids are per page origin (Settings and this file:// page differ), so the
  // saved id may not exist here: fall back to the mic with the saved label, then
  // to the default mic (reported as a fallback). No mic at all still fails.
  async function openMic(device, label) {
    if (!device) return { s: await open(""), fallback: false };
    try {
      return { s: await open(device), fallback: false };
    } catch (err) {
      const name = err && err.name;
      if (name !== "NotFoundError" && name !== "OverconstrainedError") throw err;
    }
    const def = await open(""); // also unlocks device labels for enumerateDevices
    if (label) {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        const match = all.find(
          (d) => d.kind === "audioinput" && d.label === label && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications",
        );
        if (match) {
          const s = await open(match.deviceId);
          stopAll(def);
          return { s, fallback: false };
        }
      } catch {}
    }
    return { s: def, fallback: true };
  }

  async function begin() {
    if (began) return;
    began = true;
    const params = new URLSearchParams(location.search);
    const device = params.get("device") || "";
    const label = params.get("label") || "";
    try {
      const opened = await openMic(device, label);
      stream = opened.s;
      const track = stream.getAudioTracks()[0];
      if (track) {
        track.addEventListener("ended", () => fail("no-device", "Microphone disconnected"));
      }
      ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule("voice-worklet.js");
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "voice-frames", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      node.port.onmessage = (ev) => {
        if (port && ev.data instanceof Float32Array) port.postMessage(ev.data);
      };
      src.connect(node);
      if (ctx.state !== "running") await ctx.resume();
      window.voiceCapture.started({ fallback: opened.fallback });
    } catch (err) {
      fail(classify(err), (err && err.message) || String(err));
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.data !== "voice:port" || !e.ports || !e.ports[0]) return;
    if (port) return;
    port = e.ports[0];
    begin();
  });

  // the wake and "your turn" chimes; their own context, so the mic's is never disturbed
  let out = null;
  let rest = 0;
  window.voiceCapture.onChime(async (samples) => {
    try {
      out = out || new AudioContext();
      clearTimeout(rest);
      await out.resume();
      const buf = out.createBuffer(1, samples.length, 16000);
      buf.copyToChannel(samples, 0);
      const src = out.createBufferSource();
      src.buffer = buf;
      src.connect(out.destination);
      src.start();
      rest = setTimeout(() => out.suspend(), 1500); // let go of the speakers between chimes
    } catch {} // no speakers: the pill still shows
  });

  window.addEventListener("pagehide", release);
  window.addEventListener("beforeunload", release);
})();
