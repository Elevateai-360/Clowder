/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Choice, NaturalVoiceCard, PushToTalkRows, VOICE_CONSENT, VoiceCard, missingMic, onRecordKey } from "./VoiceSection";
import type { NaturalVoiceStatus } from "../lib/naturalVoice";
import { NaturalVoiceDownload, naturalOptions } from "./NaturalVoicePick";
import { dotLabel, voiceControls } from "../lib/voiceControls";
import { DEFAULT_VOICE_SETTINGS, LISTENING_MESSAGE, type VoiceHeard, type VoiceListenSettings, type VoiceListenStatus } from "../lib/voiceListen";

const noop = () => undefined;
function render(
  settings: Partial<VoiceListenSettings>,
  status: VoiceListenStatus,
  heard: VoiceHeard[] = [],
  devices: { id: string; label: string }[] | null = [{ id: "mic1", label: "Headset" }],
  cloudReady = false,
): string {
  return renderToStaticMarkup(
    <VoiceCard
      settings={{ ...DEFAULT_VOICE_SETTINGS, ...settings }}
      status={status}
      heard={heard}
      devices={devices}
      onChange={noop}
      onCancel={noop}
      onRetry={noop}
      onMute={noop}
      cloudReady={cloudReady}
    />,
  );
}

// off
{
  const html = render({ enabled: false }, { phase: "off", message: "", voiceprint: false });
  assert.ok(html.includes("Listen for &quot;Hey Chief&quot;"), "title");
  assert.ok(
    html.includes("This PC listens for &quot;Hey Chief&quot; and transcribes your requests locally."),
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
    { text: "first thing", seconds: 1, followUp: false, at: 1, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
    { text: "second thing", seconds: 1, followUp: false, at: 2, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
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
  assert.equal(missingMic({ ...DEFAULT_VOICE_SETTINGS, deviceId: "mic1", deviceLabel: "Headset" }, [{ id: "mic1", label: "Headset" }]), null);
  assert.equal(missingMic({ ...DEFAULT_VOICE_SETTINGS, deviceId: "", deviceLabel: "" }, []), null);
  assert.deepEqual(missingMic({ ...DEFAULT_VOICE_SETTINGS, deviceId: "gone", deviceLabel: "USB Mic" }, [{ id: "mic1", label: "Headset" }]), {
    id: "gone",
    label: "USB Mic (not connected)",
  });
  assert.equal(missingMic({ ...DEFAULT_VOICE_SETTINGS, deviceId: "gone", deviceLabel: "" }, [])?.label, "Saved microphone (not connected)");
  const html = render({ enabled: true, deviceId: "gone", deviceLabel: "USB Mic" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false });
  // the custom Select shows the selected option's label on its trigger (it was "Default microphone" before the fix)
  assert.ok(html.includes("USB Mic (not connected)"), "missing mic shown as selected");
  assert.ok(!html.includes("Default microphone"), "not mislabelled as the default");
}
// round 2: nothing is "not connected" before the device list has been read once
{
  assert.equal(missingMic({ ...DEFAULT_VOICE_SETTINGS, deviceId: "gone", deviceLabel: "USB Mic" }, null), null);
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
const commands = (phase: VoiceListenStatus["phase"]) =>
  voiceControls({ phase, message: "", voiceprint: false }).actions.map((item) => item.action);
assert.deepEqual(commands("off"), []);
assert.equal(voiceControls({ phase: "push-only", inUse: true, message: "", voiceprint: false }).actions[0]?.action, "stop");
assert.deepEqual(commands("listening"), ["hour", "mute", "off"]);
assert.deepEqual(commands("muted"), ["unmute", "off"]);
assert.deepEqual(commands("push-only"), ["off"]);
assert.deepEqual(commands("error"), ["off"]);
assert.equal(dotLabel(true), "Hey Chief is muted");
assert.equal(dotLabel(false), "Listening for Hey Chief");
assert.equal(dotLabel(false, true), "Hey Chief is in use");
assert.equal(dotLabel(true, true), "Hey Chief is in use"); // muted while a request still runs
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
  for (const o of ["Anyone", "Mostly me", "Only me"]) assert.ok(withPrint.includes(">" + o + "<"), o);
  assert.ok(/aria-checked="true"[^>]*>Mostly me</.test(withPrint), "Mostly me checked by default");
  assert.ok(withPrint.includes("It&#x27;s a filter, not a lock: a recording or a convincing voice clone can fool it, which is why risky actions still ask."), "filter line");
  const strict = render({ enabled: true, strictness: "strict" }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: true });
  assert.ok(/aria-checked="true"[^>]*>Only me</.test(strict), "Only me is the stored strict");
  assert.ok(!withPrint.includes(">Normal<"), "the old name is gone");
}

// measuring (Plan 6): a Heard line shows its voice score; none without one
{
  const html = render({ enabled: true }, { phase: "listening", message: LISTENING_MESSAGE, voiceprint: true }, [
    { text: "what time is it", seconds: 2, followUp: false, at: 2, voice: "match", score: 0.82, endedMs: 1500, wakeConfirmed: true },
    { text: "short one", seconds: 1, followUp: false, at: 1, voice: "unknown", score: null, endedMs: 1500, wakeConfirmed: true },
  ]);
  assert.ok(html.includes("match 0.82"), "score shown");
  assert.ok(!html.includes(">unknown<") && !/unknown \d/.test(html), "no label without a score");
}

// Relaxed or Strict, the pill and the sounds
{
  const ok: VoiceListenStatus = { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false };
  const html = render({ enabled: true }, ok);
  assert.ok(html.includes("When to ask first"), "mode label");
  assert.ok(/aria-checked="true"[^>]*>Relaxed</.test(html) && /aria-checked="false"[^>]*>Strict</.test(html), "Relaxed by default");
  assert.ok(html.includes("Relaxed asks only before paying or deleting. Strict also asks before sending, posting, sharing or changing settings."), "what they ask about");
  assert.ok(!html.includes("repeats your request"), "Strict no longer repeats requests back");
  assert.ok(/aria-checked="true"[^>]*>Strict</.test(render({ enabled: true, repeatBack: "strict" }, ok)), "Strict chosen");
  for (const label of ["Show on screen", "Sounds"]) {
    const sw = (h: string) => h.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";
    assert.ok(sw(html).includes('aria-checked="true"'), `${label} on by default`);
    assert.ok(sw(render({ enabled: true, showPill: false, sounds: false }, ok)).includes('aria-checked="false"'), `${label} off`);
  }
  assert.ok(!html.includes("Last reply started"), "no time before the first one");
  assert.ok(render({ enabled: true }, { ...ok, lastFirstWordMs: 2400 }).includes("Last reply started in 2.4 s"), "last time");
}

// where requests are understood
{
  const listening: VoiceListenStatus = { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false };
  const local = render({ enabled: true }, listening);
  assert.ok(local.includes("Understand requests"));
  assert.ok(local.includes("On this PC") && local.includes("Cloud (Groq)"));
  assert.ok(local.includes("Connect Groq in Settings → AI to use this."), "no Groq: the connect hint");
  assert.match(local, /aria-disabled="true"[^>]*>Cloud \(Groq\)/, "no Groq: Cloud can't be picked");
  const ready = render({ enabled: true }, listening, [], undefined, true);
  assert.ok(ready.includes("Speech is transcribed on this PC. Your agent receives the text."), "on this PC: its hint");
  assert.ok(!/aria-disabled="true"[^>]*>Cloud \(Groq\)/.test(ready), "Groq ready: Cloud can be picked");
  const cloud = render({ enabled: true, recognition: "cloud" }, listening, [], undefined, true);
  assert.ok(cloud.includes("Groq receives your request audio for transcription."));
  assert.ok(!cloud.includes("transcribes your requests locally"));
  assert.ok(cloud.includes("Your request is sent to Groq after &quot;Hey Chief&quot;. Listening for &quot;Hey Chief&quot; stays on this computer."));
  // Cloud picked, then Groq removed: requests are really understood on this PC, so the hint says so
  const gone = render({ enabled: true, recognition: "cloud" }, listening);
  assert.ok(!gone.includes("Your request is sent to Groq"), "no Groq: nothing is sent, so it mustn't say it is");
  assert.ok(gone.includes("Groq isn&#x27;t connected, so requests are understood on this computer for now. Connect Groq in Settings → AI to use the cloud."), "says what really happens");
  assert.ok(!gone.includes("Connect Groq in Settings → AI to use this."), "one hint, not two");
}

// a disabled choice can't be picked; the others can
{
  const picked: string[] = [];
  const el = Choice<"local" | "cloud">({ label: "x", options: { local: "On this PC", cloud: "Cloud (Groq)" }, value: "local", onChange: (v) => picked.push(v), disabled: ["cloud"] });
  const buttons = (el as unknown as { props: { children: { props: { onClick(): void } }[] } }).props.children;
  buttons[1]!.props.onClick();
  assert.equal(picked.length, 0, "disabled");
  buttons[0]!.props.onClick();
  const free = Choice<"local" | "cloud">({ label: "x", options: { local: "On this PC", cloud: "Cloud (Groq)" }, value: "local", onChange: (v) => picked.push(v) });
  (free as unknown as { props: { children: { props: { onClick(): void } }[] } }).props.children[1]!.props.onClick();
  assert.deepEqual(picked, ["local", "cloud"]);
}

// the ways in: "Hey Chief", push-to-talk with its shortcut, and saying what it's doing (reach)
{
  const ok: VoiceListenStatus = { phase: "listening", message: LISTENING_MESSAGE, voiceprint: false };
  const html = render({ enabled: true }, ok);
  const sw = (h: string, label: string) => h.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";
  assert.ok(sw(html, "Hey Chief").includes('aria-checked="true"'), "Hey Chief on by default");
  assert.ok(sw(html, "Push-to-talk").includes('aria-checked="false"'), "push-to-talk off by default");
  assert.ok(sw(html, "Say what it&#x27;s doing").includes('aria-checked="true"'), "say what it's doing on by default");
  assert.ok(sw(html, "Talk over Chief").includes('aria-checked="true"'), "talk over Chief on by default");
  assert.ok(sw(html, "Start thinking while I talk").includes('aria-checked="true"'), "head start on by default");
  assert.ok(html.includes("The Chief starts on your request at a pause, and waits for you to finish before it does anything. May use a little more of your AI allowance."), "head start description");
  assert.ok(html.indexOf('aria-label="Talk over Chief"') < html.indexOf('aria-label="Start thinking while I talk"'), "right under Talk over Chief");
  assert.ok(html.includes("Ctrl+Alt+Space") && html.includes(">Change<"), "the shortcut and Change");
  assert.ok(html.indexOf('aria-label="Hey Chief"') < html.indexOf("When to ask first"), "above Relaxed/Strict");
  assert.ok(render({ enabled: true, pushToTalk: true, pushToTalkKeys: "Alt+F9" }, ok).includes("Alt+F9"), "the chosen shortcut");
  const err = "Another app is using Ctrl+Alt+Space. Pick a different shortcut.";
  assert.ok(render({ enabled: true, pushToTalk: true }, { ...ok, pushError: err }).includes(err), "registration failed");
  assert.ok(render({ enabled: true, pushToTalk: true }, { ...ok, holdUnavailable: true }).includes("Hold isn&#x27;t available; tap to talk."), "no release helper");
  const off = render({ enabled: false }, { phase: "off", message: "", voiceprint: false });
  for (const label of ["Hey Chief", "Push-to-talk", "Say what it&#x27;s doing", "Talk over Chief", "Start thinking while I talk"]) assert.equal(sw(off, label), "", `${label} hidden while off`);
  const idle = render({ enabled: true, wakeWord: false }, { phase: "idle", message: "Voice is on, but nothing starts it", voiceprint: false });
  assert.ok(idle.includes("Voice is on, but nothing starts it") && idle.includes("Turn on &quot;Hey Chief&quot; or Push-to-talk below."), "idle points at the toggles");
  assert.ok(render({ enabled: true, wakeWord: false, pushToTalk: true }, { phase: "push-only", message: "Push-to-talk only", voiceprint: false }).includes("Push-to-talk only"));

  // the toggles say what changed
  const patches: object[] = [];
  const rows = PushToTalkRows({ settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true }, status: ok, onChange: (p) => patches.push(p), recording: false, keysProblem: "", onRecord: noop });
  const find = (node: unknown, label: string): { onChange(v: boolean): void } | null => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const f = find(n, label);
        if (f) return f;
      }
      return null;
    }
    // a switch row (title) or a bare switch (label); rows aren't expanded without rendering
    const props = (node as { props?: { label?: string; title?: string; onChange?: (v: boolean) => void; children?: unknown } }).props;
    if ((props?.label ?? props?.title) === label && props?.onChange) return props as { onChange(v: boolean): void };
    return find(props?.children, label);
  };
  find(rows, "Push-to-talk")!.onChange(true);
  find(rows, "Hey Chief")!.onChange(false);
  find(rows, "Say what it's doing")!.onChange(false);
  find(rows, "Talk over Chief")!.onChange(false);
  find(rows, "Start thinking while I talk")!.onChange(false);
  assert.deepEqual(patches, [{ pushToTalk: true }, { wakeWord: false }, { sayProgress: false }, { talkOver: false }, { headStart: false }]);

  // Change: the next combination pressed becomes the shortcut; a refused one says why and sends nothing; Esc cancels
  const key = (k: Partial<Parameters<typeof onRecordKey>[0]>) => ({ key: "", code: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...k });
  const got: string[] = [];
  const act = { send: (a: string) => got.push("send " + a), problem: (m: string) => got.push("problem " + m), cancel: () => got.push("cancel") };
  onRecordKey(key({ key: "Control", code: "ControlLeft", ctrlKey: true }), act);
  assert.equal(got.length, 0, "a modifier alone: still waiting");
  onRecordKey(key({ key: "k", code: "KeyK", ctrlKey: true, altKey: true }), act);
  assert.deepEqual(got, ["send Control+Alt+K"]);
  onRecordKey(key({ key: "Dead", code: "Digit5", altKey: true, shiftKey: true }), act);
  assert.equal(got.at(-1), "send Alt+Shift+5", "the key's place, not the character it types");
  onRecordKey(key({ key: "m", code: "KeyM", ctrlKey: true, altKey: true }), act);
  assert.equal(got.at(-1), 'problem Ctrl+Alt+M already mutes "Hey Chief".');
  onRecordKey(key({ key: "k", code: "KeyK" }), act);
  assert.equal(got.at(-1), "problem Use Ctrl or Alt with one other key.");
  onRecordKey(key({ key: "Escape", code: "Escape" }), act);
  assert.equal(got.at(-1), "cancel");
  assert.equal(got.filter((g) => g.startsWith("send")).length, 2, "refused ones send nothing");
  // the risk judge switch says which fast model it uses, or what to add
  const judged = renderToStaticMarkup(<PushToTalkRows settings={{ ...DEFAULT_VOICE_SETTINGS, enabled: true }} status={ok} onChange={noop} recording={false} keysProblem="" onRecord={noop} judgeLabel="Groq · openai/gpt-oss-20b" />);
  assert.ok(sw(judged, "Check unclear steps with a fast model").includes('aria-checked="true"'), "on by default");
  assert.ok(judged.includes("Uses Groq · openai/gpt-oss-20b. Only for Enter, typed lines and unnamed buttons. Relaxed asks if one looks like paying or deleting; Strict asks if anything is unsure."));
  const unjudged = renderToStaticMarkup(<PushToTalkRows settings={{ ...DEFAULT_VOICE_SETTINGS, enabled: true }} status={ok} onChange={noop} recording={false} keysProblem="" onRecord={noop} judgeLabel="" />);
  assert.ok(unjudged.includes("Add a Groq, DeepSeek, OpenAI, Google or Anthropic key to use this."));
  const judgePatches: object[] = [];
  find(PushToTalkRows({ settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true }, status: ok, onChange: (p) => judgePatches.push(p), recording: false, keysProblem: "", onRecord: noop, judgeLabel: "" }), "Check unclear steps with a fast model")!.onChange(false);
  assert.deepEqual(judgePatches, [{ riskJudge: false }]);
  const rec = renderToStaticMarkup(<PushToTalkRows settings={{ ...DEFAULT_VOICE_SETTINGS, enabled: true }} status={ok} onChange={noop} recording keysProblem="Use Ctrl or Alt with one other key." onRecord={noop} />);
  assert.ok(rec.includes("Press the new shortcut. Esc cancels."), "recording");
  assert.ok(rec.includes("Use Ctrl or Alt with one other key."), "why it was refused");
}

