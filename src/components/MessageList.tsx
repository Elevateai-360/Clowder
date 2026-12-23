import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  Download,
  KeyRound,
  Loader2,
  Mail,
  RotateCcw,
  Split,
  Users,
  X, ShieldAlert, ShieldCheck, Volume2, VolumeX, History, Clock, Play, Pause } from "lucide-react";
import { isSpeaking, speak, stopSpeaking } from "../lib/voice";
import { formatUsd } from "../lib/pricing";
import { resolveModel } from "../lib/providers";
import {
  answerQuestion,
  branchFrom,
  dismissQuestion,
  isApprovalLive,
  openSheet,
  resolveAccess,
  resolveApproval,
  retryLast,
  selectBot,
  selectThread,
  toast,
  canAlwaysAllow,
  sendUserMessage,
} from "../state/actions";
import { getState, setUi, useApp } from "../state/store";
import { setPaused } from "../state/tasks";
import type { Bot, Message, Thread, ToolActivity } from "../types";
import { CatAvatar } from "./CatAvatar";
import { AccessChoices, accessLabel } from "./ThreadAccess";
import { Markdown } from "./Markdown";
import { ResultCard } from "./ResultCard";
import { resultCardFor } from "../lib/resultCard";
import { connectionOffers } from "../lib/appConnections";
import { AppConnectionCard } from "./AppConnectionCard";
import { withoutWrappers } from "../lib/outsideData";

const GAP_MS = 30 * 60 * 1000;

