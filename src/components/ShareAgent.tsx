import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Lock, Loader2, Send, ShieldCheck, Undo2 } from "lucide-react";
import { closeSheet, toast } from "../state/actions";
import { getState, useApp } from "../state/store";
import { buildAgentPayload, normalizeEmail, SHARE_PARTS, type SharePart, type ShareSummary } from "../lib/agentSnapshot";
import type { SentShare } from "../desktop";
import { CatAvatar } from "./CatAvatar";
import { Sheet } from "./Sheet";
import { useAccount } from "./SignIn";
import { ago } from "./ThreadTree";

const DOWNLOAD = "https://github.com/Barry-Anil/tombot/releases/latest";
const card = "rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]";
const btn = "h-8 rounded-[8px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.12] transition hover:bg-white/[0.06] disabled:opacity-40";
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);
const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

const PART_INFO: Record<SharePart, { label: string; describe: (s: ShareSummary) => string; note?: string }> = {
  threads: { label: "Past threads", describe: (s) => `${plural(s.threads, "thread")}, ${plural(s.messages, "message")}.`, note: "Everything said in them goes too." },
  memory: { label: "Memory", describe: (s) => (s.memoryLines || s.memoryTopics ? `${plural(s.memoryLines, "line")} of notes, ${plural(s.memoryTopics, "topic")}.` : "No notes yet.") },
  learning: { label: "Lessons and playbooks", describe: (s) => `${plural(s.lessons, "lesson")}, ${plural(s.playbooks, "playbook")}.` },
  automations: { label: "Automations", describe: (s) => `${plural(s.automations, "automation")}, arriving switched off.` },
  files: { label: "Files it wrote", describe: (s) => `${plural(s.files, "file")}${s.skippedFiles ? ` (${s.skippedFiles} left out: missing, binary or too big)` : ""}.` },
};

