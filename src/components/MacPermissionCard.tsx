import { useEffect, useState, type ReactNode } from "react";

export type MacTrust = { accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean };
type Which = "accessibility" | "input" | "screen";

const EXIT_MS = 180; // keep in step with --perm-card-dur in styles.css

/** Keeps a card mounted while it fades out, so it leaves the way it arrived. */
function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const t = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(t);
  }, [open]);
  if (!open && !mounted) return null;
  return (
    <div className="perm-card" data-open={open ? "true" : "false"}>
      {children}
    </div>
  );
}

function Card({ title, body, which, onOpen }: { title: string; body: string; which: Which; onOpen: (w: Which) => void }) {
  return (
    <div className="mt-3 rounded-[10px] bg-black/20 p-3 ring-1 ring-white/[0.05]">
      <p className="text-[12.5px] font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-[11.5px] leading-[18px] text-ink-tertiary">{body}</p>
      <button type="button" onClick={() => onOpen(which)} className="mt-2 h-8 w-full rounded-[8px] bg-white/[0.05] text-[12.5px] text-ink transition hover:bg-white/[0.09]">
        Open System Settings
      </button>
      <p className="mt-1.5 text-[11.5px] leading-[18px] text-ink-tertiary">After an update, macOS may ask again: switch Clowder off and on in the list.</p>
    </div>
  );
}

/** Mac: asks for the permissions This PC needs. Renders nothing when everything needed is granted or not known yet. */
export function MacPermissionCard({ trust, needInput, onOpen }: { trust: MacTrust | null; needInput: boolean; onOpen: (which: Which) => void }) {
  if (!trust) return null;
  return (
    <>
      <Reveal open={!trust.accessibility}>
        <Card title="Allow Clowder to use your other apps" body="Clowder reads other apps' buttons and fields as text to click and type for you." which="accessibility" onOpen={onOpen} />
      </Reveal>
      <Reveal open={!trust.screenRecording}>
        <Card title="Allow Clowder to see your screen" body="So Clowder can look at windows it can't read as text, like a game or a map." which="screen" onOpen={onOpen} />
      </Reveal>
      <Reveal open={needInput && !trust.inputMonitoring}>
        <Card title="Allow Esc twice to stop agents" body="So pressing Esc twice in any app stops what an agent is doing." which="input" onOpen={onOpen} />
      </Reveal>
    </>
  );
}