function stamp(at: number): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return today ? `Today ${time}` : `${date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

export function MessageList({ thread, bot }: { thread?: Thread; bot: Bot }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const threads = useApp((s) => s.threads);
  const messages = thread?.messages ?? [];
  const last = messages.at(-1);
  const finding = useApp((s) => s.ui.find != null);
  // Present the untouched sample thread as a start screen. Keep the transcript
  // available to Find, and show normal message controls once the user replies.
  const intro = !finding && thread?.id === "tombot-t1" && messages.length === 3
    && !Object.values(threads).some((t) => t.parentId === thread.id)
    && messages[0]?.id === "tb-1" && messages[1]?.id === "tb-2"
    && last?.id === "tb-3" && last.body.kind === "suggestions" ? last.body : null;
  const lastLen = last?.body.kind === "text" ? last.body.text.length : 0;

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior });
  };

  useLayoutEffect(() => {
    if (intro) scroller.current?.scrollTo({ top: 0 });
    else scrollToBottom("auto");
    setAtBottom(true);
  }, [thread?.id, intro]);

  useEffect(() => {
    if (atBottom && !intro) scrollToBottom("auto");
  }, [messages.length, lastLen, atBottom, intro]);

  // sub-threads hanging off each message
  const branches = useMemo(() => {
    const map = new Map<string, Thread[]>();
    if (!thread) return map;
    for (const t of Object.values(threads)) {
      if (t.parentId === thread.id && t.branchFromMessageId) {
        const list = map.get(t.branchFromMessageId) ?? [];
        list.push(t);
        map.set(t.branchFromMessageId, list);
      }
    }
    return map;
  }, [threads, thread]);

  const parent = thread?.parentId ? threads[thread.parentId] : undefined;
  const loose = thread ? Object.values(threads).filter((t) => t.parentId === thread.id && !t.branchFromMessageId) : [];

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        onScroll={() => {
          const el = scroller.current;
          if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
        }}
        className="h-full overflow-y-auto overscroll-contain"
        role="log"
        aria-label={`Conversation with ${bot.name}`}
      >
        <div className={`mx-auto flex w-full max-w-[var(--chat-width,46rem)] flex-col gap-2 px-4 py-5 sm:px-6 ${intro || !messages.length ? "min-h-full" : ""}`}>
          {(parent || thread?.origin) && <ContextBanner thread={thread!} parent={parent} />}

          {(intro || !messages.length) && (
            <div className="my-auto w-full animate-rise-in pb-4 text-center">
              <AgentPortrait bot={bot} team={!!intro} />
              <p className="mt-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-secondary">{bot.role}</p>
              <h1 className="mt-1 break-words text-[28px] font-semibold leading-tight tracking-[-0.04em] sm:text-[34px]">
                {intro ? "Welcome to Clowder" : bot.name}
              </h1>
              <p className="mx-auto mt-3 max-w-[420px] text-[14px] leading-[22px] text-ink-secondary">
                {intro ? "Tell me what you need and I'll bring in the right agents. You can also mention a teammate with @."
                  : parent ? "This sub-thread already knows the conversation it came from."
                  : bot.subtitle || "What would you like to work on?"}
              </p>
              {intro && <Suggestions items={intro.items} featured />}
            </div>
          )}

          {!intro && messages.map((message, i) => {
            const prev = messages[i - 1];
            const showStamp = !prev || message.at - prev.at > GAP_MS;
            // a teammate's message under the owner's (or vice versa) needs its own author line
            const speaker = (m: Message) => (m.author === "bot" ? (m.botId ?? thread!.botId) : m.author);
            const tight = prev && speaker(prev) === speaker(message) && !showStamp;
            return (
              <div key={message.id} className={`contents`}>
                {showStamp && <p className="pb-1 pt-2 text-center text-[11.5px] text-ink-tertiary">{stamp(message.at)}</p>}
                <div className={tight ? "-mt-1" : message.author === "bot" && i > 0 ? "mt-3" : ""}>
                  <Row message={message} thread={thread!} bot={bot} grouped={!!tight} />
                </div>
                {(branches.get(message.id) ?? []).length > 0 && (
                  <BranchChips threads={branches.get(message.id)!} />
                )}
              </div>
            );
          })}

          {loose.length > 0 && <BranchChips threads={loose} label="Sub-threads" />}
        </div>
      </div>

      <button
        type="button"
        onClick={() => scrollToBottom()}
        aria-label="Scroll to latest"
        tabIndex={atBottom || intro ? -1 : 0}
        className={`absolute bottom-3 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-white/10 bg-surface/95 text-ink shadow-lg backdrop-blur transition-all duration-200 hover:bg-raised ${
          atBottom || intro ? "pointer-events-none translate-y-2 opacity-0" : "opacity-100"
        }`}
      >
        <ArrowDown size={15} strokeWidth={2.2} />
      </button>
    </div>
  );
}

function ContextBanner({ thread, parent }: { thread: Thread; parent?: Thread }) {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const origin = thread.origin;
  const asker = origin ? (origin.botId === "user" ? undefined : bots.find((b) => b.id === origin.botId)) : undefined;
  const originThread = origin ? threads[origin.threadId] : undefined;
  return (
    <div className="mb-2 flex animate-rise-in flex-wrap items-center gap-2 self-center rounded-full bg-white/[0.04] px-3 py-1.5 text-[12px] text-ink-secondary ring-1 ring-white/[0.05]">
      {parent && (
        <>
          <CornerDownRight size={13} className="text-ink-tertiary" />
          Sub-thread of
          <button type="button" onClick={() => selectThread(parent.id)} className="font-medium text-ink hover:underline">
            {parent.title}
          </button>
        </>
      )}
      {origin && originThread && (
        <>
          {asker && <CatAvatar bot={asker} size={16} />}
          {asker ? `${asker.name} asked this` : "You asked this via @mention"}
          <button type="button" onClick={() => selectThread(originThread.id)} className="inline-flex items-center gap-1 font-medium text-ink hover:underline">
            from “{originThread.title}” <ArrowRight size={11} />
          </button>
        </>
      )}
    </div>
  );
}

function BranchChips({ threads, label }: { threads: Thread[]; label?: string }) {
  return (
    <div className="-mt-0.5 mb-1 flex flex-wrap items-center gap-1.5 pl-1">
      {label && <span className="text-[11.5px] text-ink-tertiary">{label}:</span>}
      {threads.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => selectThread(t.id)}
          className="lift inline-flex h-6 animate-pop-in items-center gap-1 rounded-full bg-white/[0.045] px-2.5 text-[11.5px] text-ink-secondary ring-1 ring-white/[0.05] hover:bg-white/[0.08] hover:text-ink"
        >
          <Split size={11} />
          {t.title}
          <span className="text-ink-tertiary">· {t.messages.length}</span>
        </button>
      ))}
    </div>
  );
}

/** One quiet line for replies passed back to the asking agent; the full text is a click away. */
function RelayNote({ text, to }: { text: string; to: string }) {
  const [open, setOpen] = useState(false);
  const names = [...new Set([...text.matchAll(/\*\*(.+?)\*\* (?:replied|couldn't answer)/g)].map((m) => m[1]!))];
  const who = !names.length ? "Replies" : names.length === 1 ? `${names[0]}'s reply` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}'s replies`;
  return (
    <div className="animate-msg-in pl-[30px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-md py-0.5 text-[12px] text-ink-tertiary transition-colors hover:text-ink-secondary"
      >
        <CornerDownRight size={12} />
        <span>{who} went back to {to}</span>
        <span className="text-ink-tertiary/70">· {open ? "Hide" : "Show"}</span>
      </button>
      <div className="collapsible" data-open={open}>
        <div>
          <div className="mt-1.5 border-l border-white/[0.08] pl-3 text-[13.5px] text-ink-secondary">
            <Markdown text={text} className="md-compact" />
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ message, thread, bot, grouped }: { message: Message; thread: Thread; bot: Bot; grouped: boolean }) {
  const answers = useApp((s) => s.answers);
  const dismissed = useApp((s) => s.dismissed);
  const bots = useApp((s) => s.bots);
  const body = message.body;
  const appCards = connectionOffers(message.tools).map((offer) => <AppConnectionCard key={offer.appId} {...offer} threadId={thread.id} botId={message.botId ?? thread.botId} />);

  if (body.kind === "tools") {
    return (
      <div className="flex animate-msg-in flex-wrap gap-1.5">
        {body.tools.map((tool) => (
          <span key={tool} className="flex h-7 items-center gap-1.5 rounded-full bg-card px-2.5 text-[12px] text-ink-secondary ring-1 ring-white/[0.04]">
            <Check size={12} strokeWidth={2.6} className="text-[#7ed693]" />
            {tool}
          </span>
        ))}
      </div>
    );
  }

  if (body.kind === "question") {
    if (dismissed.includes(message.id)) return null;
    return <QuestionCard message={message} threadId={thread.id} chosen={answers[message.id]} />;
  }

  if (body.kind === "handoff") return <HandoffCard message={message} />;
  if (body.kind === "approval") return <ApprovalCard message={message} />;
  if (body.kind === "error") return <div><ErrorCard message={message} threadId={thread.id} />{appCards}</div>;
  if (body.kind === "suggestions") return <Suggestions items={body.items} />;

  // notes from Clowder itself (e.g. a check before done) sit quietly between messages
  if (message.author === "system" && body.kind === "text") {
    return (
      <p className="mx-auto flex max-w-[36rem] animate-msg-in items-start gap-1.5 rounded-[10px] bg-white/[0.03] px-3 py-1.5 text-[12px] leading-5 text-ink-tertiary ring-1 ring-white/[0.05]">
        <ShieldCheck size={12.5} className="mt-[3px] shrink-0 text-[#c084fc]" />
        <span className="whitespace-pre-wrap">{body.text}</span>
      </p>
    );
  }

  // teammates' replies handed back to this agent: the hand-off cards above already hold them
  if (message.author === "bot" && body.kind === "text" && (message.relay || body.text.startsWith("Replies to your question"))) {
    return <RelayNote text={body.text} to={bot.name} />;
  }

  const mine = message.author === "user";
  const teammate = message.author === "bot" && message.botId && message.botId !== thread.botId ? bots.find((b) => b.id === message.botId) : undefined;
  const author = teammate ?? bot;

  // your messages stay as compact bubbles
  if (mine) {
    return (
      <div className="group flex animate-msg-in flex-col items-end" data-author="user">
        <div className="max-w-[min(620px,85%)] rounded-[20px] rounded-br-[6px] bg-bubble-user px-4 py-2.5 text-[15px] leading-[1.6] text-ink">
          {/* a trigger's payload is wrapped for the model; the user sees it without the wrapper tags */}
          <Markdown text={withoutWrappers(body.text)} className="md-compact" />
        </div>
        {!message.streaming && <MessageActions message={message} thread={thread} mine />}
      </div>
    );
  }

  // agent replies read like a document: no bubble, a quiet author line
  const thinking = message.streaming && !body.text;
  const result = resultCardFor(message, !!thread.firstTask || thread.teaching === "test" || thread.title.startsWith("⏱"));
  return (
    <div className="group animate-msg-in" data-author="bot">
      {!grouped && (
        <div className="mb-1.5 flex items-center gap-2">
          <CatAvatar bot={author} size={22} state={message.streaming ? "working" : "idle"} />
          <span className="text-[13px] font-semibold text-ink">{author.name}</span>
          {teammate && <span className="rounded-full bg-white/[0.06] px-1.5 text-[10.5px] text-ink-tertiary">teammate</span>}
        </div>
      )}
      <div className="pl-[30px]">
        {!result && !!message.tools?.length && <ToolsFor tools={message.tools} live={!!message.streaming} />}
        {result ? (
          <ResultCard result={result} evidence={<ToolsFor tools={message.tools ?? []} live={false} />} onViewFiles={() => {
            selectThread(thread.id);
            setUi({ right: "computer", rightTab: "files" });
          }}>
            <Markdown text={body.text || "No written summary was returned. Review the recorded steps below."} />
          </ResultCard>
        ) : thinking ? (
          <span className="shimmer-text text-[14px]">
            {message.tools?.some((t) => t.status === "running") ? "Using tools…" : "Thinking…"}
          </span>
        ) : (
          <div className={`max-w-full ${message.streaming ? "stream-caret-last" : ""}`}>
            <Markdown text={body.text} />
          </div>
        )}
        {appCards}
        {!message.streaming && <MessageActions message={message} thread={thread} mine={false} />}
        {!message.streaming && message.suggestions?.length && thread.messages.at(-1)?.id === message.id ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.suggestions.map((s, i) => (
              <button
                key={s}
                type="button"
                onClick={() => void sendUserMessage(s)}
                style={{ animationDelay: `${i * 60}ms` }}
                className="lift animate-tile-in rounded-full bg-white/[0.04] px-3 py-1 text-[12.5px] text-ink-secondary ring-1 ring-white/[0.08] transition hover:bg-white/[0.08] hover:text-ink"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MessageActions({ message, thread, mine }: { message: Message; thread: Thread; mine: boolean }) {
  const connections = useApp((s) => s.connections);
  const subThreads = useApp((s) => s.prefs.features.subThreadContext);
  // copied as the user sees it, without <outside-data> wrapper tags
  const text = message.body.kind === "text" ? withoutWrappers(message.body.text) : "";
  const model = message.model ? resolveModel(message.model, connections).model.label : null;
  return (
    <div className={`mt-0.5 flex h-6 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 ${mine ? "pr-1" : "pl-1"}`}>
      <ActionButton
        label="Copy"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => toast("Copied")).catch(() => undefined);
        }}
      >
        <Copy size={12.5} />
      </ActionButton>
      {!mine && text.trim() && <ListenButton text={text} botId={thread.botId} />}
      <ActionButton label={subThreads ? "Branch into a sub-thread (keeps this context)" : "Branch into a sub-thread"} onClick={() => branchFrom(thread.id, message.id)}>
        <Split size={12.5} />
      </ActionButton>
      {model && !mine && (
        <span className="ml-1 text-[11px] text-ink-tertiary">
          {model}
          {message.cost !== undefined && ` · ${formatUsd(message.cost)}`}
        </span>
      )}
      {!mine && message.tools?.some((t) => t.name === "recall_past_work" || t.name === "playbook_read") && (
        <span
          title={message.tools.some((t) => t.name === "playbook_read") ? "Followed a playbook it wrote earlier" : "Built on its earlier work"}
          className="ml-1.5 flex items-center gap-1 rounded-full bg-accent/12 px-1.5 text-[10.5px] text-accent"
        >
          <History size={10.5} /> {message.tools.some((t) => t.name === "playbook_read") ? "Used a playbook" : "Reused past work"}
        </span>
      )}
      {message.checked && !mine && (
        <span
          title={message.checkNote ? `Still flagged: ${message.checkNote}` : message.checked === "fixed" ? "Fixed after a check" : "Checked against your request"}
          className={`ml-1.5 flex items-center gap-1 rounded-full px-1.5 text-[10.5px] ${message.checked === "flagged" ? "bg-[#f5a524]/15 text-[#f5c46b]" : "bg-[#3ecf8e]/12 text-[#7ee2b8]"}`}
        >
          <ShieldCheck size={10.5} /> {message.checked === "flagged" ? "Flagged by check" : message.checked === "fixed" ? "Fixed after check" : "Checked"}
        </span>
      )}
    </div>
  );
}

function ListenButton({ text, botId }: { text: string; botId: string }) {
  const voice = useApp((s) => s.bots.find((b) => b.id === botId)?.voice);
  const voiceBefore = useApp((s) => s.bots.find((b) => b.id === botId)?.voiceBefore);
  const [playing, setPlaying] = useState(false);
  return (
    <ActionButton
      label={playing ? "Stop reading" : "Listen"}
      onClick={() => {
        if (playing || isSpeaking()) {
          stopSpeaking();
          setPlaying(false);
          return;
        }
        setPlaying(true);
        void speak(text, voice || undefined, undefined, voiceBefore || undefined).finally(() => setPlaying(false));
      }}
    >
      {playing ? <VolumeX size={12.5} /> : <Volume2 size={12.5} />}
    </ActionButton>
  );
}

function ActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid size-6 place-items-center rounded-md text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink"
    >
      {children}
    </button>
  );
}

function HandoffCard({ message }: { message: Message }) {
  const bots = useApp((s) => s.bots);
  const displayName = useApp((s) => s.prefs.displayName);
  const [open, setOpen] = useState(false);
  if (message.body.kind !== "handoff") return null;
  const body = message.body;
  const from = body.fromBotId === "user" ? undefined : bots.find((b) => b.id === body.fromBotId);
  const to = bots.find((b) => b.id === body.toBotId);
  const asking = body.status === "asking";

  return (
    <div className="w-full animate-msg-in">
      <div
        className={`max-w-[min(680px,94%)] overflow-hidden rounded-[14px] bg-panel ring-1 transition-colors ${
          asking ? "ring-accent/30" : body.status === "failed" ? "ring-[#ff6b62]/30" : "ring-white/[0.07]"
        }`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
        >
          <span className="flex items-center -space-x-1.5">
            {from ? <CatAvatar bot={from} size={20} /> : <span className="grid size-5 place-items-center rounded-full bg-[#c9c2b6] text-[9px] font-bold text-[#2a2620] ring-2 ring-card">{(displayName || "Y")[0]}</span>}
            {to && <CatAvatar bot={to} size={20} />}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-secondary">
            <b className="font-medium text-ink">{from?.name ?? (displayName || "You")}</b> asked <b className="font-medium text-ink">{to?.name ?? "a teammate"}</b>
            <span className="text-ink-tertiary"> — {body.question}</span>
          </span>
          {asking ? (
            <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
          ) : body.status === "failed" ? (
            <AlertTriangle size={14} className="shrink-0 text-[#ff6b62]" />
          ) : (
            <Check size={14} strokeWidth={2.6} className="shrink-0 text-[#7ed693]" />
          )}
          <ChevronDown size={14} className={`shrink-0 text-ink-tertiary transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
        </button>
        <div className="collapsible" data-open={open || asking}>
          <div>
            <div className="border-t border-white/[0.06] px-3.5 py-2.5 text-[13.5px] leading-6 text-ink">
              {asking ? (
                <span className="shimmer-text">{to?.name ?? "Teammate"} is working on it…</span>
              ) : body.status === "failed" ? (
                <span className="text-ink-secondary">{to?.name} couldn't answer. Open the thread to see what happened.</span>
              ) : (
                <Markdown text={body.answer || "_(no answer)_"} />
              )}
              <button
                type="button"
                onClick={() => selectThread(body.targetThreadId)}
                className="mt-2 inline-flex items-center gap-1 text-[12px] text-ink-tertiary hover:text-ink"
              >
                Open {to?.name}'s thread <ArrowRight size={11} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const TOOL_LABELS: Record<string, string> = {
  screen_wait: "Waiting for the screen",
  screen_waited: "Waited for the screen",
  request_app_connection: "Offered an app connection",
  web_search: "Searched the web",
  web_fetch: "Read a page",
  fetch_url: "Read a page",
  list_files: "Listed files",
  read_file: "Read",
  write_file: "Wrote",
  canvas_read: "Read a canvas",
  canvas_edit: "Edited a canvas",
};