/** Share agent: send a copy of one agent, with its past work, to a teammate's Google account. */
export function ShareAgent() {
  const botId = useApp((s) => s.ui.editingBotId);
  const bot = useApp((s) => s.bots.find((b) => b.id === botId));
  const skills = useApp((s) => s.skills);
  const account = useAccount();
  const api = window.desktop?.share;

  const [email, setEmail] = useState("");
  const [parts, setParts] = useState<SharePart[]>(SHARE_PARTS);
  const [summary, setSummary] = useState<ShareSummary | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentShare | null>(null);
  const [history, setHistory] = useState<SentShare[] | null>(null);

  const canShare = !!api && !!account?.configured && !!account.user;
  const recipient = normalizeEmail(email);
  const toSelf = !!recipient && recipient === account?.user?.email;

  // what would go, recounted when the choice of parts changes
  useEffect(() => {
    if (!api || !bot) return;
    let live = true;
    setPreviewError(null);
    try {
      const payload = buildAgentPayload(getState(), bot.id, parts);
      void api
        .preview(payload, parts)
        .then((s) => live && setSummary(s))
        .catch((e: unknown) => live && setPreviewError(cleanError(e)));
    } catch (e) {
      setPreviewError(cleanError(e));
    }
    return () => {
      live = false;
    };
  }, [api, bot, parts]);

  const loadHistory = () => {
    if (!canShare) return;
    void api!
      .listSent()
      .then(setHistory)
      .catch(() => setHistory([]));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadHistory, [canShare]);

  const mySkills = useMemo(() => (bot ? skills.filter((s) => bot.skills.includes(s.id)) : []), [bot, skills]);

  if (!bot) return null;

  const send = async () => {
    if (!api || !recipient) return;
    setSending(true);
    setSendError(null);
    try {
      const payload = buildAgentPayload(getState(), bot.id, parts);
      const row = await api.send(payload, parts, recipient);
      setSent(row);
      loadHistory();
    } catch (e) {
      setSendError(cleanError(e));
    } finally {
      setSending(false);
    }
  };

  const invite = sent
    ? `Hi! I've shared my Clowder agent "${bot.name}" with you, along with its past work.\n\n1. Install Clowder: ${DOWNLOAD}\n2. Sign in with your Google account (${sent.recipient_email})\n3. Open your Inbox and choose "Add to my team".`
    : "";

  const toggle = (p: SharePart) => setParts((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : SHARE_PARTS.filter((x) => x === p || cur.includes(x))));

  return (
    <Sheet title={`Share ${bot.name}`} subtitle="Send a copy to a teammate's Google account. They get their own copy; yours stays as it is." onClose={closeSheet} width="max-w-[620px]">
      <div className="space-y-4 p-5">
        {!api ? (
          <p className="text-[12.5px] text-ink-tertiary">Sharing agents needs the desktop app.</p>
        ) : !account?.configured ? (
          <p className="text-[12.5px] text-ink-tertiary">Sharing isn't set up in this build of Clowder.</p>
        ) : !account.user ? (
          <p className="text-[12.5px] text-ink-tertiary">Sign in to share agents.</p>
        ) : sent ? (
          <div className={`${card} space-y-3`}>
            <p className="flex items-center gap-2 text-[14px] font-medium text-ink">
              <span className="grid size-6 place-items-center rounded-full bg-emerald-400/15 text-emerald-300">
                <Check size={14} />
              </span>
              {bot.name} is on its way to {sent.recipient_email}
            </p>
            <p className="text-[12.5px] leading-5 text-ink-secondary">
              It shows up in their Inbox when they open Clowder signed in with that Google account. If they don't have Clowder yet, send them this:
            </p>
            <pre className="whitespace-pre-wrap rounded-[10px] bg-black/30 p-3 font-sans text-[12px] leading-5 text-ink-secondary">{invite}</pre>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(invite)
                    .then(() => toast("Invite copied"))
                    .catch(() => toast("Couldn't copy"))
                }
              >
                <span className="flex items-center gap-1.5">
                  <Copy size={13} /> Copy invite
                </span>
              </button>
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setSent(null);
                  setEmail("");
                }}
              >
                Share with someone else
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <CatAvatar bot={bot} size={40} state="idle" />
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium text-ink">{bot.name}</p>
                <p className="truncate text-[12px] text-ink-tertiary">{bot.role}</p>
              </div>
            </div>

            <label className="block">
              <span className="mb-1.5 block text-[12.5px] text-ink">Teammate's Google email</span>
              <input
                type="email"
                value={email}
                autoFocus
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && recipient && !sending) void send();
                }}
                placeholder="name@gmail.com"
                aria-invalid={!!email && !recipient}
                className="h-10 w-full rounded-[9px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
              />
              {email && !recipient && <span className="mt-1 block text-[11.5px] text-danger">That doesn't look like an email address.</span>}
              {toSelf && <span className="mt-1 block text-[11.5px] text-ink-tertiary">That's you. Handy for moving an agent to another computer.</span>}
            </label>

            <div className={card}>
              <p className="mb-2 text-[12.5px] text-ink">What goes with it</p>
              <ul className="space-y-1">
                <li className="flex items-start gap-2.5 rounded-[8px] px-1.5 py-1.5">
                  <Lock size={13} className="mt-0.5 shrink-0 text-ink-tertiary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] text-ink">Profile (always)</span>
                    <span className="block text-[11.5px] text-ink-tertiary">
                      Name, look, role, instructions, model choice, {plural(mySkills.length, "skill")}
                      {bot.commands?.length ? `, ${plural(bot.commands.length, "/command")}` : ""}.
                    </span>
                  </span>
                </li>
                {SHARE_PARTS.map((p) => {
                  const on = parts.includes(p);
                  const info = PART_INFO[p];
                  return (
                    <li key={p}>
                      <label className="flex cursor-pointer items-start gap-2.5 rounded-[8px] px-1.5 py-1.5 transition hover:bg-white/[0.04]">
                        <input type="checkbox" checked={on} onChange={() => toggle(p)} className="mt-0.5 accent-[var(--color-accent)]" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12.5px] text-ink">{info.label}</span>
                          <span className="block text-[11.5px] text-ink-tertiary">
                            {!on ? "Left out." : summary ? info.describe(summary) : "Counting…"}
                            {on && info.note ? ` ${info.note}` : ""}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="flex items-start gap-2 text-[11.5px] leading-4 text-ink-tertiary">
              <ShieldCheck size={14} className="mt-px shrink-0" />
              <span>
                Never included: your API keys, app logins, MCP tokens, budget or spending.
                {summary?.redactions ? ` ${plural(summary.redactions, "thing")} that looked like a key or password will be removed.` : ""} They use their own AI accounts.
              </span>
            </div>

            {previewError && <p className="text-[12px] text-danger">{previewError}</p>}
            {sendError && (
              <p role="alert" className="text-[12px] text-danger">
                {sendError}
              </p>
            )}

            <div className="flex items-center justify-between gap-3">
              <span className="text-[11.5px] tabular-nums text-ink-tertiary">{summary ? `${mb(summary.bytes)} packed` : ""}</span>
              <button
                type="button"
                disabled={!recipient || sending || !summary}
                onClick={() => void send()}
                className="flex h-9 items-center gap-2 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-40"
              >
                {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {sending ? "Sending…" : `Share ${bot.name}`}
              </button>
            </div>
          </>
        )}

        {canShare && history && history.length > 0 && (
          <div className="border-t border-white/[0.06] pt-4">
            <p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-tertiary">Shared by you</p>
            <ul className="max-h-[220px] divide-y divide-white/[0.05] overflow-y-auto">
              {history.map((h) => (
                <SentRow key={h.id} share={h} onRevoked={loadHistory} />
              ))}
            </ul>
          </div>
        )}
      </div>
    </Sheet>
  );
}

const when = (iso: string) => {
  const a = ago(Date.parse(iso));
  return a === "now" ? "just now" : `${a} ago`;
};

const STATUS: Record<SentShare["status"], { text: string; cls: string }> = {
  pending: { text: "waiting", cls: "text-amber-300" },
  accepted: { text: "added", cls: "text-emerald-300" },
  declined: { text: "declined", cls: "text-ink-tertiary" },
  revoked: { text: "taken back", cls: "text-ink-tertiary" },
};

function SentRow({ share, onRevoked }: { share: SentShare; onRevoked: () => void }) {
  const [busy, setBusy] = useState(false);
  const st = STATUS[share.status];
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-ink">
          {share.agent_name} <span className="text-ink-tertiary">→</span> {share.recipient_email}
        </span>
        <span className="block text-[11px] text-ink-tertiary">
          {when(share.created_at)} · {mb(share.size_bytes)} · <span className={st.cls}>{st.text}</span>
        </span>
      </span>
      {share.status === "pending" && (
        <button
          type="button"
          disabled={busy}
          title="Take it back before they add it"
          onClick={() => {
            if (!window.confirm(`Take back ${share.agent_name} from ${share.recipient_email}? They won't be able to add it.`)) return;
            setBusy(true);
            void window.desktop?.share
              ?.revoke(share.id)
              .then(() => {
                toast("Share taken back");
                onRevoked();
              })
              .catch((e: unknown) => toast(cleanError(e)))
              .finally(() => setBusy(false));
          }}
          className="flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary ring-1 ring-white/[0.1] transition hover:text-ink disabled:opacity-40"
        >
          <Undo2 size={12} /> Take back
        </button>
      )}
    </li>
  );
}
