import type { ReactNode } from "react";
import { AlertTriangle, ClipboardCheck, FileText, FolderOpen } from "lucide-react";
import type { ResultCardData } from "../lib/resultCard";

export function ResultCard({ result, children, evidence, onViewFiles }: { result: ResultCardData; children: ReactNode; evidence: ReactNode; onViewFiles: () => void }) {
  const Icon = result.attention ? AlertTriangle : ClipboardCheck;
  return (
    <section aria-label="Work result" className="min-w-0 overflow-hidden rounded-[14px] bg-card ring-1 ring-white/[0.08]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-3">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          <Icon size={15} className={result.attention ? "text-danger" : "text-accent"} />
          Result
        </h3>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${result.attention ? "bg-danger/10 text-danger" : "bg-accent/10 text-accent"}`}>
          {result.label}
        </span>
      </header>
      <div className="space-y-3 p-4">
        {result.notes.length > 0 && (
          <div className="rounded-[10px] bg-danger/5 p-3 ring-1 ring-danger/15">
            <p className="text-[12px] font-medium text-ink">Review needed</p>
            <ul className="mt-1 list-disc space-y-1 break-words pl-4 text-[12px] leading-5 text-ink-secondary">
              {result.notes.map((note, i) => <li key={i}>{note}</li>)}
            </ul>
          </div>
        )}
        <div className="min-w-0 break-words">{children}</div>
        {result.files.length > 0 && (
          <div className="rounded-[10px] bg-sunken p-3 ring-1 ring-white/[0.05]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[12px] font-medium text-ink">Files produced</h4>
              <button type="button" onClick={onViewFiles} className="inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 text-[12px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                <FolderOpen size={13} /> View files
              </button>
            </div>
            <ul className="mt-1.5 space-y-1.5">
              {result.files.map((file) => <li key={file} className="flex items-start gap-2 text-[12px] text-ink-secondary"><FileText size={13} className="mt-0.5 shrink-0 text-ink-tertiary" /><code className="min-w-0 break-all">{file}</code></li>)}
            </ul>
          </div>
        )}
      </div>
      {result.steps > 0 && (
        <footer className="border-t border-white/[0.06] px-4 pb-1 pt-3">
          <p className="mb-1 text-[11px] font-medium text-ink-tertiary">{result.steps} recorded {result.steps === 1 ? "step" : "steps"} · Steps &amp; evidence</p>
          {evidence}
        </footer>
      )}
    </section>
  );
}
