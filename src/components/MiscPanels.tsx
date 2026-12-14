import { useEffect } from "react";
import { MessageSquare, MousePointer2, Rocket, ShieldCheck, Users, Video } from "lucide-react";
import { markAnnouncementsSeen } from "../lib/announcements";
import { closeSheet, openSheet } from "../state/actions";
import { Sheet } from "./Sheet";

export function PublishedApps() {
  return (
    <Sheet title="Published apps" subtitle="Pages and tools your agents have published." onClose={closeSheet} width="max-w-[560px]">
      <div className="flex flex-col items-center px-6 py-12 text-center">
        <span className="grid size-12 animate-pop-in place-items-center rounded-full bg-white/[0.05]">
          <Rocket size={20} className="text-ink-secondary" />
        </span>
        <p className="mt-3 text-[14px] font-medium text-ink">Nothing published yet</p>
        <p className="mt-1 max-w-[360px] text-[12.5px] leading-5 text-ink-secondary">
          Publishing needs a hosting connection, which this local build doesn't include. Anything an agent builds still lands in its working folder.
        </p>
      </div>
    </Sheet>
  );
}

const NEWS = [
  { icon: Video, title: "Meetings, rewritten", text: "Each meeting now reads like a document, with Summary, Transcript and Notes tabs. Summaries are grouped into topics with decisions, action items and open questions, and they no longer fail over a single misquoted line." },
  { icon: Users, title: "Who said what", text: "New recordings keep your microphone and the computer's sound apart, so every line is marked You or Others. Rename them to real names, and click any line to fix it." },
  { icon: MessageSquare, title: "Ask about a meeting", text: "Ask anything about a call, or have your agent draft a follow-up email from it, straight from the meeting page. Your notes are used as context too." },
  { icon: ShieldCheck, title: "Clearer confirmations", text: "Deleting or removing something now asks in Clowder's own dialog, with Cancel ready by default, instead of a system pop-up." },
  { icon: MousePointer2, title: "Cat-paw cursors", text: "A full set of paw cursors for pointing, clicking, typing, dragging and resizing, in white on dark mode and dark on light. Turn it off under Settings → Appearance." },
];

export function Announcements() {
  useEffect(markAnnouncementsSeen, []);
  return (
    <Sheet title="What's new" subtitle={`Clowder ${__APP_VERSION__}`} onClose={closeSheet} width="max-w-[560px]">
      <ul className="px-3 py-2.5">
        {NEWS.map(({ icon: Icon, title, text }, i) => (
          <li key={title} className="flex animate-rise-in gap-3 rounded-[12px] px-3 py-2.5 hover:bg-white/[0.03]" style={{ animationDelay: `${i * 40}ms` }}>
            <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-accent/12 text-accent">
              <Icon size={16} />
            </span>
            <span>
              <span className="block text-[13.5px] font-medium text-ink">{title}</span>
              <span className="mt-0.5 block text-[12.5px] leading-5 text-ink-secondary">{text}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex justify-end border-t border-white/[0.06] p-3">
        <button type="button" onClick={() => openSheet("meetings")} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
          Open Meetings
        </button>
      </div>
    </Sheet>
  );
}

const MAC = /Mac/i.test(navigator.userAgent);
const MOD = MAC ? "⌘" : "Ctrl";

const SHORTCUTS: [string[], string][] = [
  [["Enter"], "Send"],
  [["Shift", "Enter"], "New line"],
  [["@"], "Ask a teammate"],
  [[MOD, "K"], "Search agents"],
  [[MOD, "Shift", "N"], "New thread"],
  [[MOD, "F"], "Find in thread"],
  [[MOD, ","], "Settings"],
  [["/"], "Search settings"],
  [["Ctrl", MAC ? "⌥" : "Alt", "Shift", "R"], "Default look"],
  [["Esc"], "Close menus and panels"],
];

export function Help() {
  return (
    <Sheet title="Help" subtitle="Shortcuts and how the team works." onClose={closeSheet} width="max-w-[620px]">
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <section>
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Keyboard</h3>
          <ul className="space-y-1.5">
            {SHORTCUTS.map(([keys, label]) => (
              <li key={label} className="flex items-center justify-between gap-3 text-[12.5px]">
                <span className="text-ink-secondary">{label}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {keys.map((k) => (
                    <kbd key={k} className="grid h-[22px] min-w-[22px] place-items-center rounded-[5px] border border-white/10 bg-white/[0.04] px-1.5 text-[11px] font-medium text-ink">{k}</kbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-2.5 text-[12.5px] leading-5 text-ink-secondary">
          <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">How agents work together</h3>
          <p><b className="text-ink">Shared context.</b> Each agent's prompt includes a short digest of what every teammate is doing.</p>
          <p><b className="text-ink">Hand-offs.</b> An agent can ask a teammate; the question opens a thread on the teammate's side and the answer comes back as a card.</p>
          <p><b className="text-ink">@mentions.</b> Mention a teammate in any chat to ask them directly — the current agent then uses their answer.</p>
          <p><b className="text-ink">Sub-threads.</b> Branch from any message. The sub-thread inherits the conversation up to that point.</p>
        </section>
      </div>
    </Sheet>
  );
}
