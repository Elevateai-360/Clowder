/** Natural voices in an agent's voice list (Windows desktop app only), and the status they depend on. No store imports. */
import { useEffect, useState } from "react";
import { NATURAL_VOICES, naturalLabel, naturalSid, type NaturalVoiceStatus } from "../lib/naturalVoice";

function naturalApi() {
  return typeof window === "undefined" ? undefined : window.desktop?.naturalVoice;
}

/** The natural voice's download status, followed live; null until known or outside the desktop app. */
export function useNaturalVoiceStatus(): NaturalVoiceStatus | null {
  const api = naturalApi();
  const [status, setStatus] = useState<NaturalVoiceStatus | null>(null);
  useEffect(() => {
    if (!api) return;
    let on = true;
    void api.get().then((s) => on && setStatus(s), () => undefined);
    const off = api.onStatus((s) => on && setStatus(s));
    return () => {
      on = false;
      off();
    };
  }, [api]);
  return status;
}

/** Options for a voice <Select>: a heading and Natural voice 1-10, only where the natural voice exists. */
export function naturalOptions() {
  if (!naturalApi()) return [];
  return [
    <option key="natural-heading" value="natural-heading" disabled>
      Natural (on this computer)
    </option>,
    ...Array.from({ length: NATURAL_VOICES }, (_, i) => (
      <option key={`natural:${i + 1}`} value={`natural:${i + 1}`}>
        {naturalLabel(i + 1)}
      </option>
    )),
  ];
}

const BTN = "h-8 shrink-0 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06]";

/** A natural voice picked before it's downloaded: the Download button (or its progress) in place. */
export function NaturalVoiceDownload({ voice }: { voice: string }) {
  const api = naturalApi();
  const status = useNaturalVoiceStatus();
  if (!api || naturalSid(voice) === null || status?.state === "ready") return null;
  if (status?.state === "downloading") {
    return <span className="shrink-0 text-[12px] tabular-nums text-ink-tertiary">{Math.round(status.fraction * 100)}%</span>;
  }
  return (
    <button type="button" onClick={() => void api.download()} className={BTN} title="Download the natural voice (once)">
      Download
    </button>
  );
}
