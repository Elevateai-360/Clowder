import { useEffect, useRef, useState } from "react";
import { ENROLL_SECONDS, ENROLL_SENTENCES, heardScoreLabel, type Strictness } from "../lib/voiceCheck";
import { NATURAL_MB, type NaturalVoiceStatus } from "../lib/naturalVoice";
import { useNaturalVoiceStatus } from "./NaturalVoicePick";
import { DEFAULT_VOICE_SETTINGS, LISTENING_MESSAGE, PARAKEET_MB, type Recognition, type RepeatBack, type VoiceHeard, type VoiceListenSettings, type VoiceListenStatus } from "../lib/voiceListen";
import { Switch } from "./Sheet";
import { Select } from "./Select";
import { keysLabel, pushKeysProblem } from "../lib/pushToTalk";

const CONFIRMED_KEY = "clowder.voiceListenConfirmed";
const FIELD = "h-8 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]";
const BTN = "h-7 rounded-full bg-white/[0.07] px-3 text-[11.5px] text-ink transition-colors duration-150 hover:bg-white/[0.12]";

function wasConfirmed(): boolean {
  try {
    return localStorage.getItem(CONFIRMED_KEY) === "1";
  } catch {
    return false;
  }
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The main switch's consent line. */
export const VOICE_CONSENT = `The microphone is on while "Hey Chief" is on, and otherwise only while you hold the push-to-talk shortcut. Audio isn't kept. The first time, it downloads the speech model (${PARAKEET_MB} MB, once).`;

export type KeyLike = { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };

/**
 * Change shortcut: one key press while recording. A modifier alone keeps waiting; Esc cancels; otherwise the
 * combination is sent as an Electron accelerator, or refused with the reason.
 */
export function onRecordKey(e: KeyLike, act: { send(accel: string): void; problem(message: string): void; cancel(): void }): void {
  if (e.key === "Escape") return act.cancel();
  if (["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"].includes(e.key)) return;
  // the key's place on the keyboard, not the character it types (Alt+Shift+5 types nothing useful)
  const name =
    /^Key([A-Z])$/.exec(e.code)?.[1] ??
    /^Digit([0-9])$/.exec(e.code)?.[1] ??
    (e.code === "Space" || /^F([1-9]|1[0-9]|2[0-4])$/.test(e.code) ? e.code : e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const accel = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super", name].filter(Boolean).join("+");
  const problem = pushKeysProblem(accel);
  if (problem) act.problem(problem);
  else act.send(accel);
}

/** A setting with its title, a line under it, and a switch. */
function SwitchRow({ title, hint, checked, onChange, children }: { title: string; hint: string; checked: boolean; onChange(next: boolean): void; children?: React.ReactNode }) {
  return (
    <div className="px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] text-ink">{title}</p>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">{hint}</p>
        </div>
        <Switch label={title} checked={checked} onChange={onChange} />
      </div>
      {children}
    </div>
  );
}

/** The ways to start a request, and whether the Chief says what it's doing while agents work. No hooks: the card keeps the recording state. */
export function PushToTalkRows({
  settings,
  status,
  onChange,
  recording,
  keysProblem,
  onRecord,
  judgeLabel = "",
}: {
  settings: VoiceListenSettings;
  status: VoiceListenStatus;
  onChange(patch: Partial<VoiceListenSettings>): void;
  /** Change was pressed: the next key combination becomes the shortcut */
  recording: boolean;
  /** why the last combination pressed can't be used */
  keysProblem: string;
  onRecord(on: boolean): void;
  /** the fast model the risk judge would use ("Groq · openai/gpt-oss-20b"), "" when there is none */
  judgeLabel?: string;
}) {
  const keys = keysLabel(settings.pushToTalkKeys);
  return (
    <>
      <SwitchRow title="Hey Chief" hint='Say "Hey Chief" to start a request.' checked={settings.wakeWord} onChange={(wakeWord) => onChange({ wakeWord })} />
      <SwitchRow title="Push-to-talk" hint={`Hold ${keys} in any app and speak, or tap it and speak.`} checked={settings.pushToTalk} onChange={(pushToTalk) => onChange({ pushToTalk })}>
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className="text-[11.5px] text-ink-tertiary">
            Shortcut <kbd className="ml-1 rounded-[6px] bg-white/[0.07] px-1.5 py-0.5 font-sans text-[11.5px] text-ink">{keys}</kbd>
          </p>
          <button type="button" onClick={() => onRecord(!recording)} className={BTN}>
            {recording ? "Cancel" : "Change"}
          </button>
        </div>
        {recording && (
          <p className="mt-1.5 text-[11.5px] leading-4 text-ink-secondary" aria-live="polite">
            Press the new shortcut. Esc cancels.
          </p>
        )}
        {keysProblem && (
          <p role="alert" className="mt-1 text-[11.5px] leading-4 text-[#ef4444]">
            {keysProblem}
          </p>
        )}
        {settings.pushToTalk && status.pushError && (
          <p role="alert" className="mt-1.5 text-[11.5px] leading-4 text-[#ef4444]">
            {status.pushError}
          </p>
        )}
        {settings.pushToTalk && !status.pushError && status.holdUnavailable && <p className="mt-1.5 text-[11.5px] leading-4 text-ink-tertiary">Hold isn&apos;t available; tap to talk.</p>}
      </SwitchRow>
      <SwitchRow
        title="Say what it's doing"
        hint="While agents work, your Chief now and then says which step it's on."
        checked={settings.sayProgress}
        onChange={(sayProgress) => onChange({ sayProgress })}
      />
      <SwitchRow
        title="Talk over Chief"
        hint="Start talking while your Chief speaks and it stops to listen. Say “wait” or “actually…” while it works to change course. Works best with headphones."
        checked={settings.talkOver}
        onChange={(talkOver) => onChange({ talkOver })}
      />
      <SwitchRow
        title="Start thinking while I talk"
        hint="The Chief starts on your request at a pause, and waits for you to finish before it does anything. May use a little more of your AI allowance."
        checked={settings.headStart}
        onChange={(headStart) => onChange({ headStart })}
      />
      <SwitchRow
        title="Check unclear steps with a fast model"
        hint={
          judgeLabel
            ? `Uses ${judgeLabel}. Only for Enter, typed lines and unnamed buttons. Relaxed asks if one looks like paying or deleting; Strict asks if anything is unsure.`
            : "Add a Groq, DeepSeek, OpenAI, Google or Anthropic key to use this."
        }
        checked={settings.riskJudge}
        onChange={(riskJudge) => onChange({ riskJudge })}
      />
    </>
  );
}

function statusLine(status: VoiceListenStatus): string {
  if (status.phase === "muted") {
    const until = status.mutedUntil ?? 0;
    return until === -1 || until === 0 ? "Muted until you unmute" : `Muted until ${clock(until)}`;
  }
  if (status.phase === "listening") return "Listening";
  return status.message;
}

/**
 * The saved mic, when it isn't in this page's device list, so the select can show it and still switch back to Default.
 * `devices` is null until the list has been read once (nothing is "not connected" before then).
 */
export function missingMic(settings: VoiceListenSettings, devices: { id: string; label: string }[] | null): { id: string; label: string } | null {
  if (!devices || !settings.deviceId || devices.some((d) => d.id === settings.deviceId)) return null;
  return { id: settings.deviceId, label: `${settings.deviceLabel || "Saved microphone"} (not connected)` };
}

/** The percentage ticks in with a short fade (transitions.dev subtle number change); off under reduced motion. */
function Percent({ value }: { value: number }) {
  return (
    <span key={value} className="inline-block tabular-nums animate-[fade-in_150ms_ease-out] motion-reduce:animate-none">
      {value}%
    </span>
  );
}

type EnrollResult = { ok: true; seconds: number } | { ok: false; message: string };
export interface VoiceprintActions {
  enroll(): Promise<EnrollResult>;
  finish(): void;
  cancel(): void;
  remove(): void;
}
const NO_ACTIONS: VoiceprintActions = {
  enroll: async () => ({ ok: false, message: "Only in the desktop app." }),
  finish: () => undefined,
  cancel: () => undefined,
  remove: () => undefined,
};
const STRICTNESS_LABEL: Record<Strictness, string> = { relaxed: "Anyone", normal: "Mostly me", strict: "Only me" };
const REPEAT_BACK_LABEL: Record<RepeatBack, string> = { relaxed: "Relaxed", strict: "Strict" };
const RECOGNITION_LABEL: Record<Recognition, string> = { local: "On this PC", cloud: "Cloud (Groq)" };
const RECOGNITION_HINT: Record<Recognition, string> = {
  local: "Speech is transcribed on this PC. Your agent receives the text.",
  cloud: 'Your request is sent to Groq after "Hey Chief". Listening for "Hey Chief" stays on this computer.',
};

/** A few options side by side, one chosen; `disabled` ones show but can't be picked. */
export function Choice<T extends string>({ label, options, value, onChange, disabled = [] }: { label: string; options: Record<T, string>; value: T; onChange(v: T): void; disabled?: T[] }) {
  return (
    <div className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-sunken p-0.5" role="radiogroup" aria-label={label}>
      {(Object.keys(options) as T[]).map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          aria-disabled={disabled.includes(o) || undefined}
          onClick={() => !disabled.includes(o) && onChange(o)}
          className={`h-6 rounded-full px-2.5 text-[11.5px] transition-colors duration-150 ${value === o ? "bg-white/[0.1] text-ink" : disabled.includes(o) ? "cursor-not-allowed text-ink-tertiary opacity-50" : "text-ink-tertiary hover:text-ink"}`}
        >
          {options[o]}
        </button>
      ))}
    </div>
  );
}

