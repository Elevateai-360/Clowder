import { useState } from "react";
import { ExternalLink, PanelTop, Trash2 } from "lucide-react";
import { closeSheet, setPrefs, toast, uid } from "../state/actions";
import { setUi, useApp } from "../state/store";
import { Sheet } from "./Sheet";

type GroupCmp = (p: { title: string; children: React.ReactNode }) => React.ReactElement;
type RowCmp = (p: { label: string; hint?: string; children: React.ReactNode }) => React.ReactElement;

const MAX_PAGES = 10;
const btn = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const field = "h-8 min-w-0 rounded-[8px] bg-field px-2.5 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25";

function cleanUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim().match(/^[a-z]+:\/\//i) ? raw.trim() : `https://${raw.trim()}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Sidebar: pinned pages, one click away. */
export function PinnedSidebar() {
  const pages = useApp((s) => s.prefs.pinnedPages) ?? [];
  const open = useApp((s) => (s.ui.sheet === "page" ? s.ui.pinnedPageId : null));
  if (!pages.length) return null;
  return (
    <section className="mb-2">
      <p className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Pinned</p>
      <div className="space-y-0.5">
        {pages.map((p) => (
          <button
            key={p.id}
            type="button"
            title={p.url}
            onClick={() => setUi({ sheet: "page", pinnedPageId: p.id })}
            className={`flex h-8 w-full items-center gap-2 rounded-[9px] px-2.5 text-left text-[12.5px] transition ${open === p.id ? "bg-white/[0.08] text-ink" : "text-ink-secondary hover:bg-white/[0.045] hover:text-ink"}`}
          >
            <PanelTop size={13} className="shrink-0 text-ink-tertiary" />
            <span className="truncate">{p.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** A pinned page, shown inside the app. Agents can't see it. */
export function PinnedPageSheet() {
  const id = useApp((s) => s.ui.pinnedPageId);
  const page = useApp((s) => s.prefs.pinnedPages?.find((p) => p.id === id));
  if (!page) return null;
  return (
    <Sheet title={page.title} subtitle={page.url} onClose={closeSheet} width="max-w-[1180px]">
      <div className="space-y-2 p-3">
        <iframe
          src={page.url}
          title={page.title}
          className="h-[68vh] w-full rounded-[10px] bg-white ring-1 ring-white/[0.08]"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
        />
        <div className="flex items-center justify-between gap-3 text-[11.5px] text-ink-tertiary">
          <span>Agents can't see this page. If it stays blank, the site doesn't allow being shown inside other apps.</span>
          <a href={page.url} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1 text-ink-secondary hover:text-ink">
            <ExternalLink size={12} /> Open in browser
          </a>
        </div>
      </div>
    </Sheet>
  );
}

/** Appearance → Pinned pages. */
export function PinnedPagesGroup({ Group, Row }: { Group: GroupCmp; Row: RowCmp }) {
  const pages = useApp((s) => s.prefs.pinnedPages) ?? [];
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Group title="Pinned pages">
      <div className="divide-y divide-white/[0.05]">
        {pages.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-3.5 py-2.5">
            <PanelTop size={14} className="shrink-0 text-ink-tertiary" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] text-ink">{p.title}</span>
              <span className="block truncate text-[11px] text-ink-tertiary">{p.url}</span>
            </span>
            <button type="button" aria-label={`Remove ${p.title}`} title="Remove" onClick={() => setPrefs({ pinnedPages: pages.filter((x) => x.id !== p.id) })} className="grid size-7 place-items-center rounded-md text-ink-tertiary hover:bg-white/[0.06] hover:text-[#ff9a93]">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      <Row label="Add a page" hint="Keep a dashboard or doc one click away in the sidebar. It opens inside the app.">
        <div className="flex flex-wrap gap-1.5">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name" aria-label="Page name" maxLength={40} className={`${field} w-[110px]`} />
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:3000" aria-label="Page address" className={`${field} w-[180px]`} />
          <button
            type="button"
            className={btn}
            disabled={!url.trim() || pages.length >= MAX_PAGES}
            onClick={() => {
              const clean = cleanUrl(url);
              if (!clean) {
                setError("Use a web address that starts with http:// or https://.");
                return;
              }
              const name = title.trim() || new URL(clean).host;
              setPrefs({ pinnedPages: [...pages, { id: uid("page"), title: name.slice(0, 40), url: clean }] });
              setTitle("");
              setUrl("");
              setError(null);
              toast(`${name} pinned to the sidebar`);
            }}
          >
            Pin
          </button>
        </div>
      </Row>
      {error && (
        <p role="alert" className="px-3.5 pb-3 text-[11.5px] text-danger">
          {error}
        </p>
      )}
    </Group>
  );
}