/** One quiet line ("Read 2 pages · Used Clock") that expands into the detail. */
function ToolSummary({ tools, live }: { tools: ToolActivity[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const running = tools.some((t) => t.status === "running");
  const failed = tools.filter((t) => t.status === "error" || t.status === "denied").length;
  const counts = new Map<string, number>();
  for (const t of tools) {
    const label = TOOL_LABELS[t.name] ?? (t.name.startsWith("mcp_") ? (t.detail?.split(" · ")[0] ? `Used ${t.detail.split(" · ")[0]}` : "Used a tool") : t.name);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts.entries()].map(([label, n]) => (n > 1 ? `${label} ×${n}` : label)).join(" · ");
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full py-1 pl-2 pr-2.5 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.05] hover:text-ink"
      >
        {running || live ? (
          <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
        ) : failed ? (
          <X size={13} strokeWidth={2.6} className="shrink-0 text-[#ff9a93]" />
        ) : (
          <Check size={13} strokeWidth={2.6} className="shrink-0 text-[#7ed693]" />
        )}
        <span className="truncate">{summary}</span>
        {failed > 0 && !running && <span className="shrink-0 text-[#ff9a93]">· {failed} failed</span>}
        <ChevronDown size={13} className={`shrink-0 text-ink-tertiary transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      <div className="collapsible" data-open={open}>
        <div>
          <div className="pt-1.5">
            <ToolChips tools={tools} />
            {open && <ToolResults tools={tools} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What each step answered (saved in short), so a wrong step can be traced. */
function ToolResults({ tools }: { tools: ToolActivity[] }) {
  const [shown, setShown] = useState(false);
  const withResults = tools.filter((t) => t.result);
  if (!withResults.length) return null;
  return (
    <div className="mt-1.5 max-w-full">
      <button type="button" onClick={() => setShown((v) => !v)} aria-expanded={shown} className="text-[11.5px] text-ink-tertiary transition hover:text-ink-secondary">
        {shown ? "Hide what each step returned" : "Show what each step returned"}
      </button>
      {shown && (
        <ol className="mt-1.5 space-y-1.5">
          {withResults.map((t, i) => (
            <li key={t.id} className="rounded-[8px] bg-sunken px-2.5 py-1.5 ring-1 ring-white/[0.05]">
              <p className="text-[11.5px] text-ink-secondary">
                {i + 1}. {TOOL_LABELS[t.name] ?? t.name}
                {t.detail && <span className="ml-1.5 font-mono text-[11px] text-ink-tertiary">{t.detail}</span>}
              </p>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink-tertiary">{withoutWrappers(t.result ?? "")}</pre>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ToolChips({ tools }: { tools: ToolActivity[] }) {
  return (
    <div className="flex max-w-full flex-wrap gap-1.5">
      {tools.map((t) => {
        const label = TOOL_LABELS[t.name] ?? (t.name.startsWith("mcp_") ? "Used" : t.name);
        return (
          <span
            key={t.id}
            title={t.detail ?? t.name}
            className={`flex h-7 max-w-full animate-pop-in items-center gap-1.5 rounded-full px-2.5 text-[12px] ring-1 ${
              t.status === "error" || t.status === "denied"
                ? "bg-[#ff6b62]/[0.08] text-[#ff9a93] ring-[#ff6b62]/20"
                : "bg-sunken text-ink-secondary ring-white/[0.05]"
            }`}
          >
            {t.status === "running" ? (
              <Loader2 size={12} className="shrink-0 animate-spin text-accent" />
            ) : t.status === "done" ? (
              <Check size={12} strokeWidth={2.6} className="shrink-0 text-[#7ed693]" />
            ) : t.status === "held" || t.status === "stopped" ? (
              <Pause size={12} strokeWidth={2.4} className="shrink-0 text-[#f5a524]" />
            ) : (
              <X size={12} strokeWidth={2.6} className="shrink-0" />
            )}
            <span className="shrink-0">{t.status === "denied" ? "Not allowed:" : t.status === "held" ? "Paused, not run:" : t.status === "stopped" ? "Stopped by you:" : label}</span>
            {t.detail && <span className="truncate font-mono text-[11px] text-ink-tertiary">{t.detail}</span>}
          </span>
        );
      })}
    </div>
  );
}

function ApprovalCard({ message }: { message: Message }) {
  const bots = useApp((s) => s.bots);
  const [open, setOpen] = useState(false);
  if (message.body.kind !== "approval") return null;
  const body = message.body;
  const bot = bots.find((b) => b.id === body.botId);
  const live = body.status === "pending" && isApprovalLive(message.id);
  return (
    <div className="w-full animate-msg-in">
      <div className={`max-w-[min(680px,94%)] rounded-[14px] bg-card p-3.5 ring-1 ${live ? "ring-[#f5a524]/40" : "ring-white/[0.06]"}`}>
        <div className="flex items-center gap-2.5">
          {bot && <CatAvatar bot={bot} size={24} />}
          <p className="min-w-0 flex-1 text-[13px] text-ink">
            {body.access ? (
              <>
                <b className="font-medium">{bot?.name ?? "An agent"}</b> needs access in this thread. First step: <span className="font-mono text-[12px]">{body.summary}</span>
              </>
            ) : (
              <>
                <b className="font-medium">{bot?.name ?? "An agent"}</b> wants to: <span className="font-mono text-[12px]">{body.summary}</span>
              </>
            )}
          </p>
          {!live && (
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${body.status === "approved" ? "bg-[#4ade80]/15 text-[#86efac]" : "bg-white/[0.06] text-ink-tertiary"}`}>
              {body.level ? `${accessLabel(body.level)} · this thread` : body.status === "approved" ? "Allowed" : "Declined"}
            </span>
          )}
        </div>
        {body.preview && (
          <>
            <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1.5 text-[11.5px] text-ink-tertiary hover:text-ink">
              {open ? "Hide contents" : "Show contents"}
            </button>
            <div className="collapsible" data-open={open}>
              <div>
                <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-sunken p-2 font-mono text-[11px] text-ink-secondary">{body.preview}</pre>
              </div>
            </div>
          </>
        )}
        {body.held && (
          <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-[17px] text-[#fcd38a]">
            <ShieldAlert size={13} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words">Held because: {body.held.reasons.join(" · ")}</span>
          </p>
        )}
        {live && body.access && <AccessChoices onPick={(level) => resolveAccess(message.id, level)} />}
        {live && !body.access && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" onClick={() => resolveApproval(message.id, true)} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
              Allow
            </button>
            {body.window && (
              <button
                type="button"
                onClick={() => resolveApproval(message.id, true, false, "window")}
                title={`Until this task ends or ${bot?.name ?? "the agent"} moves to another window`}
                className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary ring-1 ring-white/[0.08] hover:bg-white/[0.06] hover:text-ink"
              >
                Allow for this task in this window
              </button>
            )}
            {!!body.held?.allow?.length && (
              <button
                type="button"
                onClick={() => resolveApproval(message.id, true, false, "mine")}
                title={`Adds ${body.held.allow.join(", ")} to Settings → Permissions → Your domains and numbers, and allows this step`}
                className="h-8 max-w-full truncate rounded-[8px] px-3 text-[12.5px] text-ink-secondary ring-1 ring-white/[0.08] hover:bg-white/[0.06] hover:text-ink"
              >
                Always allow {body.held.allow.join(", ")}
              </button>
            )}
            {canAlwaysAllow(message.id) && !body.held && (
              <button
                type="button"
                onClick={() => resolveApproval(message.id, true, true)}
                title={`Don't ask again for ${bot?.name ?? "this agent"} · ${body.action}`}
                className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary ring-1 ring-white/[0.08] hover:bg-white/[0.06] hover:text-ink"
              >
                Always allow
              </button>
            )}
            <button type="button" onClick={() => resolveApproval(message.id, false)} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              Decline
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorCard({ message, threadId }: { message: Message; threadId: string }) {
  const [details, setDetails] = useState(false);
  if (message.body.kind !== "error") return null;
  const { text, detail, pausedBotId } = message.body;
  return (
    <div className="max-w-[min(680px,94%)] animate-msg-in rounded-[14px] bg-[#ff6b62]/[0.07] px-3.5 py-3 ring-1 ring-[#ff6b62]/25">
      <p className="flex items-center gap-2 text-[13.5px] font-medium text-[#ffb1ab]">
        <AlertTriangle size={15} /> {text}
      </p>
      {detail && (
        <>
          <button type="button" onClick={() => setDetails((v) => !v)} className="mt-1 text-[11.5px] text-ink-tertiary hover:text-ink">
            {details ? "Hide details" : "Show details"}
          </button>
          <div className="collapsible" data-open={details}>
            <div>
              <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/30 p-2 font-mono text-[11px] text-ink-secondary">{detail}</pre>
            </div>
          </div>
        </>
      )}
      <div className="mt-2.5 flex gap-2">
        {pausedBotId ? (
          <ResumeButton botId={pausedBotId} threadId={threadId} />
        ) : (
          <>
            <button type="button" onClick={() => retryLast(threadId)} className="flex h-7 items-center gap-1.5 rounded-[7px] bg-white/[0.08] px-2.5 text-[12px] text-ink hover:bg-white/[0.12]">
              <RotateCcw size={12} /> Retry
            </button>
            <button type="button" onClick={() => openSheet("providers")} className="flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              <KeyRound size={12} /> Manage AI accounts
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** A paused agent: resume it and send the message again, in one click. */
function ResumeButton({ botId, threadId }: { botId: string; threadId: string }) {
  const bot = useApp((s) => s.bots.find((b) => b.id === botId));
  if (!bot) return null;
  if (!bot.paused) {
    return (
      <button type="button" onClick={() => retryLast(threadId)} className="flex h-7 items-center gap-1.5 rounded-[7px] bg-white/[0.08] px-2.5 text-[12px] text-ink hover:bg-white/[0.12]">
        <RotateCcw size={12} /> {bot.name} is resumed · Retry
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setPaused(bot.id, false);
        toast(`${bot.name} resumed`);
        retryLast(threadId);
      }}
      className="flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-2.5 text-[12px] font-medium text-accent-ink hover:brightness-110"
    >
      <Play size={12} /> Resume {bot.name} and retry
    </button>
  );
}

const SUGGESTION_ICONS: Record<string, React.ReactNode> = {
  key: <KeyRound size={13.5} strokeWidth={1.9} />,
  mail: <Mail size={13.5} strokeWidth={1.9} />,
  download: <Download size={13.5} strokeWidth={1.9} />,
  users: <Users size={13.5} strokeWidth={1.9} />,
  clock: <Clock size={13.5} strokeWidth={1.9} />,
};

// The order follows the seven keys of the Clowder wordmark.
const crewKeys = ["brody", "pixel", "scout", "tombot", "gitscout", "emailly", "atlas"];

function AgentPortrait({ bot, team }: { bot: Bot; team: boolean }) {
  const bots = useApp((s) => s.bots);
  const avatars = useApp((s) => s.avatar);
  const crew = crewKeys.flatMap((id) => bots.filter((b) => b.id === id && !b.hidden));
  if (team && crew.length === crewKeys.length) {
    return (
      <div className="crew-keys" role="group" aria-label="Choose an agent">
        {crew.map((agent, i) => (
          <button
            key={agent.id}
            type="button"
            aria-label={`Chat with ${agent.name}`}
            title={`${agent.name} \u2014 ${agent.role}`}
            style={{ "--agent-color": agent.from } as React.CSSProperties}
            onClick={() => {
              if (agent.id === bot.id) document.querySelector<HTMLTextAreaElement>(".composer-field")?.focus();
              else selectBot(agent.id);
            }}
          >
            <CatAvatar bot={agent} state={avatars[agent.id]} size={76} full className="crew-character" />
            <span aria-hidden="true" className="crew-keycap">{"clowder"[i]}</span>
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="agent-portrait" aria-hidden="true">
      <CatAvatar bot={bot} state={avatars[bot.id]} size={94} full />
    </div>
  );
}

function Suggestions({ items, featured }: { items: { id: string; label: string; icon: string }[]; featured?: boolean }) {
  const go = (id: string) => {
    if (id.startsWith("automation:")) {
      // a request from the chat, opened in the automation editor already filled in
      const s = getState();
      setUi({ automationDraft: { botId: s.activeBotId, name: "", prompt: "", text: id.slice("automation:".length) } });
      openSheet("automations");
    } else if (id === "providers") openSheet("providers");
    else if (id === "apps") openSheet("apps");
    else if (id === "skills") openSheet("skills");
    else if (id === "team") openSheet("team");
  };
  return (
    <div className={featured ? "welcome-actions" : "flex flex-wrap gap-2 pt-1"}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          onClick={() => go(item.id)}
          style={{ animationDelay: `${Math.min(i, 6) * 40}ms` }}
          className={featured ? "welcome-action animate-rise-in" : "lift flex h-8 animate-tile-in items-center gap-2 rounded-full bg-white/[0.04] px-3 text-[12.5px] font-medium text-ink ring-1 ring-white/[0.08] hover:bg-white/[0.08]"}
        >
          <span className="text-ink-secondary">{SUGGESTION_ICONS[item.icon]}</span>
          {item.label}
          {featured && <ArrowRight size={15} className="ml-auto shrink-0" />}
        </button>
      ))}
    </div>
  );
}

function QuestionCard({ message, threadId, chosen }: { message: Message; threadId: string; chosen?: string }) {
  const [custom, setCustom] = useState("");
  if (message.body.kind !== "question") return null;
  const { title, prompt, hint, options } = message.body;

  return (
    <div className="w-full animate-msg-in">
      <div className="w-full max-w-[min(680px,94%)] rounded-[16px] bg-surface px-4 py-3.5 ring-1 ring-white/[0.05]">
        <div className="flex items-start justify-between gap-4">
          <p className="text-[14.5px] font-medium leading-6 text-ink">{title}</p>
          <button
            type="button"
            onClick={() => dismissQuestion(message.id)}
            aria-label="Dismiss question"
            className="-mr-1 grid size-7 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink"
          >
            <X size={15} strokeWidth={2.2} />
          </button>
        </div>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-secondary">{prompt}</p>
        <ul className="mt-3 space-y-1.5">
          {options.map((option, i) => {
            const active = chosen === option.key;
            return (
              <li key={option.key} className="animate-rise-in" style={{ animationDelay: `${i * 40}ms` }}>
                <button
                  type="button"
                  onClick={() => answerQuestion(threadId, message.id, option.key, option.label)}
                  aria-pressed={active}
                  className={`flex h-10 w-full items-center gap-3 rounded-[10px] px-3 text-left transition ${
                    active ? "bg-accent/15 ring-1 ring-accent/60" : "bg-raised hover:bg-white/[0.12]"
                  }`}
                >
                  <span className={`grid size-6 shrink-0 place-items-center rounded-[6px] text-[11.5px] font-medium ${active ? "bg-accent text-accent-ink" : "bg-black/35 text-ink-secondary"}`}>
                    {option.key}
                  </span>
                  <span className="text-[13.5px] text-ink">{option.label}</span>
                  {active && <Check size={15} strokeWidth={2.6} className="ml-auto text-accent" />}
                </button>
              </li>
            );
          })}
        </ul>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const value = custom.trim();
            if (!value) return;
            answerQuestion(threadId, message.id, "custom", value);
            setCustom("");
          }}
          className="mt-2 flex h-10 items-center rounded-[10px] bg-black/25 px-3 ring-1 ring-white/[0.06] focus-within:ring-white/[0.14]"
        >
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={hint ?? "Type your own answer"}
            aria-label="Type your own answer"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-tertiary"
          />
        </form>
      </div>
    </div>
  );
}

/** Tool steps under a reply. With "Show tool steps" off, only failures show. */
function ToolsFor({ tools, live }: { tools: ToolActivity[]; live: boolean }) {
  const show = useApp((s) => s.prefs.chat?.toolCalls !== false);
  const list = show ? tools : tools.filter((t) => t.status === "error" || t.status === "denied");
  return list.length ? <ToolSummary tools={list} live={live} /> : null;
}
