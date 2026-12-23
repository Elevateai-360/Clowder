import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ListChecks, Lightbulb, NotebookPen, ArrowUp, AtSign, CornerDownRight, Gauge, Mic, MicOff, Paperclip, Pause, Pencil, Play, Plus, Split, Square, X } from "lucide-react";
import { useDismiss } from "../hooks";
import {
  editQueued,
  newThread,
  removeQueued,
  resumeQueue,
  sendQueuedNow,
  sendUserMessage,
  stopThread,
  toast,
  updateBot,
} from "../state/actions";
import { useApp } from "../state/store";
import { clearDraftAuthor, draftAuthor, getDraft, onDraftChange, outsideDraftHolds, setDraft, touchDraft, touchesBox } from "../state/drafts";
import { describeReply, forecastReply } from "../lib/costForecast";
import type { Bot, Thread, ThinkingLevel } from "../types";
import { CatAvatar } from "./CatAvatar";
import { CallButton } from "./VoiceAndApi";
import { canTranscribe, listenOnce } from "../lib/voice";
import { EDIT_REFUSED_NOTE, useCrewAgentRights } from "./CrewAgentBits";
import { thinkingLabel } from "./ModelPicker";
import { ThreadAccessButton } from "./ThreadAccess";

type SpeechCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

const Speech: SpeechCtor | undefined =
  (window as unknown as { SpeechRecognition?: SpeechCtor }).SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: SpeechCtor }).webkitSpeechRecognition;

const starters = [
  { icon: ListChecks, label: "Plan", prompt: "Break this goal into practical steps: " },
  { icon: Lightbulb, label: "Explore", prompt: "Suggest three different approaches to " },
  { icon: NotebookPen, label: "Draft", prompt: "Help me write a first draft of " },
];

const canDictate = () => !!Speech || canTranscribe();

