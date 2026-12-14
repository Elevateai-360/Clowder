import { useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import { Globe, Trash2 } from "lucide-react";
import { browserKeyFor, type BrowserProfile } from "../lib/browserProfiles";
import { setPrefs, toast, uid } from "../state/actions";
import { setState, useApp } from "../state/store";

type GroupCmp = (p: { title: string; children: React.ReactNode }) => React.ReactElement;
type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const btn = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 min-w-0 rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25";
const MAX = 20;

/** Settings → Desktops & browser → Browser profiles. */
export function BrowserProfilesGroup({ Group, Row }: { Group: GroupCmp; Row: RowCmp }) {
  const profiles = useApp((s) => s.prefs.browserProfiles) ?? [];
  const bots = useApp((s) => s.bots);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const taken = (n: string, except?: string) => profiles.some((p) => p.id !== except && p.name.toLowerCase() === n.toLowerCase());

  const add = () => {
    const n = name.trim().slice(0, 40);
    if (!n) return;
    if (taken(n)) return toast("You already have a profile with that name");
    setPrefs({ browserProfiles: [...profiles, { id: uid("prof"), name: n }] });
    setName("");
    toast(`${n} added. Give it to an agent in its profile, then sign in once in that agent's Browser tab.`);
  };

  const rename = (p: BrowserProfile) => {
    const n = draft.trim().slice(0, 40);
    setEditing(null);
    if (!n || n === p.name) return;
    if (taken(n, p.id)) return toast("You already have a profile with that name");
    setPrefs({ browserProfiles: profiles.map((x) => (x.id === p.id ? { ...x, name: n } : x)) });
  };

  const remove = async (p: BrowserProfile) => {
    if (!(await confirmDialog({ title: `Delete the ${p.name} profile?`, body: "Its logins are erased on this computer, and its agents go back to the shared browser.", confirmLabel: "Delete profile", danger: true }))) return;
    void window.desktop?.browser?.forget?.(browserKeyFor({ id: "", browserProfile: p.id }, [p])).catch(() => undefined);
    setState((st) => ({ bots: st.bots.map((b) => (b.browserProfile === p.id ? { ...b, browserProfile: undefined } : b)) }));
    setPrefs({ browserProfiles: profiles.filter((x) => x.id !== p.id) });
    toast(`${p.name} deleted`);
  };

  return (
    <Group title="Browser profiles">
      <p className="px-3.5 pt-3 text-[12px] leading-5 text-ink-secondary">
        Separate sets of logins, like Work and Personal. Agents on the same profile share its sign-ins; agents on other profiles can't see them.
      </p>
      <div className="divide-y divide-white/[0.05]">
        {profiles.map((p) => {
          const users = bots.filter((b) => b.browserProfile === p.id).map((b) => b.name);
          return (
            <div key={p.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <Globe size={14} className="shrink-0 text-ink-tertiary" />
              <span className="min-w-0 flex-1">
                {editing === p.id ? (
                  <input
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => rename(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") rename(p);
                      if (e.key === "Escape") setEditing(null);
                    }}
                    aria-label="Profile name"
                    maxLength={40}
                    className={`${field} w-full`}
                  />
                ) : (
                  <span className="block truncate text-[12.5px] text-ink">{p.name}</span>
                )}
                <span className="block truncate text-[11px] text-ink-tertiary">{users.length ? `Used by ${users.join(", ")}` : "No agent uses it yet. Give it to one in its profile."}</span>
              </span>
              {editing !== p.id && (
                <button
                  type="button"
                  className="h-7 px-2 text-[11.5px] text-ink-tertiary hover:text-ink"
                  onClick={() => {
                    setDraft(p.name);
                    setEditing(p.id);
                  }}
                >
                  Rename
                </button>
              )}
              <button type="button" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => remove(p)} className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-[#ff9a93]">
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>
      <Row label="Add a profile" hint="Name it for the logins it will hold.">
        <div className="flex gap-1.5">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
            placeholder="Work"
            aria-label="New profile name"
            maxLength={40}
            className={`${field} w-[160px]`}
          />
          <button type="button" className={btn} disabled={!name.trim() || profiles.length >= MAX} onClick={add}>
            Add
          </button>
        </div>
      </Row>
    </Group>
  );
}
