import { Check, Library, Loader2, RefreshCw, UserPlus } from "lucide-react";
import { confirmDialog } from "./ConfirmDialog";
import { useEffect, useState } from "react";
import { libraryStatus } from "../lib/library";
import { closeSheet } from "../state/actions";
import { useCrewPlan } from "../state/crew";
import { addFromLibrary, refreshLibrary, removeFromLibrary, updateFromLibrary, useLibrary, useLibraryAvailable } from "../state/library";
import { useApp } from "../state/store";
import type { LibraryEntry } from "../desktop";
import { Sheet } from "./Sheet";
import { useAccount } from "./SignIn";
import { ago } from "./ThreadTree";

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const cleanError = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong.");

/** The paid crew's shelf of agents: one card each, with Add / Added / Update. */
export function CrewLibrary() {
  const entries = useLibrary();
  const available = useLibraryAvailable();
  const plan = useCrewPlan();
  const account = useAccount();
  const [checked, setChecked] = useState(entries.length > 0);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    void refreshLibrary().then((ok) => {
      setUnreachable(!ok);
      setChecked(true);
    });
  }, []);

  // left the crew, or it stopped paying: the library goes away
  useEffect(() => {
    if (!available) closeSheet();
  }, [available]);

  const captain = plan?.crew?.role === "owner";
  const me = account?.user?.id ?? null;

  return (
    <Sheet title="Crew library" subtitle="Agents your crewmates published. Adding one gives you your own copy." onClose={closeSheet} width="max-w-[600px]">
      {entries.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-12 text-center">
          <span className="grid size-12 animate-pop-in place-items-center rounded-full bg-white/[0.05]">
            {checked ? <Library size={20} className="text-ink-secondary" /> : <Loader2 size={20} className="animate-spin text-ink-secondary" />}
          </span>
          <p className="mt-3 max-w-[360px] text-[13px] leading-5 text-ink-secondary">
            {!checked
              ? "Checking the crew library…"
              : unreachable
                ? "Couldn't reach the crew library. Check your connection and try again."
                : "Nothing in the crew library yet. Publish an agent from its Share window."}
          </p>
        </div>
      ) : (
        <ul className="space-y-2 p-4">
          {entries.map((entry, i) => (
            <LibraryCard key={entry.id} entry={entry} index={i} canRemove={captain || (!!me && entry.publisher_id === me)} />
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function LibraryCard({ entry, index, canRemove }: { entry: LibraryEntry; index: number; canRemove: boolean }) {
  const bots = useApp((s) => s.bots);
  const status = libraryStatus(entry, bots);
  const [busy, setBusy] = useState<"add" | "update" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = entry.agent_name;
  const by = entry.publisher_name || entry.publisher_email;
  const when = ago(Date.parse(entry.updated_at));

  const s = entry.summary ?? ({} as LibraryEntry["summary"]);
  const inside = [
    s.threads ? plural(s.threads, "past thread") : "",
    s.memoryLines || s.memoryTopics ? "memory notes" : "",
    s.lessons ? plural(s.lessons, "lesson") : "",
    s.playbooks ? plural(s.playbooks, "playbook") : "",
    s.automations ? plural(s.automations, "automation") : "",
    s.files ? plural(s.files, "file") : "",
  ].filter(Boolean);

  const run = async (kind: "add" | "update" | "remove") => {
    if (kind === "remove" && !(await confirmDialog({ title: `Remove ${name} from the crew library?`, body: "Copies crewmates already added stay theirs.", confirmLabel: "Remove", danger: true }))) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === "add") {
        await addFromLibrary(entry);
        closeSheet(); // the new agent is open now
        return;
      }
      if (kind === "update") {
        if (status.botId) await updateFromLibrary(entry, status.botId);
      } else await removeFromLibrary(entry); // toasts its own failure
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li style={{ animationDelay: `${index * 25}ms` }} className="animate-rise-in rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.07]">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 text-[12.5px] font-semibold text-accent" aria-hidden>
          {name.trim().charAt(0).toUpperCase() || "?"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-5 text-ink" title={name}>
            {name}
          </span>
          <span className="block truncate text-[11.5px] text-ink-secondary" title={entry.publisher_email}>
            by {by}
          </span>
          <span className="block text-[11px] text-ink-tertiary">
            Version {entry.version} · {when === "now" ? "updated just now" : `updated ${when} ago`}
            {status.kind === "update" && <span className="font-medium text-accent"> · Update available</span>}
          </span>
        </span>
      </div>
      <p className="mt-2 text-[11.5px] leading-4 text-ink-secondary">{inside.length ? `Comes with ${inside.join(", ")}.` : "Its profile and skills."}</p>
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-danger">
          {error}
        </p>
      )}
      {(status.kind !== "mine" || canRemove) && (
        <div className="mt-2.5 flex items-center gap-1.5">
          {status.kind === "add" && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void run("add")}
              aria-label={`Add ${name}`}
              className="flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-50"
            >
              {busy === "add" ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />}
              {busy === "add" ? "Adding…" : "Add"}
            </button>
          )}
          {status.kind === "added" && (
            <button type="button" disabled aria-label={`${name} is added`} className="flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] text-ink-tertiary ring-1 ring-white/[0.08]">
              <Check size={12} />
              Added
            </button>
          )}
          {status.kind === "update" && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void run("update")}
              aria-label={`Update ${name} to version ${entry.version}`}
              className="flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:opacity-50"
            >
              {busy === "update" ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              {busy === "update" ? "Updating…" : "Update"}
            </button>
          )}
          {canRemove && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void run("remove")}
              aria-label={`Remove ${name} from library`}
              className="ml-auto flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink disabled:opacity-50"
            >
              {busy === "remove" && <Loader2 size={12} className="animate-spin" />}
              {busy === "remove" ? "Removing…" : "Remove from library"}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