// the consent line says when the mic is on
{
  assert.ok(!VOICE_CONSENT.includes("The microphone stays on while this is on."));
  assert.equal(VOICE_CONSENT, 'The microphone is on while "Hey Chief" is on, and otherwise only while you hold the push-to-talk shortcut. Audio isn\'t kept. The first time, it downloads the speech model (661 MB, once).');
}

console.log("voiceSection.check: ok");

// Natural voice row
{
  const nat = (status: NaturalVoiceStatus) => renderToStaticMarkup(<NaturalVoiceCard status={status} onDownload={noop} onCancel={noop} onRemove={noop} />);
  const missing = nat({ state: "missing" });
  assert.ok(missing.includes("Natural voice"), "title");
  assert.ok(missing.includes("Speak with a natural voice made on this computer. Free and private; a one-time 145 MB download."), "hint");
  assert.ok(missing.includes(">Download<"), "download button");
  assert.ok(missing.includes("Uses Supertonic 3 by Supertone"), "credit");
  assert.ok(missing.includes("https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE"), "licence link");
  const down = nat({ state: "downloading", fraction: 0.4 });
  assert.ok(down.includes("40%") && down.includes(">Cancel<"), "progress and cancel");
  assert.ok(!down.includes(">Download<"));
  const ready = nat({ state: "ready" });
  assert.ok(ready.includes(">Remove<") && !ready.includes(">Download<"), "remove when ready");
  const failed = nat({ state: "failed", message: "No internet connection." });
  assert.ok(failed.includes("No internet connection.") && failed.includes(">Try again<"), "failed + try again");
}

// each agent's voice list: the natural group only where the natural voice exists (the Windows desktop app)
{
  const g = globalThis as Record<string, unknown>;
  const list = () => renderToStaticMarkup(<select>{naturalOptions()}</select>);
  const dl = (voice: string) => renderToStaticMarkup(<NaturalVoiceDownload voice={voice} />);
  assert.ok(!list().includes("Natural"), "no natural voices without the desktop app");
  assert.equal(dl("natural:4"), "");
  g.window = { desktop: { naturalVoice: { get: () => new Promise(() => undefined), onStatus: () => () => undefined, download: () => Promise.resolve() } } };
  const html = list();
  assert.ok(html.includes("Natural (on this computer)"), "group heading");
  assert.ok(html.includes('value="natural:1"') && html.includes("Natural voice 10"), "ten natural voices");
  assert.ok(html.indexOf("Natural (on this computer)") < html.indexOf("Natural voice 1"), "heading first");
  assert.ok(dl("natural:4").includes(">Download<"), "picked before the download: Download in place");
  assert.equal(dl("Microsoft Zira"), "", "nothing for a Windows voice");
  delete g.window;
}
