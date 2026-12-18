import { useEffect, useRef, useState } from "react";
import { Copy, KeyRound, Phone, PhoneOff } from "lucide-react";
import { canListen, canTranscribe, listenOnce, setInCall, speak, stopSpeaking, sttConnection, voices } from "../lib/voice";
import { sendUserMessage, toast } from "../state/actions";
import { getState } from "../state/store";
import type { Bot } from "../types";
import type { BotApiStatus } from "../desktop";
import { Switch } from "./Sheet";

import { Select } from "./Select";
import { NaturalVoiceDownload, naturalOptions } from "./NaturalVoicePick";
const box = "rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]";
const select = "h-8 w-full rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]";
const smallBtn = "h-8 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";

const copy = (text: string, what: string) =>
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast(`${what} copied`))
    .catch(() => undefined);

function useVoices(): SpeechSynthesisVoice[] {
  const [list, setList] = useState(voices);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const update = () => setList(voices());
    speechSynthesis.addEventListener("voiceschanged", update);
    return () => speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);
  return list;
}

/* --------------------------------------------------------- agent voice */

export function AgentVoice({ voice, speakReplies, onVoice, onSpeak }: { voice: string; speakReplies: boolean; onVoice: (v: string) => void; onSpeak: (v: boolean) => void }) {
  const list = useVoices();
  return (
    <div className={`${box} space-y-2.5`}>
      <label className="flex items-start justify-between gap-3">
        <span>
          <span className="block text-[12.5px] text-ink">Read replies aloud</span>
          <span className="block text-[11.5px] leading-4 text-ink-tertiary">Speaks each new reply with this computer's own voices (free, offline).</span>
        </span>
        <Switch label="Read replies aloud" checked={speakReplies} onChange={onSpeak} />
      </label>
      <div className="flex items-center gap-2">
        <Select value={voice} onChange={(e) => onVoice(e.target.value)} aria-label="Voice" className={select}>
          <option value="">System default voice</option>
          {naturalOptions()}
          {list.map((v) => (
            <option key={v.name} value={v.name}>
              {v.name} ({v.lang})
            </option>
          ))}
        </Select>
        <NaturalVoiceDownload voice={voice} />
        <button type="button" onClick={() => void speak("Hi, this is how I sound.", voice || undefined)} className={smallBtn}>
          Try
        </button>
      </div>
      <p className="text-[11px] leading-4 text-ink-tertiary">
        {canTranscribe()
          ? sttConnection()?.kind === "openrouter"
            ? "Voice notes and call mode use Fish Audio through your connected OpenRouter account."
            : "Voice notes and call mode use Whisper on your connected OpenAI or Groq account."
          : window.desktop
            ? "Voice notes and call mode need an OpenRouter, OpenAI or Groq account connected in Settings → AI."
            : "Voice notes and call mode use this browser's speech recognition."}
      </p>
    </div>
  );
}

/* ------------------------------------------------------- agent API key */

