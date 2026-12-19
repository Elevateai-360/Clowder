import { ArrowDownLeft, Anchor, CheckCircle2, CircleHelp, Gift, Inbox, Loader2, Maximize2, MessageSquare, Minimize2, ShieldAlert, UserPlus, X } from "lucide-react";
import { useState } from "react";
import { selectThread, toast } from "../state/actions";
import { useInbox, type InboxItem } from "../state/selectors";
import { setUi, useApp } from "../state/store";
import { acceptShare, declineShare } from "../state/sharing";
import { respondCrewInvite } from "../state/crew";
import type { InviteToMe } from "../lib/crew";
import type { ReceivedShare } from "../desktop";
import { CatAvatar } from "./CatAvatar";
import { ago } from "./ThreadTree";

export function InboxPanel({ sheet }: { sheet: boolean }) {
  const { needs, replies, finished, shares, crewInvites } = useInbox();
  const bots = useApp((s) => s.bots);
  const [wide, setWide] = useState(false);
  const nameOf = (id: string) => bots.find((b) => b.id === id);
  const empty = !needs.length && !replies.length && !shares.length && !crewInvites.length;
  const total = needs.length + replies.length + shares.length + crewInvites.length;

  return (
    <aside
      aria-label="Inbox"
      data-drawer=""
      className={
        sheet
          ? "absolute inset-y-0 right-0 z-40 flex w-full max-w-[460px] animate-panel-in flex-col border-l border-white/[0.08] bg-rail shadow-2xl"
          : `flex h-full shrink-0 animate-panel-in flex-col border-l border-white/[0.055] bg-rail transition-[width] duration-300 ${wide ? "w-[520px]" : "w-[340px]"}`
      }
    >
      <header className="flex min-h-[60px] shrink-0 items-center gap-2 border-b border-white/[0.07] px-4">
        <Inbox size={15} className="text-ink-secondary" />
        <h2 className="flex flex-1 items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
          Inbox
          {total > 0 && <span className="rounded-full bg-white/[0.08] px-1.5 text-[11px] font-medium leading-[18px] tabular-nums text-ink-secondary">{total}</span>}
        </h2>
        {!sheet && (
          <button type="button" onClick={() => setWide((v) => !v)} aria-label={wide ? "Narrow inbox" : "Widen inbox"} className="grid size-8 place-items-center rounded-lg text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        <button type="button" onClick={() => setUi({ right: null })} aria-label="Close inbox" className="grid size-8 place-items-center rounded-lg text-ink-tertiary hover:bg-white/[0.06] hover:text-ink">
          <X size={16} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {empty && (
          <div className="panel-feature mx-2 mt-4 flex animate-rise-in flex-col items-center rounded-2xl bg-card px-5 py-10 text-center ring-1 ring-white/[0.07]">
            <span className="panel-icon"><CheckCircle2 size={20} /></span>
            <p className="mt-2 text-[13.5px] font-medium text-ink">You're all caught up</p>
            <p className="mt-1 text-[12px] leading-5 text-ink-secondary">Approvals, questions, completed work and team invitations will appear here.</p>
          </div>
        )}

        {crewInvites.length > 0 && (
          <Section title="Crew invites" count={crewInvites.length}>
            <div className="space-y-2 px-0.5">
              {crewInvites.map((inv, i) => (
                <CrewInviteCard key={inv.id} invite={inv} index={i} />
              ))}
            </div>
          </Section>
        )}
        {shares.length > 0 && (
          <Section title="Shared with you" count={shares.length}>
            <div className="space-y-2 px-0.5">
              {shares.map((sh, i) => (
                <SharedCard key={sh.id} share={sh} index={i} />
              ))}
            </div>
          </Section>
        )}
        {needs.length > 0 && (
          <Section title="Needs you" count={needs.length} tone="attention">
            {needs.map((item, i) => (
              <ItemRow key={item.message.id} item={item} index={i} bot={nameOf(item.thread.botId)} />
            ))}
          </Section>
        )}
        {replies.length > 0 && (
          <Section title="New replies" count={replies.length}>
            {replies.map((item, i) => (
              <ItemRow key={item.message.id} item={item} index={i} bot={nameOf(item.thread.botId)} />
            ))}
          </Section>
        )}
        {finished.length > 0 && (
          <Section title="Finished" count={finished.length}>
            {finished.map((t, i) => {
              const bot = nameOf(t.botId);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => selectThread(t.id)}
                  style={{ animationDelay: `${i * 25}ms` }}
                  className="lift flex w-full animate-rise-in items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left hover:bg-white/[0.045]"
                >
                  <CheckCircle2 size={14} className="shrink-0 text-ink-tertiary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] text-ink">{t.title}</span>
                    <span className="block text-[11px] text-ink-tertiary">{bot?.name} · {ago(t.at)} ago</span>
                  </span>
                </button>
              );
            })}
          </Section>
        )}
      </div>
    </aside>
  );
}

