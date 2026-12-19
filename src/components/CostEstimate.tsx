import { AlertTriangle } from "lucide-react";
import { describeForecast, type Forecast } from "../lib/costForecast";
import type { Automation } from "../types";

/** The automation editor's "Estimated cost" section: the estimate, what it's based on, and budget warnings. */
export function CostEstimate({ forecast, automation, botName }: { forecast: Forecast; automation: Pick<Automation, "trigger" | "externalWatch">; botName: string }) {
  const { line, note, warnings } = describeForecast(forecast, automation, botName);
  return (
    <section>
      <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-tertiary">Estimated cost</p>
      <p className="text-[13px] tabular-nums text-ink">{line}</p>
      {note && <p className="mt-0.5 text-[11.5px] leading-5 text-ink-tertiary">{note}</p>}
      {warnings.length > 0 && (
        <div role="status" className="mt-2 space-y-1">
          {warnings.map((w) => (
            <p key={w} className="flex items-start gap-1.5 text-[12px] leading-5 text-[#f5a524]">
              <AlertTriangle size={13} className="mt-[3px] shrink-0" aria-hidden />
              <span>{w}</span>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
