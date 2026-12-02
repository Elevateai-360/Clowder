import { KeyRound, Network, Rocket, Split, Users } from "lucide-react";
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
  { icon: Users, title: "Agents that talk to each other", text: "Every agent now sees what its teammates are working on, and can hand a question to one of them. Type @ in any chat to pull a teammate in yourself." },
  { icon: Split, title: "Threads and sub-threads", text: "Each agent keeps its own threads. Branch any message into a sub-thread — it starts with the conversation it came from." },
  { icon: KeyRound, title: "Bring your own AI provider", text: "Connect Anthropic, OpenAI, Gemini, OpenRouter, Groq, Mistral, a local Ollama or any OpenAI-compatible endpoint with your own key." },
  { icon: Network, title: "Team map", text: "See the whole team and who has been asking whom." },
];

export function Announcements() {
  return (
    <Sheet title="Announcements" subtitle={`What's new in Clowder ${__APP_VERSION__}`} onClose={closeSheet} width="max-w-[560px]">
      <ul className="space-y-1 p-4">
        {NEWS.map(({ icon: Icon, title, text }, i) => (
          <li key={title} className="flex animate-rise-in gap-3 rounded-[12px] p-3 hover:bg-white/[0.03]" style={{ animationDelay: `${i * 60}ms` }}>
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
        <button type="button" onClick={() => openSheet("providers")} className="h-8 rounded-[8px] bg-accent px-3.5 text-[12.5px] font-medium text-accent-ink hover:brightness-110">
          Connect a provider
        </button>
      </div>
    </Sheet>
  );
}

const SHORTCUTS = [
  ["Enter", "Send"],
  ["Shift + Enter", "New line"],
  ["@", "Ask a teammate"],
  ["Ctrl + ,", "Settings"],
  ["Ctrl + K", "Search agents"],
  ["Ctrl + Shift + N", "New thread"],
  ["Esc", "Close menus and panels"],
  ["/", "Search settings"],
];

export function Help() {
  return (
    <Sheet title="Help" subtitle="Shortcuts and how the team works." onClose={closeSheet} width="max-w-[620px]">
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <section>
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Keyboard</h3>
          <ul className="space-y-1.5">
            {SHORTCUTS.map(([keys, label]) => (
              <li key={keys} className="flex items-center justify-between text-[12.5px]">
                <span className="text-ink-secondary">{label}</span>
                <kbd className="rounded-[5px] border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[11px] text-ink">{keys}</kbd>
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