export function AgentApiKey({ bot }: { bot: Bot }) {
  const api = window.desktop?.botApi;
  const [status, setStatus] = useState<BotApiStatus | null>(null);
  const [key, setKey] = useState("");
  useEffect(() => {
    void api?.status().then(setStatus).catch(() => undefined);
  }, [api]);
  if (!api) return <p className={`${box} text-[11.5px] text-ink-tertiary`}>The Bot API is in the desktop app.</p>;
  const has = !!status?.bots.includes(bot.id);
  const endpoint = `http://127.0.0.1:${status?.port ?? 4747}/v1/bots/${bot.id}/messages`;
  const example = `curl -X POST ${endpoint} -H "Authorization: Bearer ${key || "<key>"}" -H "Content-Type: application/json" -d "{\\"text\\": \\"Hello\\"}"`;
  return (
    <div className={`${box} space-y-2`}>
      <p className="text-[11.5px] leading-4 text-ink-tertiary">
        Other programs on this computer can message {bot.name} and get the reply back. It answers from its instructions only, with no tools, in its "🔌 API" thread.
        {status && !status.enabled && " Turn the Bot API on in Settings → Features first."}
      </p>
      <code className="block truncate rounded-[8px] bg-black/30 px-2 py-1.5 text-[11.5px] text-ink-secondary" title={endpoint}>
        POST {endpoint}
      </code>
      {key && (
        <div className="space-y-1.5 rounded-[9px] bg-accent/10 p-2 ring-1 ring-accent/30">
          <p className="text-[11.5px] text-ink">Copy this key now — it won't be shown again.</p>
          <div className="flex gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded-[7px] bg-black/30 px-2 py-1.5 text-[11.5px] text-ink">{key}</code>
            <button type="button" aria-label="Copy key" onClick={() => copy(key, "Key")} className={smallBtn}>
              <Copy size={12} />
            </button>
          </div>
          <button type="button" onClick={() => copy(example, "Example")} className="text-[11.5px] text-ink-secondary hover:text-ink">
            Copy a curl example
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() =>
            void api
              .newKey(bot.id)
              .then((k) => {
                setKey(k);
                return api.status();
              })
              .then(setStatus)
              .catch((e: unknown) => toast(e instanceof Error ? e.message : "Couldn't make a key"))
          }
          className={`${smallBtn} flex items-center gap-1.5`}
        >
          <KeyRound size={12} /> {has ? "Replace key" : "Create key"}
        </button>
        {has && (
          <button
            type="button"
            onClick={() =>
              void api.revokeKey(bot.id).then((s) => {
                setStatus(s);
                setKey("");
                toast("Key revoked");
              })
            }
            className="h-8 px-2 text-[12px] text-ink-tertiary hover:text-danger"
          >
            Revoke
          </button>
        )}
        <span className="ml-auto text-[11px] text-ink-tertiary">{has ? "Has a key" : "No key"}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------ settings group */

export function BotApiSettings({ Row }: { Row: (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement }) {
  const api = window.desktop?.botApi;
  const [status, setStatus] = useState<BotApiStatus | null>(null);
  const [port, setPort] = useState("");
  useEffect(() => {
    void api
      ?.status()
      .then((s) => {
        setStatus(s);
        setPort(String(s.port));
      })
      .catch(() => undefined);
  }, [api]);
  if (!api) return <Row label="Bot API & webhooks" hint="Available in the desktop app.">{null}</Row>;
  const apply = (on: boolean) =>
    void api
      .enable(on, Number(port) || undefined)
      .then((s) => {
        setStatus(s);
        if (s.error) toast(s.error);
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : "Couldn't change it"));
  const state = !status ? "" : status.running ? `Listening on 127.0.0.1:${status.port}` : status.enabled ? status.error ?? "Not running" : "Off";
  return (
    <>
      <Row label="Bot API & webhooks" hint={`Lets programs on this computer message agents with a key and start webhook automations (and your other devices too, over Tailscale below). ${state}`}>
        <Switch label="Bot API" checked={!!status?.enabled} onChange={apply} />
      </Row>
      <Row label="Port" hint="1024–65535. Changing it changes every webhook address.">
        <span className="flex items-center gap-1.5">
          <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} aria-label="Port" inputMode="numeric" className="h-8 w-[80px] rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.07]" />
          {status && port !== String(status.port) && (
            <button type="button" onClick={() => apply(!!status.enabled)} className={smallBtn}>
              Save
            </button>
          )}
        </span>
      </Row>
    </>
  );
}

/* ------------------------------------------------------ webhook reveal */

export function WebhookDetails({ hook, enabled, onDone }: { hook: { url: string; secret: string; cloudUrl?: string }; enabled: boolean; onDone: () => void }) {
  const example = `curl -X POST ${hook.url} -H "Authorization: Bearer ${hook.secret}" -d "anything the automation should get"`;
  return (
    <div className="space-y-3 p-6">
      <h2 className="text-[18px] font-semibold text-ink">Webhook ready</h2>
      <p className="text-[12.5px] leading-5 text-ink-secondary">
        Anything a program on this computer POSTs here starts the automation, with what it sent added to the instructions. Copy the secret now — it won't be shown again.
      </p>
      {[
        ["Address (this computer)", hook.url],
        ...(hook.cloudUrl ? [["Address (cloud desktop, from anywhere)", hook.cloudUrl]] : []),
        ["Secret", hook.secret],
      ].map(([label, value]) => (
        <div key={label}>
          <p className="mb-1 text-[11.5px] text-ink-tertiary">{label}</p>
          <div className="flex gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded-[8px] bg-black/30 px-2.5 py-2 text-[12px] text-ink">{value}</code>
            <button type="button" aria-label={`Copy ${label}`} onClick={() => copy(value!, label!)} className={smallBtn}>
              <Copy size={12} />
            </button>
          </div>
        </div>
      ))}
      <button type="button" onClick={() => copy(example, "Example")} className="text-[12px] text-ink-secondary hover:text-ink">
        Copy a curl example
      </button>
      {!enabled && <p className="rounded-[9px] bg-[#f5a524]/10 px-3 py-2 text-[12px] text-[#f5c46b]">The Bot API is off, so nothing can reach this yet. Turn it on in Settings → Features.</p>}
      <div className="flex justify-end">
        <button type="button" onClick={onDone} className="h-9 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110">
          Done
        </button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- call mode */

const waitIdle = async (threadId: string, stopped: () => boolean) => {
  for (let i = 0; i < 1800 && !stopped(); i++) {
    if (!getState().running[threadId]) return;
    await new Promise((r) => window.setTimeout(r, 200));
  }
};

/** Talk to the agent hands-free: listen → send → read the reply aloud → listen again. */
export function CallButton({ bot, className }: { bot: Bot; className?: string }) {
  const [on, setOn] = useState(false);
  const [phase, setPhase] = useState<"listening" | "thinking" | "speaking">("listening");
  const live = useRef(false);
  const stopListen = useRef<() => void>(() => undefined);

  const end = () => {
    live.current = false;
    setOn(false);
    setInCall(false);
    stopListen.current();
    stopSpeaking();
  };
  useEffect(() => () => end(), []);
  useEffect(() => {
    if (on) end();
    // a different agent ends the call
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  const loop = async () => {
    while (live.current) {
      setPhase("listening");
      const l = listenOnce();
      stopListen.current = l.stop;
      let said = "";
      try {
        said = (await l.result).trim();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't hear you");
        return end();
      }
      if (!live.current) return;
      if (!said) continue;
      if (/^(end|hang up|stop) (the )?call\.?$/i.test(said)) return end();
      setPhase("thinking");
      const before = Date.now();
      await sendUserMessage(said);
      const s = getState();
      const threadId = s.activeThreadByBot[bot.id];
      if (!threadId) continue;
      await waitIdle(threadId, () => !live.current);
      if (!live.current) return;
      const reply = getState()
        .threads[threadId]?.messages.filter((m) => m.author === "bot" && m.at >= before && m.body.kind === "text")
        .at(-1);
      if (reply?.body.kind === "text" && reply.body.text.trim()) {
        setPhase("speaking");
        await speak(reply.body.text, bot.voice || undefined, undefined, bot.voiceBefore || undefined);
      }
    }
  };

  const start = () => {
    if (!canListen()) {
      toast(window.desktop ? "Call mode needs an OpenRouter, OpenAI or Groq account connected in Settings → AI" : "Call mode isn't available in this browser");
      return;
    }
    live.current = true;
    setOn(true);
    setInCall(true);
    void loop();
  };

  return (
    <button
      type="button"
      onClick={on ? end : start}
      title={on ? `End call (${phase})` : "Call mode: talk hands-free"}
      aria-label={on ? "End call" : "Start call mode"}
      aria-pressed={on}
      className={className}
    >
      {on ? (
        <span className="flex items-center gap-1 text-[#ff6b62]">
          <PhoneOff size={16} strokeWidth={1.9} />
          <span className="text-[11px]">{phase}</span>
        </span>
      ) : (
        <Phone size={16} strokeWidth={1.9} />
      )}
    </button>
  );
}