export function Composer({ bot, thread }: { bot: Bot; thread?: Thread }) {
  const canEditShared = useCrewAgentRights(bot).canEdit;
  const bots = useApp((s) => s.bots);
  const running = useApp((s) => (thread ? !!s.running[thread.id] : false));
  const delegation = useApp((s) => s.prefs.features.delegation);
  const reply = useReplyEstimate(bot.id);
  const key = thread?.id ?? `bot:${bot.id}`;
  const [value, setValue] = useState(() => getDraft(key));
  // set when an outside agent (Claude Code, Codex…) put the text here; it never sends it
  const [author, setAuthor] = useState(() => draftAuthor(key));
  const [caret, setCaret] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [plusOpen, setPlusOpen] = useState(false);
  const [thinkOpen, setThinkOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);
  const thinkRef = useRef<HTMLDivElement>(null);
  const recognizer = useRef<InstanceType<SpeechCtor> | null>(null);
  useDismiss(plusRef, () => setPlusOpen(false), plusOpen);
  useDismiss(thinkRef, () => setThinkOpen(false), thinkOpen);

  useEffect(() => {
    setValue(getDraft(key));
    setAuthor(draftAuthor(key));
    field.current?.focus();
  }, [key]);

  // an outside agent's draft for this thread arrives while it's open
  useEffect(
    () =>
      onDraftChange((k) => {
        if (k !== key) return;
        setValue(getDraft(key));
        setAuthor(draftAuthor(key));
      }),
    [key],
  );

  const update = (next: string) => {
    setValue(next);
    setDraft(key, next);
    if (!next.trim()) setAuthor(undefined);
  };

  // "@na|" → suggest teammates
  const mention = useMemo(() => {
    if (!delegation) return null;
    const before = value.slice(0, caret);
    const m = /(^|\s)@(\w*)$/.exec(before);
    if (!m) return null;
    const q = m[2]!.toLowerCase();
    const options = bots.filter((b) => b.id !== bot.id && !b.hidden && b.name.toLowerCase().startsWith(q)).slice(0, 6);
    return options.length ? { start: before.length - m[2]!.length - 1, options } : null;
  }, [value, caret, bots, bot.id, delegation]);

  useEffect(() => setMentionIndex(0), [mention?.options.length]);

  // "/na|" at the start → this agent's commands
  const slash = useMemo(() => {
    const m = /^\/([\w-]*)$/.exec(value.slice(0, caret));
    if (!m || !bot.commands?.length) return null;
    const q = m[1]!.toLowerCase();
    const options = bot.commands.filter((c) => c.name.toLowerCase().startsWith(q)).slice(0, 8);
    return options.length ? { options } : null;
  }, [value, caret, bot.commands]);
  const [slashIndex, setSlashIndex] = useState(0);
  useEffect(() => setSlashIndex(0), [slash?.options.length]);
  const pickSlash = (name: string) => {
    const next = `/${name} `;
    update(next);
    requestAnimationFrame(() => {
      field.current?.setSelectionRange(next.length, next.length);
      setCaret(next.length);
    });
  };

  const pickMention = (target: Bot) => {
    if (!mention) return;
    const next = `${value.slice(0, mention.start)}@${target.name} ${value.slice(caret)}`;
    update(next);
    const pos = mention.start + target.name.length + 2;
    requestAnimationFrame(() => {
      field.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  // while the agent is busy, sending queues the message instead
  const canSend = value.trim().length > 0;
  const send = (alternate = false) => {
    if (!canSend) return;
    // an outside agent's draft only goes once the user has typed or clicked in the box (and not in its first second)
    if (outsideDraftHolds(key)) {
      toast("Read the draft first: click or type in the box, then send.");
      return;
    }
    const text = value;
    update("");
    clearDraftAuthor(key);
    void sendUserMessage(text, { alternate });
  };

  const toggleDictation = () => {
    if (listening) {
      recognizer.current?.stop();
      return;
    }
    if (canTranscribe()) {
      // a voice note: record until a pause, then transcribe it through the connected provider
      const base = value;
      const l = listenOnce();
      recognizer.current = { stop: l.stop } as InstanceType<SpeechCtor>;
      setListening(true);
      void l.result
        .then((text) => text && update(base + (base && !base.endsWith(" ") ? " " : "") + text))
        .catch((e: unknown) => toast(e instanceof Error ? e.message : "Couldn't transcribe that"))
        .finally(() => setListening(false));
      return;
    }
    if (!Speech) return;
    const rec = new Speech();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = false;
    rec.continuous = false;
    const base = value;
    rec.onresult = (e) => {
      const text = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ");
      update(`${base}${base && !base.endsWith(" ") ? " " : ""}${text}`);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => {
      setListening(false);
      toast("Dictation stopped — microphone unavailable");
    };
    recognizer.current = rec;
    setListening(true);
    rec.start();
  };

  const attach = async (file: File) => {
    if (file.size > 400_000) {
      toast("That file is over 400 KB — attach a smaller text file");
      return;
    }
    const text = await file.text();
    const ext = file.name.split(".").pop() ?? "";
    update(`${value}${value ? "\n\n" : ""}\`${file.name}\`:\n\`\`\`${ext}\n${text}\n\`\`\`\n`);
    toast(`Attached ${file.name}`);
  };

  return (
    <div className="shrink-0 px-3 pb-3 pt-1 sm:px-6 sm:pb-5">
      <div className="relative mx-auto w-full max-w-[var(--chat-width,46rem)]">
        {!thread?.messages.length && !value && !running && (
          <div className="mb-3 flex justify-center gap-2" role="group" aria-label="Start a draft">
            {starters.map(({ icon: Icon, label, prompt }) => (
              <button key={label} type="button" title={prompt}
                className="lift flex items-center gap-1.5 rounded-full bg-card px-3 py-2 text-xs text-ink-secondary ring-1 ring-line hover:text-ink"
                onClick={() => {
                  update(prompt);
                  setCaret(prompt.length);
                  field.current?.focus();
                }}>
                <Icon size={14} />{label}
              </button>
            ))}
          </div>
        )}
        {slash && (
          <div role="listbox" aria-label="Commands" className="absolute menu-up bottom-[calc(100%+8px)] left-2 z-30 w-[320px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
            <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">{bot.name}'s commands</p>
            {slash.options.map((c, i) => (
              <button
                key={c.name}
                type="button"
                role="option"
                aria-selected={i === slashIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickSlash(c.name);
                }}
                className={`flex w-full items-baseline gap-2 rounded-[8px] px-2.5 py-1.5 text-left ${i === slashIndex ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"}`}
              >
                <span className="font-mono text-[12.5px] text-ink">/{c.name}</span>
                <span className="min-w-0 truncate text-[11.5px] text-ink-tertiary">{c.description || c.prompt}</span>
              </button>
            ))}
          </div>
        )}
        {mention && (
          <div role="listbox" aria-label="Ask a teammate" className="absolute menu-up bottom-[calc(100%+8px)] left-2 z-30 w-[260px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
            <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Ask a teammate</p>
            {mention.options.map((b, i) => (
              <button
                key={b.id}
                type="button"
                role="option"
                aria-selected={i === mentionIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(b);
                }}
                className={`flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left ${i === mentionIndex ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"}`}
              >
                <CatAvatar bot={b} size={24} />
                <span className="min-w-0">
                  <span className="block text-[13px] text-ink">{b.name}</span>
                  <span className="block truncate text-[11px] text-ink-tertiary">{b.role}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {thread && <QueueList thread={thread} />}
        {author && value && (
          <div className="mb-1.5 flex animate-rise-in items-center gap-1.5 pl-2">
            <span className="rounded-full bg-card px-2.5 py-1 text-[11.5px] text-ink-secondary ring-1 ring-line">Drafted by {author} · not sent</span>
            <button type="button" aria-label="Dismiss the drafted-by note" onClick={() => { clearDraftAuthor(key); setAuthor(undefined); }} className="grid size-6 place-items-center rounded-full text-ink-tertiary transition hover:text-ink">
              <X size={12} />
            </button>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="chat-compose flex items-end gap-1 rounded-[24px] bg-field p-2"
        >
          <div ref={plusRef} className="relative flex items-end">
            <ComposerButton label="Add" expanded={plusOpen} active={plusOpen} onClick={() => setPlusOpen((v) => !v)}>
              <Plus size={18} strokeWidth={1.9} className={`transition-transform duration-200 ${plusOpen ? "rotate-45" : ""}`} />
            </ComposerButton>
            {plusOpen && (
              <div className="absolute menu-up bottom-[calc(100%+10px)] left-0 z-30 w-[230px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
                <MenuRow icon={<Paperclip size={14} />} label="Attach a text file" onClick={() => { setPlusOpen(false); fileInput.current?.click(); }} />
                {delegation && (
                  <MenuRow
                    icon={<AtSign size={14} />}
                    label="Ask a teammate"
                    onClick={() => {
                      setPlusOpen(false);
                      const next = `${value}${value && !value.endsWith(" ") ? " " : ""}@`;
                      update(next);
                      requestAnimationFrame(() => {
                        const el = field.current;
                        if (!el) return;
                        el.focus();
                        el.setSelectionRange(next.length, next.length);
                        setCaret(next.length);
                      });
                    }}
                  />
                )}
                {thread && (
                  <MenuRow
                    icon={<Split size={14} />}
                    label="Start a sub-thread here"
                    onClick={() => {
                      setPlusOpen(false);
                      newThread(bot.id, { parentId: thread.id, title: "New thread" });
                    }}
                  />
                )}
              </div>
            )}
            <input
              ref={fileInput}
              type="file"
              hidden
              accept=".txt,.md,.csv,.json,.ts,.tsx,.js,.py,.html,.css,.yml,.yaml,.xml,.log,text/*"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void attach(file);
                e.target.value = "";
              }}
            />
          </div>

          <textarea
            ref={field}
            rows={1}
            value={value}
            onChange={(e) => {
              // the user edited (typed, pasted, cut): that counts as reading an outside draft
              if (e.nativeEvent.isTrusted) touchDraft(key);
              update(e.target.value);
              setCaret(e.target.selectionStart);
            }}
            onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart)}
            onMouseDown={(e) => {
              if (e.isTrusted) touchDraft(key);
            }}
            onKeyDown={(e) => {
              // an edit or caret move, never Enter or a modifier on its own
              if (e.isTrusted && touchesBox(e.key, e.ctrlKey || e.metaKey)) touchDraft(key);
              if (slash) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const d = e.key === "ArrowDown" ? 1 : -1;
                  setSlashIndex((i) => (i + d + slash.options.length) % slash.options.length);
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.ctrlKey)) {
                  e.preventDefault();
                  pickSlash(slash.options[slashIndex]!.name);
                  return;
                }
              }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                send(true);
                return;
              }
              if (mention) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mention.options.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIndex((i) => (i - 1 + mention.options.length) % mention.options.length);
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  pickMention(mention.options[mentionIndex]!);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={`Message ${bot.name}`}
            aria-label={`Message ${bot.name}`}
            className="composer-field my-[7px] min-h-[24px] w-full resize-none bg-transparent px-1 text-[14.5px] leading-6 text-ink outline-none placeholder:text-ink-tertiary"
          />

          {thread && <ThreadAccessButton threadId={thread.id} />}
          <div ref={thinkRef} className="relative flex items-end">
            <ComposerButton label={`Thinking: ${thinkingLabel(bot.thinking)}`} expanded={thinkOpen} active={thinkOpen || bot.thinking !== "auto"} onClick={() => setThinkOpen((v) => !v)}>
              <Gauge size={17} strokeWidth={1.9} />
            </ComposerButton>
            {thinkOpen && (
              <div className="absolute menu-up bottom-[calc(100%+10px)] right-0 z-30 w-[190px] animate-pop-in rounded-[12px] border border-white/[0.08] bg-surface p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)]">
                <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Thinking effort</p>
                {!/claude-/i.test(bot.modelId) && <p className="px-2.5 pb-1.5 text-[11px] leading-4 text-ink-tertiary">Only Claude models use this. {bot.name}'s model ignores it.</p>}
                {(["auto", "low", "medium", "high", "xhigh", "max"] as ThinkingLevel[]).map((level) => (
                  <MenuRow
                    key={level}
                    icon={<span className={`block size-2 rounded-full ${bot.thinking === level ? "bg-accent" : "bg-white/15"}`} />}
                    label={thinkingLabel(level)}
                    disabled={!canEditShared}
                    title={canEditShared ? undefined : EDIT_REFUSED_NOTE}
                    onClick={() => {
                      updateBot(bot.id, { thinking: level });
                      setThinkOpen(false);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <ComposerButton
            label={canDictate() ? (listening ? "Stop dictation" : canTranscribe() ? "Voice note (stops when you pause)" : "Dictate") : "Dictation needs an OpenRouter, OpenAI or Groq account (Settings → AI)"}
            onClick={toggleDictation}
            disabled={!canDictate()}
            active={listening}
          >
            {listening ? <MicOff size={17} strokeWidth={1.9} className="text-[#ff6b62]" /> : <Mic size={17} strokeWidth={1.9} />}
          </ComposerButton>
          <CallButton bot={bot} className="mb-0.5 flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full px-2 text-ink-secondary transition hover:bg-white/[0.08] hover:text-ink" />

          {running && thread && (
            <button
              type="button"
              onClick={() => stopThread(thread.id)}
              aria-label="Stop"
              title={thread.queue?.length ? "Stop (queued messages wait)" : "Stop"}
              className="mb-0.5 grid size-9 shrink-0 animate-pop-in place-items-center rounded-full bg-white text-black transition hover:bg-white/85"
            >
              <Square size={12} fill="currentColor" />
            </button>
          )}
          {(!running || canSend) && (
            <button
              type="submit"
              disabled={!canSend}
              aria-label={running ? "Queue message" : "Send message"}
              title={running ? "Queue: sends when the current reply finishes" : undefined}
              className={`mb-0.5 grid size-9 shrink-0 place-items-center rounded-full transition-all duration-200 ${
                canSend ? "scale-100 bg-accent text-accent-ink hover:brightness-110" : "scale-95 bg-white/[0.06] text-ink-tertiary"
              }`}
            >
              <ArrowUp size={18} strokeWidth={2.4} />
            </button>
          )}
        </form>
        {reply.warnings.length > 0 && (
          <p role="status" className="mt-1.5 flex items-center justify-center gap-1.5 text-center text-[11.5px] text-[#f5a524]">
            <AlertTriangle size={12} className="shrink-0" aria-hidden />
            <span>{reply.warnings.join(" ")}</span>
          </p>
        )}
        <p className="mt-1.5 hidden text-center text-[11px] text-ink-tertiary sm:block">
          {reply.line && (
            <span className="tabular-nums" title={reply.title}>
              {reply.line} ·{" "}
            </span>
          )}
          {delegation ? "Type @ to ask a teammate · " : ""}Shift + Enter for a new line
        </p>
      </div>
    </div>
  );
}

/** The hint under the box: what a reply from this agent usually costs, and a warning near its budget or spend limit. */
function useReplyEstimate(botId: string) {
  const usage = useApp((s) => s.usage);
  const bots = useApp((s) => s.bots);
  const connections = useApp((s) => s.connections);
  const prefs = useApp((s) => s.prefs);
  const epoch = useApp((s) => s.listPricesEpoch);
  return useMemo(
    () => describeReply(forecastReply(botId, { usage, bots, connections, prefs }, Date.now())),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- epoch: list prices live outside the store
    [botId, usage, bots, connections, prefs, epoch],
  );
}

/** Messages waiting for the agent to finish: send now, edit or remove each. */
function QueueList({ thread }: { thread: Thread }) {
  const bots = useApp((s) => s.bots);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const queue = thread.queue ?? [];
  if (!queue.length) return null;
  return (
    <div className="mb-2 animate-rise-in overflow-hidden rounded-[14px] border border-white/[0.07] bg-surface/80">
      <div className="flex items-center gap-2 px-3 py-1.5 text-[11.5px] text-ink-tertiary">
        {thread.queuePaused ? <Pause size={12} /> : <CornerDownRight size={12} />}
        <span className="flex-1">
          {thread.queuePaused ? "Queue paused" : "Up next"} · {queue.length} waiting
        </span>
        {thread.queuePaused && (
          <button type="button" onClick={() => resumeQueue(thread.id)} className="flex items-center gap-1 rounded-full px-2 py-0.5 text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
            <Play size={11} /> Resume
          </button>
        )}
      </div>
      <ul className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
        {queue.map((item) => {
          const from = item.kind === "notice" ? bots.find((b) => b.id === item.fromBotId) : undefined;
          return (
            <li key={item.id} className="group flex items-start gap-2 px-3 py-2">
              {from ? <CatAvatar bot={from} size={18} /> : <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-tertiary" />}
              {editing === item.id ? (
                <textarea
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      editQueued(thread.id, item.id, draft);
                      setEditing(null);
                    }
                    if (e.key === "Escape") setEditing(null);
                  }}
                  onBlur={() => {
                    editQueued(thread.id, item.id, draft);
                    setEditing(null);
                  }}
                  rows={2}
                  aria-label="Edit queued message"
                  className="min-w-0 flex-1 resize-none rounded-[8px] bg-black/30 px-2 py-1 text-[12.5px] text-ink outline-none ring-1 ring-accent/40"
                />
              ) : (
                <p className="min-w-0 flex-1 truncate text-[12.5px] text-ink-secondary" title={item.text}>
                  {from ? <span className="text-ink-tertiary">{from.name}: </span> : null}
                  {item.text.split("\n").join(" ")}
                </p>
              )}
              <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition group-hover:opacity-100">
                <QueueAction label="Send now" onClick={() => sendQueuedNow(thread.id, item.id)}>
                  <ArrowUp size={12} />
                </QueueAction>
                {item.kind === "user" && (
                  <QueueAction
                    label="Edit"
                    onClick={() => {
                      setDraft(item.text);
                      setEditing(item.id);
                    }}
                  >
                    <Pencil size={11} />
                  </QueueAction>
                )}
                <QueueAction label="Remove" onClick={() => removeQueued(thread.id, item.id)}>
                  <X size={12} />
                </QueueAction>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function QueueAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid size-6 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.07] hover:text-ink">
      {children}
    </button>
  );
}

function ComposerButton({
  label,
  onClick,
  children,
  active,
  expanded,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
  expanded?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`mb-0.5 grid size-9 shrink-0 place-items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40 ${
        active ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.06] hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function MenuRow({ icon, label, onClick, disabled, title }: { icon: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-ink transition hover:bg-white/[0.07] disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <span className="grid w-4 place-items-center text-ink-tertiary">{icon}</span>
      {label}
    </button>
  );
}