/** The voice check: teach it your voice (read the sentences for up to 40 s), retrain, delete, and how strict it is. */
function VoiceCheck({
  hasPrint,
  listening,
  strictness,
  actions,
  onStrictness,
}: {
  hasPrint: boolean;
  listening: boolean;
  strictness: Strictness;
  actions: VoiceprintActions;
  onStrictness(s: Strictness): void;
}) {
  const [step, setStep] = useState<"idle" | "ready" | "recording" | "confirm-delete">("idle");
  const [left, setLeft] = useState(ENROLL_SECONDS);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const recording = useRef(false);
  const act = useRef(actions);
  act.current = actions;

  // closing Settings mid-recording throws the recording away
  useEffect(
    () => () => {
      if (recording.current) act.current.cancel();
    },
    [],
  );
  useEffect(() => {
    if (step !== "recording") return;
    const started = Date.now();
    const timer = setInterval(() => setLeft(Math.max(0, ENROLL_SECONDS - Math.floor((Date.now() - started) / 1000))), 250);
    return () => clearInterval(timer);
  }, [step]);

  const start = () => {
    setResult(null);
    setLeft(ENROLL_SECONDS);
    setStep("recording");
    recording.current = true;
    void actions
      .enroll()
      .catch((): EnrollResult => ({ ok: false, message: "Voice training stopped. Try again." }))
      .then((r) => {
        recording.current = false;
        setStep("idle");
        setResult(r.ok ? { ok: true, text: `Saved your voiceprint from ${Math.round(r.seconds)} s of speech (numbers only, no audio).` } : { ok: false, text: r.message });
      });
  };

  return (
    <div className="px-3.5 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-ink">Your voice</p>
        {step === "idle" && (
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={() => setStep("ready")} disabled={!listening} className={`${BTN} disabled:opacity-40`}>
              {hasPrint ? "Retrain my voice" : "Teach it your voice"}
            </button>
            {hasPrint && (
              <button type="button" onClick={() => setStep("confirm-delete")} className={BTN}>
                Delete my voiceprint
              </button>
            )}
          </div>
        )}
      </div>
      {!hasPrint && step === "idle" && (
        <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">Anyone in the room can give commands. Teach it your voice so only you can.</p>
      )}
      {result && step === "idle" && (
        <p role={result.ok ? undefined : "alert"} className={`mt-1 text-[11.5px] leading-4 ${result.ok ? "text-ink-secondary" : "text-[#ef4444]"}`}>
          {result.text}
        </p>
      )}

      {(step === "ready" || step === "recording") && (
        <div className="mt-2">
          <p className="text-[11.5px] leading-4 text-ink-tertiary">
            {step === "ready" ? "Press Start, then read these out loud in your normal voice:" : "Listening. Read these out loud in your normal voice:"}
          </p>
          <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[12px] leading-[18px] text-ink-secondary">
            {ENROLL_SENTENCES.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <div className="mt-2.5 flex items-center gap-2">
            {step === "ready" ? (
              <>
                <button type="button" onClick={start} className="h-7 rounded-full bg-accent px-3 text-[11.5px] font-medium text-accent-ink transition-opacity hover:opacity-90">
                  Start
                </button>
                <button type="button" onClick={() => setStep("idle")} className={BTN}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => actions.finish()} className={BTN}>
                  Stop
                </button>
                <span className="text-[11.5px] tabular-nums text-ink-tertiary" aria-live="off">
                  {left} s left
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {step === "confirm-delete" && (
        <div className="mt-2">
          <p className="text-[12.5px] leading-[18px] text-ink-secondary">Delete your voiceprint? Anyone in the room will be able to give commands.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => {
                actions.remove();
                setResult(null);
                setStep("idle");
              }}
              className="h-7 rounded-full bg-[#ef4444]/90 px-3 text-[11.5px] font-medium text-white transition-opacity hover:opacity-90"
            >
              Delete
            </button>
            <button type="button" onClick={() => setStep("idle")} className={BTN}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {hasPrint && step === "idle" && (
        <div className="mt-3">
          <p className="text-[12.5px] font-medium text-ink">Voice check</p>
          <Choice label="Voice check" options={STRICTNESS_LABEL} value={strictness} onChange={onStrictness} />
          <p className="mt-1.5 text-[11.5px] leading-4 text-ink-tertiary">
            It&apos;s a filter, not a lock: a recording or a convincing voice clone can fool it, which is why risky actions still ask.
          </p>
        </div>
      )}
    </div>
  );
}

export function VoiceCard({
  settings,
  status,
  heard,
  devices,
  onChange,
  onCancel,
  onRetry,
  onMute,
  voiceprint = NO_ACTIONS,
  cloudReady = false,
  judgeLabel = "",
}: {
  settings: VoiceListenSettings;
  status: VoiceListenStatus;
  heard: VoiceHeard[];
  /** label is "" when the system gives none; null until the list has been read once */
  devices: { id: string; label: string }[] | null;
  onChange(patch: Partial<VoiceListenSettings>): void;
  onCancel(): void;
  onRetry(): void;
  onMute(m: number | "forever" | "unmute"): void;
  voiceprint?: VoiceprintActions;
  /** a Groq account is connected and on, so cloud recognition can be chosen */
  cloudReady?: boolean;
  judgeLabel?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [recording, setRecording] = useState(false);
  const [keysProblem, setKeysProblem] = useState("");
  const on = settings.enabled;
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onRecordKey(e, {
        send: (accel) => {
          setRecording(false);
          setKeysProblem("");
          onChange({ pushToTalkKeys: accel });
        },
        problem: setKeysProblem,
        cancel: () => {
          setRecording(false);
          setKeysProblem("");
        },
      });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, onChange]);
  const flip = (next: boolean) => {
    if (next && !wasConfirmed()) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    onChange({ enabled: next });
  };
  const accept = () => {
    try {
      localStorage.setItem(CONFIRMED_KEY, "1");
    } catch {
      /* private mode: ask again next time */
    }
    setConfirming(false);
    onChange({ enabled: true });
  };
  const pct = Math.round(Math.min(1, Math.max(0, status.progress ?? 0)) * 100);
  const recent = [...heard].sort((a, b) => b.at - a.at).slice(0, 5);
  const muted = status.phase === "muted";
  const busy = status.phase === "downloading" || status.phase === "starting";
  const missing = missingMic(settings, devices);
  const notice = status.phase === "listening" && status.message !== LISTENING_MESSAGE ? status.message : "";

  return (
    <div className="divide-y divide-white/[0.05] overflow-hidden rounded-[12px] bg-card ring-1 ring-white/[0.05]">
      <div className="flex items-center justify-between gap-4 px-3.5 py-3">
        <div className="min-w-0">
          <p className="text-[13px] text-ink">Listen for &quot;Hey Chief&quot;</p>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">
            {settings.recognition === "cloud" && cloudReady
              ? 'This PC listens for "Hey Chief". Groq receives your request audio for transcription.'
              : 'This PC listens for "Hey Chief" and transcribes your requests locally.'}
          </p>
        </div>
        <div className="shrink-0">
          <Switch label={`Listen for "Hey Chief"`} checked={on || confirming} onChange={flip} />
        </div>
      </div>

      {confirming && (
        <div className="origin-top animate-pop-in px-3.5 py-3">
          <p className="text-[12.5px] leading-[18px] text-ink-secondary">
            {VOICE_CONSENT}
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={accept} className="h-7 rounded-full bg-accent px-3 text-[11.5px] font-medium text-accent-ink transition-opacity hover:opacity-90">
              Turn on
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={BTN}>
              Not now
            </button>
          </div>
        </div>
      )}

      {on && !confirming && (
        <>
          <div className="px-3.5 py-3">
            {status.phase === "error" ? (
              <div className="flex items-center justify-between gap-3">
                <p role="alert" className="text-[12.5px] leading-[18px] text-[#ef4444]">
                  {status.message}
                </p>
                {status.retry === "download" && (
                  <button type="button" onClick={onRetry} className={`${BTN} shrink-0`}>
                    Try again
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="text-[12.5px] text-ink-secondary" aria-live="polite">
                  <span className={`mr-1.5 inline-block size-1.5 rounded-full align-middle ${status.phase === "listening" ? "bg-[#ef4444]" : "bg-white/30"}`} />
                  {statusLine(status)}
                </p>
                {muted && (
                  <button type="button" onClick={() => onMute("unmute")} className={BTN}>
                    Unmute
                  </button>
                )}
              </div>
            )}
            {status.phase === "downloading" && (
              <div className="mt-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-ink-tertiary">
                  <span>
                    Downloading the speech model ({PARAKEET_MB} MB)
                  </span>
                  <Percent value={pct} />
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.08]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                  <div className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: `${pct}%` }} />
                </div>
                <button type="button" onClick={onCancel} className={`${BTN} mt-2.5`}>
                  Cancel
                </button>
              </div>
            )}
            {notice && <p className="mt-1 text-[11.5px] leading-4 text-ink-tertiary">{notice}</p>}
            {status.phase === "listening" && (
              <p className="mt-1 text-[11.5px] leading-4 text-ink-tertiary">Try it: say &quot;Hey Chief, what time is it?&quot;</p>
            )}
            {status.phase === "idle" && <p className="mt-1 text-[11.5px] leading-4 text-ink-tertiary">Turn on &quot;Hey Chief&quot; or Push-to-talk below.</p>}
            {status.phase === "listening" && status.lastFirstWordMs !== undefined && (
              <p className="mt-1 text-[11.5px] leading-4 tabular-nums text-ink-tertiary">Last reply started in {(status.lastFirstWordMs / 1000).toFixed(1)} s</p>
            )}
          </div>

          <PushToTalkRows
            settings={settings}
            status={status}
            onChange={onChange}
            recording={recording}
            keysProblem={keysProblem}
            onRecord={(r) => {
              setRecording(r);
              setKeysProblem("");
            }}
            judgeLabel={judgeLabel}
          />

          <div className="px-3.5 py-3">
            <p className="text-[13px] text-ink">When to ask first</p>
            <Choice label="When to ask first" options={REPEAT_BACK_LABEL} value={settings.repeatBack} onChange={(repeatBack) => onChange({ repeatBack })} />
            <p className="mt-1.5 text-[11.5px] leading-4 text-ink-tertiary">Relaxed asks only before paying or deleting. Strict also asks before sending, posting, sharing or changing settings.</p>
          </div>

          <div className="px-3.5 py-3">
            <p className="text-[13px] text-ink">Understand requests</p>
            <Choice
              label="Understand requests"
              options={RECOGNITION_LABEL}
              value={settings.recognition}
              onChange={(recognition) => onChange({ recognition })}
              disabled={cloudReady ? [] : ["cloud"]}
            />
            {settings.recognition === "cloud" && !cloudReady ? (
              // Cloud picked, then Groq removed: requests really are understood on this PC
              <p className="mt-1.5 text-[11.5px] leading-4 text-ink-tertiary">Groq isn't connected, so requests are understood on this computer for now. Connect Groq in Settings → AI to use the cloud.</p>
            ) : (
              <>
                <p className="mt-1.5 text-[11.5px] leading-4 text-ink-tertiary">{RECOGNITION_HINT[settings.recognition]}</p>
                {!cloudReady && <p className="text-[11.5px] leading-4 text-ink-tertiary">Connect Groq in Settings → AI to use this.</p>}
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-[13px] text-ink">Show on screen</p>
              <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">A small pill at the bottom of the screen while your Chief listens, works or speaks.</p>
            </div>
            <Switch label="Show on screen" checked={settings.showPill} onChange={(showPill) => onChange({ showPill })} />
          </div>

          <div className="flex items-center justify-between gap-4 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-[13px] text-ink">Sounds</p>
              <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">A soft chime when it hears &quot;Hey Chief&quot; and when it&apos;s your turn.</p>
            </div>
            <Switch label="Sounds" checked={settings.sounds} onChange={(sounds) => onChange({ sounds })} />
          </div>

          <div className="flex items-center justify-between gap-4 px-3.5 py-3">
            <p className="text-[13px] text-ink">Microphone</p>
            <Select
              value={settings.deviceId}
              onChange={(e) => {
                const id = e.target.value;
                // only a real label is saved: the "Microphone N" placeholder wouldn't match anything in the mic window
                const label = id ? (devices?.find((d) => d.id === id)?.label ?? settings.deviceLabel) : "";
                onChange({ deviceId: id, deviceLabel: label });
              }}
              aria-label="Microphone"
              disabled={busy}
              className={FIELD}
            >
              <option value="">Default microphone</option>
              {missing && <option value={missing.id}>{missing.label}</option>}
              {(devices ?? []).map((d, i) => (
                <option key={d.id} value={d.id}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </Select>
          </div>

          {!muted && status.phase === "listening" && (
            <div className="flex items-center justify-between gap-4 px-3.5 py-3">
              <p className="text-[13px] text-ink">Mute</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => onMute(60)} className={BTN}>
                  1 hour
                </button>
                <button type="button" onClick={() => onMute("forever")} className={BTN}>
                  Until I unmute
                </button>
              </div>
            </div>
          )}

          {status.phase !== "error" && status.phase !== "downloading" && status.phase !== "needs-models" && (
            <VoiceCheck
              hasPrint={status.voiceprint}
              listening={status.phase === "listening"}
              strictness={settings.strictness}
              actions={voiceprint}
              onStrictness={(s) => onChange({ strictness: s })}
            />
          )}

          {recent.length > 0 && (
            <div className="px-3.5 py-3">
              <p className="text-[13px] text-ink">Heard</p>
              <ul className="mt-1.5 space-y-1">
                {recent.map((h, i) => (
                  <li key={`${h.at}-${i}`} className="break-words text-[12px] leading-[18px] text-ink-secondary">
                    {h.text}
                    {heardScoreLabel(h.voice, h.score) && <span className="ml-1.5 text-[11.5px] tabular-nums text-ink-tertiary">{heardScoreLabel(h.voice, h.score)}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const SUPERTONIC_LICENCE = "https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE";

/** Settings → Voice: the natural voice (Supertonic 3, made on this computer). Download → progress → Remove. */
export function NaturalVoiceCard({
  status,
  onDownload,
  onCancel,
  onRemove,
}: {
  status: NaturalVoiceStatus;
  onDownload(): void;
  onCancel(): void;
  onRemove(): void;
}) {
  const pct = status.state === "downloading" ? Math.round(Math.min(1, Math.max(0, status.fraction)) * 100) : 0;
  return (
    <div className="mt-3 overflow-hidden rounded-[12px] bg-card px-3.5 py-3 ring-1 ring-white/[0.05]">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] text-ink">Natural voice</p>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-tertiary">
            {status.state === "ready"
              ? "Downloaded. Pick a natural voice for any agent; your Chief uses Natural voice 4."
              : `Speak with a natural voice made on this computer. Free and private; a one-time ${NATURAL_MB} MB download.`}
          </p>
        </div>
        <div className="shrink-0">
          {status.state === "missing" && (
            <button type="button" onClick={onDownload} className={BTN}>
              Download
            </button>
          )}
          {status.state === "ready" && (
            <button type="button" onClick={onRemove} className={BTN}>
              Remove
            </button>
          )}
        </div>
      </div>
      {status.state === "downloading" && (
        <div className="mt-2.5">
          <div className="flex items-center justify-between text-[11.5px] text-ink-tertiary">
            <span>Downloading the natural voice ({NATURAL_MB} MB)</span>
            <Percent value={pct} />
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.08]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: `${pct}%` }} />
          </div>
          <button type="button" onClick={onCancel} className={`${BTN} mt-2.5`}>
            Cancel
          </button>
        </div>
      )}
      {status.state === "failed" && (
        <div className="mt-2.5 flex items-center justify-between gap-3">
          <p role="alert" className="text-[12.5px] leading-[18px] text-[#ef4444]">
            {status.message}
          </p>
          <button type="button" onClick={onDownload} className={`${BTN} shrink-0`}>
            Try again
          </button>
        </div>
      )}
      <p className="mt-2 text-[11px] leading-4 text-ink-tertiary">
        Uses Supertonic 3 by Supertone (
        <a href={SUPERTONIC_LICENCE} target="_blank" rel="noreferrer" className="text-accent hover:underline">
          licence
        </a>
        ).
      </p>
    </div>
  );
}

/** Settings → Voice: the natural voice row, following the download live. */
function NaturalVoiceRow() {
  const api = typeof window === "undefined" ? undefined : window.desktop?.naturalVoice;
  const status = useNaturalVoiceStatus();
  if (!api || !status) return null;
  return (
    <NaturalVoiceCard
      status={status}
      onDownload={() => void api.download()}
      onCancel={() => void api.cancel()}
      onRemove={() => void api.remove()}
    />
  );
}

/** `cloudReady`: a Groq account is connected and on (read by the settings panel, which has the app state). */
export function VoiceSection({ cloudReady = false, judgeLabel = "" }: { cloudReady?: boolean; judgeLabel?: string }) {
  const api = typeof window === "undefined" ? undefined : window.desktop?.voiceListen;
  const [settings, setSettings] = useState<VoiceListenSettings | null>(null);
  const [status, setStatus] = useState<VoiceListenStatus>({ phase: "off", message: "", voiceprint: false });
  const [heard, setHeard] = useState<VoiceHeard[]>([]);
  const [devices, setDevices] = useState<{ id: string; label: string }[] | null>(null);
  const live = useRef(true);
  const resync = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    live.current = true;
    if (!api) return;
    let lastPhase = "";
    const sync = () =>
      api
        .get()
        .then((s) => {
          if (!live.current) return;
          setSettings(s.settings);
          setStatus(s.status);
          lastPhase = s.status.phase;
        })
        .catch(() => {
          if (live.current) setSettings((prev) => prev ?? DEFAULT_VOICE_SETTINGS);
        });
    resync.current = sync;
    void sync();
    // Other places change this too (the title-bar dot, the mute hotkey), so settings follow every phase change
    // (progress-only pushes during the download don't need a round trip).
    const offStatus = api.onStatus((s) => {
      if (!live.current) return;
      setStatus(s);
      if (s.phase === lastPhase) return;
      lastPhase = s.phase;
      void sync();
    });
    const offHeard = api.onHeard((h) => live.current && setHeard((prev) => [h, ...prev].slice(0, 5)));
    return () => {
      live.current = false;
      offStatus();
      offHeard();
    };
  }, [api]);

  const enabled = settings?.enabled ?? false;
  useEffect(() => {
    if (!enabled || !navigator.mediaDevices?.enumerateDevices) return;
    let on = true;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((all) => {
        if (!on) return;
        setDevices(
          all
            .filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
            .map((d) => ({ id: d.deviceId, label: d.label })),
        );
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [enabled]);

  return (
    <>
      <div className="mb-5 pr-8">
        <h2 className="text-[17px] font-semibold text-ink">Voice</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-tertiary">Talk to your Chief without touching the keyboard.</p>
      </div>
      {!api ? (
        <p className="text-[12.5px] text-ink-tertiary">Only in the desktop app.</p>
      ) : !settings ? null : (
        <VoiceCard
          cloudReady={cloudReady}
          judgeLabel={judgeLabel}
          settings={settings}
          status={status}
          heard={heard}
          devices={devices}
          onChange={(patch) => {
            setSettings((s) => (s ? { ...s, ...patch } : s));
            void api
              .set(patch)
              .then((st) => live.current && setStatus(st))
              .catch(() => void resync.current());
          }}
          onCancel={() => void api.cancelDownload()}
          onRetry={() =>
            void api
              .retryDownload()
              .then((st) => live.current && setStatus(st))
              .catch(() => void resync.current())
          }
          onMute={(m) => void api.mute(m)}
          voiceprint={{
            enroll: () => api.enroll(),
            finish: () => void api.finishEnroll().catch(() => undefined),
            cancel: () => void api.cancelEnroll().catch(() => undefined),
            remove: () =>
              void api
                .deleteVoiceprint()
                .then(() => void resync.current())
                .catch(() => void resync.current()),
          }}
        />
      )}
      {api && settings && <NaturalVoiceRow />}
    </>
  );
}
