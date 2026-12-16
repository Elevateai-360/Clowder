/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceCard, missingMic } from "./VoiceSection";
import { dotLabel } from "./ListeningDot";
import { LISTENING_MESSAGE, type VoiceHeard, type VoiceListenSettings, type VoiceListenStatus } from "../lib/voiceListen";

const noop = () => undefined;
function render(
  settings: Partial<VoiceListenSettings>,
  status: VoiceListenStatus,
  heard: VoiceHeard[] = [],
  devices: { id: string; label: string }[] | null = [{ id: "mic1", label: "Headset" }],
): string {
  return renderToStaticMarkup(
    <VoiceCard
      settings={{ enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal", ...settings }}
      status={status}
      heard={heard}
      devices={devices}
      onChange={noop}
      onCancel={noop}
      onRetry={noop}
      onMute={noop}
    />,
  );
}

// off
{
  const html = render({ enabled: false }, { phase: "off", message: "", voiceprint: false });
  assert.ok(html.includes("Listen for &quot;Hey Chief&quot;"), "title");
  assert.ok(
    html.includes("Your Chief listens for &quot;Hey Chief&quot; and does what you ask. Always asks before sending, deleting or paying. Audio never leaves this PC."),
    "description",
  );
  assert.ok(/role="switch"[^>]*aria-checked="false"/.test(html) || /aria-checked="false"[^>]*role="switch"/.test(html), "switch off");
}
// downloading
{
  const html = render({ enabled: true }, { phase: "downloading", message: "Downloading", progress: 0.42, voiceprint: false });
  assert.ok(html.includes("42%"), "percent");
  assert.ok(html.includes("661 MB"), "size");
  assert.ok(html.includes(">Cancel<"), "cancel button");
}
// listening
{
  const html = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false }, [
    { text: "first thing", seconds: 1, followUp: false, at: 1, voice: "unknown", score: null },
    { text: "second thing", seconds: 1, followUp: false, at: 2, voice: "unknown", score: null },
  ]);
  assert.ok(html.includes("first thing") && html.includes("second thing"), "heard shown");
  assert.ok(html.indexOf("second thing") < html.indexOf("first thing"), "newest first");
  assert.ok(html.includes("Try it: say &quot;Hey Chief, what time is it?&quot;"), "try it");
}
// error
{
  const html = render({ enabled: true }, { phase: "error", message: "No microphone found.", voiceprint: false });
  assert.ok(/role="alert"[^>]*>[^<]*No microphone found\./.test(html), "error alert");
}
// muted
{
  const html = render({ enabled: true, muteUntil: -1 }, { phase: "muted", message: "Muted", mutedUntil: -1, voiceprint: false });
  assert.ok(html.includes("Muted until you unmute"), "muted text");
  assert.ok(html.includes(">Unmute<"), "unmute button");
}
// a normal listening status shows no notice line
{
  const html = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false });
  assert.ok(!html.includes(LISTENING_MESSAGE.replace(/"/g, "&quot;")), "no notice when normal");
}
// listening on the default mic because the chosen one is gone (I4)
{
  const html = render({ enabled: true }, { phase: "listening", message: "Your chosen microphone isn't connected; using the default one.", voiceprint: false });
  assert.ok(html.includes("Your chosen microphone isn&#x27;t connected; using the default one."), "fallback notice");
}
// download error offers Try again (I8); other errors don't
{
  const html = render({ enabled: true }, { phase: "error", message: "The download stopped. Check your connection and try again.", retry: "download", voiceprint: false });
  assert.ok(html.includes(">Try again<"), "retry button");
  assert.ok(!render({ enabled: true }, { phase: "error", message: "No microphone found.", voiceprint: false }).includes(">Try again<"), "no retry for mic errors");
}
// saved mic not in the list (I5): shown as not connected, Default still selectable
{
  assert.equal(missingMic({ enabled: true, deviceId: "mic1", deviceLabel: "Headset", muteUntil: 0, strictness: "normal" }, [{ id: "mic1", label: "Headset" }]), null);
  assert.equal(missingMic({ enabled: true, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal" }, []), null);
  assert.deepEqual(missingMic({ enabled: true, deviceId: "gone", deviceLabel: "USB Mic", muteUntil: 0, strictness: "normal" }, [{ id: "mic1", label: "Headset" }]), {
    id: "gone",
    label: "USB Mic (not connected)",
  });
  assert.equal(missingMic({ enabled: true, deviceId: "gone", deviceLabel: "", muteUntil: 0, strictness: "normal" }, [])?.label, "Saved microphone (not connected)");
  const html = render({ enabled: true, deviceId: "gone", deviceLabel: "USB Mic" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false });
  // the custom Select shows the selected option's label on its trigger (it was "Default microphone" before the fix)
  assert.ok(html.includes("USB Mic (not connected)"), "missing mic shown as selected");
  assert.ok(!html.includes("Default microphone"), "not mislabelled as the default");
}
// round 2: nothing is "not connected" before the device list has been read once
{
  assert.equal(missingMic({ enabled: true, deviceId: "gone", deviceLabel: "USB Mic", muteUntil: 0, strictness: "normal" }, null), null);
  const html = render({ enabled: true, deviceId: "gone", deviceLabel: "USB Mic" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false }, [], null);
  assert.ok(!html.includes("(not connected)"), "no not-connected before enumeration");
}
// round 2: a device with no system label is shown as "Microphone N" (the label saved for it is "")
{
  const html = render({ enabled: true, deviceId: "m2" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false }, [], [
    { id: "m1", label: "Headset" },
    { id: "m2", label: "" },
  ]);
  assert.ok(html.includes("Microphone 2"), "placeholder shown for an unlabelled mic");
}
assert.equal(dotLabel(true), "Hey Chief is muted");
assert.equal(dotLabel(false), "Listening for Hey Chief");
// voice check (Plan 5): no voiceprint -> teach it, no strictness; with one -> retrain, delete, strictness (Normal by default)
{
  const none = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false });
  assert.ok(none.includes(">Teach it your voice<"), "teach button");
  assert.ok(none.includes("Anyone in the room can give commands. Teach it your voice so only you can."), "anyone line");
  assert.ok(!none.includes("Voice check"), "no strictness without a voiceprint");
  assert.ok(!none.includes(">Retrain my voice<"), "no retrain");
  const withPrint = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: true });
  assert.ok(withPrint.includes(">Retrain my voice<"), "retrain");
  assert.ok(withPrint.includes(">Delete my voiceprint<"), "delete");
  assert.ok(!withPrint.includes("Anyone in the room"), "no anyone line");
  assert.ok(withPrint.includes("Voice check"), "strictness label");
  for (const o of ["Relaxed", "Normal", "Strict"]) assert.ok(withPrint.includes(">" + o + "<"), o);
  assert.ok(/aria-checked="true"[^>]*>Normal</.test(withPrint), "Normal checked by default");
  assert.ok(withPrint.includes("It&#x27;s a filter, not a lock: a recording or a convincing voice clone can fool it, which is why risky actions still ask."), "filter line");
  const strict = render({ enabled: true, strictness: "strict" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: true });
  assert.ok(/aria-checked="true"[^>]*>Strict</.test(strict), "Strict checked");
}

// measuring (Plan 6): a Heard line shows its voice score; none without one
{
  const html = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: true }, [
    { text: "what time is it", seconds: 2, followUp: false, at: 2, voice: "match", score: 0.82 },
    { text: "short one", seconds: 1, followUp: false, at: 1, voice: "unknown", score: null },
  ]);
  assert.ok(html.includes("match 0.82"), "score shown");
  assert.ok(!html.includes(">unknown<") && !/unknown \d/.test(html), "no label without a score");
}

console.log("voiceSection.check: ok");
