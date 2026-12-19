// Hidden mic window page: captures the mic at 16 kHz mono and sends
// 1600-sample Float32Array frames to the main process over a MessagePort.
(() => {
  let stream = null;
  let ctx = null;
  let node = null; // the frame worklet: loaded once, kept while the mic is paused
  let src = null;
  let port = null;
  let began = false;
  let failedOnce = false;
  let wantMic = new URLSearchParams(location.search).get("mic") !== "0";
  let micOn = false;
  let busy = Promise.resolve(); // opening and closing run one at a time

  function fail(reason, message) {
    if (failedOnce) return;
    failedOnce = true;
    release();
    try {
      window.voiceCapture.failed(reason, message);
    } catch {}
  }

  function release() {
    pause();
    try {
      if (ctx && ctx.state !== "closed") ctx.close();
    } catch {}
    ctx = null;
    node = null;
  }

  // the mic goes; the audio graph stays for a quick reopen (resolves once the audio has really stopped, so a
  // quick reopen queued behind it resumes a suspended context, not one still suspending)
  async function pause() {
    try {
      if (src) src.disconnect();
    } catch {}
    src = null;
    try {
      if (stream) stream.getTracks().forEach((t) => t.stop()); // stop() fires no "ended"
    } catch {}
    stream = null;
    micOn = false;
    try {
      if (ctx && ctx.state === "running") await ctx.suspend();
    } catch {}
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

  async function resume() {
    const params = new URLSearchParams(location.search);
    const device = params.get("device") || "";
    const label = params.get("label") || "";
    const opened = await openMic(device, label);
    stream = opened.s;
    const track = stream.getAudioTracks()[0];
    if (track) {
      const mine = stream;
      track.addEventListener("ended", () => {
        if (stream === mine) fail("no-device", "Microphone disconnected");
      });
    }
    if (!ctx) {
      ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule("voice-worklet.js");
      node = new AudioWorkletNode(ctx, "voice-frames", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      node.port.onmessage = (ev) => {
        if (port && micOn && ev.data instanceof Float32Array) port.postMessage(ev.data);
      };
    }
    src = ctx.createMediaStreamSource(stream);
    src.connect(node);
    if (ctx.state !== "running") await ctx.resume();
    micOn = true;
    window.voiceCapture.started({ fallback: opened.fallback });
  }

  // bring the mic in line with what the host wants (after any open or close already under way)
  function sync() {
    busy = busy.then(async () => {
      if (failedOnce || !began || wantMic === micOn) return;
      try {
        if (wantMic) await resume();
        else await pause();
      } catch (err) {
        fail(classify(err), (err && err.message) || String(err));
      }
    });
  }

  function begin() {
    if (began) return;
    began = true;
    if (!wantMic) window.voiceCapture.started({ paused: true }); // ready; the mic opens when the host asks
    sync();
  }

  window.voiceCapture.onMic((on) => {
    wantMic = on === true;
    sync();
  });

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