function Section({ title, count, tone, children }: { title: string; count?: number; tone?: "attention"; children: React.ReactNode }) {
  return (
    <section className="mt-3 first:mt-1">
      <p className={`flex items-center gap-1.5 px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] ${tone === "attention" ? "text-[#f5a524]" : "text-ink-tertiary"}`}>
        {tone === "attention" && <span aria-hidden className="size-1.5 rounded-full bg-[#f5a524]" />}
        {title}
        {count !== undefined && <span className="font-medium tabular-nums opacity-70">{count}</span>}
      </p>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

/**
 * A short, readable preview. Agents sometimes reply with JSON (meeting
 * summaries), optionally fenced or prefixed with "json": show its overview
 * instead of the raw object. Markdown marks and line breaks are flattened.
 */
export function previewText(raw: string): string {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").replace(/^json\s*(?=[{[])/i, "").trim();
  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed) as Record<string, unknown>;
      const pick = ["overview", "summary", "message", "text", "answer"].map((k) => data[k]).find((v) => typeof v === "string" && v.trim());
      if (typeof pick === "string") {
        const actions = Array.isArray(data.actions) ? data.actions.length : 0;
        return `${actions ? `${actions} action item${actions === 1 ? "" : "s"} · ` : ""}${pick.trim()}`;
      }
    } catch {
      /* not JSON after all: fall through to plain text */
    }
  }
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function ItemRow({ item, index, bot }: { item: InboxItem; index: number; bot?: import("../types").Bot }) {
  const body = item.message.body;
  const text = body.kind === "text" ? body.text : body.kind === "question" ? body.prompt : body.kind === "approval" ? `Wants to: ${body.summary}` : "";
  const Icon = item.kind === "question" ? CircleHelp : item.kind === "approval" ? ShieldAlert : item.kind === "handoff" ? ArrowDownLeft : MessageSquare;
  const attention = item.kind === "question" || item.kind === "approval";
  const label = item.kind === "question" ? "Question" : item.kind === "approval" ? "Needs your OK" : item.kind === "handoff" ? "Hand-off" : null;
  return (
    <button
      type="button"
      onClick={() => selectThread(item.thread.id)}
      style={{ animationDelay: `${index * 25}ms` }}
      className={`lift relative flex w-full animate-rise-in items-start gap-2.5 rounded-[10px] px-2.5 py-2.5 text-left transition ${attention ? "bg-[#f5a524]/[0.06] ring-1 ring-[#f5a524]/20 hover:bg-[#f5a524]/[0.1]" : "hover:bg-white/[0.045]"}`}
    >
      {bot ? <CatAvatar bot={bot} size={28} /> : <span className="size-7" />}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5 text-[12.5px]">
          <span className="shrink-0 font-medium text-ink">{bot?.name}</span>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-tertiary">{item.thread.title}</span>
          <span className="shrink-0 text-[10.5px] tabular-nums text-ink-tertiary">{ago(item.message.at)}</span>
        </span>
        {label && (
          <span className={`mt-0.5 inline-flex items-center gap-1 text-[10.5px] font-medium ${attention ? "text-[#f5a524]" : "text-ink-tertiary"}`}>
            <Icon size={11} /> {label}
          </span>
        )}
        {/* no `block` here: it overrides line-clamp's display and the preview never clamps */}
        <span className="mt-0.5 line-clamp-2 text-[12px] leading-[17px] text-ink-secondary">{previewText(text)}</span>
      </span>
    </button>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** An invite to join a crew: Join / Decline. */
function CrewInviteCard({ invite, index }: { invite: InviteToMe; index: number }) {
  const [busy, setBusy] = useState<"join" | "decline" | null>(null);
  const from = invite.captainName || invite.captainEmail || "A captain";
  const sent = ago(Date.parse(invite.createdAt));
  const run = async (kind: "join" | "decline") => {
    setBusy(kind);
    try {
      const ok = await respondCrewInvite(invite.id, kind === "join");
      if (ok) toast(kind === "join" ? `You joined ${invite.crewName}.` : `Declined the invite to ${invite.crewName}.`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div style={{ animationDelay: `${index * 25}ms` }} className="animate-rise-in rounded-[12px] bg-accent/[0.07] p-3 ring-1 ring-accent/25">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
          <Anchor size={14} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] leading-5 text-ink">
            <span className="font-medium">{from}</span> invited you to the crew <span className="font-medium">{invite.crewName}</span>
          </span>
          <span className="block text-[11px] text-ink-tertiary">{sent === "now" ? "just now" : `${sent} ago`}</span>
        </span>
      </div>
      <div className="mt-2.5 flex items-center gap-1.5">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void run("join")}
          className="flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-50"
        >
          {busy === "join" && <Loader2 size={12} className="animate-spin" />}
          {busy === "join" ? "Joining…" : "Join"}
        </button>
        <button type="button" disabled={!!busy} onClick={() => void run("decline")} className="h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary ring-1 ring-white/[0.1] transition hover:text-ink disabled:opacity-50">
          {busy === "decline" ? "Declining…" : "Decline"}
        </button>
      </div>
    </div>
  );
}

/** An agent a teammate shared: what's in it, and Add / Decline. */
function SharedCard({ share, index }: { share: ReceivedShare; index: number }) {
  const [busy, setBusy] = useState<"add" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const s = share.summary ?? ({} as ReceivedShare["summary"]);
  const from = share.owner_name || share.owner_email;
  const inside = [
    s.threads ? plural(s.threads, "past thread") : "",
    s.memoryLines || s.memoryTopics ? "memory notes" : "",
    s.lessons ? plural(s.lessons, "lesson") : "",
    s.playbooks ? plural(s.playbooks, "playbook") : "",
    s.automations ? plural(s.automations, "automation") : "",
    s.files ? plural(s.files, "file") : "",
  ].filter(Boolean);

  const run = (kind: "add" | "decline") => {
    setBusy(kind);
    setError(null);
    const task = kind === "add" ? acceptShare(share).then(() => setUi({ right: null })) : declineShare(share);
    void task.catch((e: unknown) => setError(cleanError(e))).finally(() => setBusy(null));
  };

  return (
    <div style={{ animationDelay: `${index * 25}ms` }} className="animate-rise-in rounded-[12px] bg-accent/[0.07] p-3 ring-1 ring-accent/25">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
          <Gift size={14} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] leading-5 text-ink">
            <span className="font-medium">{from}</span> shared <span className="font-medium">{share.agent_name}</span> with you
          </span>
          <span className="block text-[11px] text-ink-tertiary">
            {ago(Date.parse(share.created_at))} ago{share.status === "accepted" ? " · accepted, not added on this computer yet" : ""}
          </span>
        </span>
      </div>
      <p className="mt-2 text-[11.5px] leading-4 text-ink-secondary">
        {inside.length ? `Comes with ${inside.join(", ")}.` : "Its profile and skills."} It becomes your own copy.
      </p>
      {open && (
        <p className="mt-2 rounded-[8px] bg-black/25 p-2 text-[11px] leading-4 text-ink-tertiary">
          From {share.owner_email}. It uses your AI accounts, not theirs, and its automations arrive switched off. Look over its instructions after adding it: it follows them with your tools.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-2.5 flex items-center gap-1.5">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => run("add")}
          className="flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-50"
        >
          {busy === "add" ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />}
          {busy === "add" ? "Adding…" : "Add to my team"}
        </button>
        {share.status === "pending" && (
          <button type="button" disabled={!!busy} onClick={() => run("decline")} className="h-7 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary ring-1 ring-white/[0.1] transition hover:text-ink disabled:opacity-50">
            {busy === "decline" ? "Declining…" : "Decline"}
          </button>
        )}
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="ml-auto text-[11px] text-ink-tertiary hover:text-ink">
          {open ? "Less" : "Details"}
        </button>
      </div>
    </div>
  );
}
