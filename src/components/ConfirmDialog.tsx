import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle } from "lucide-react";

/** An in-app replacement for window.confirm: `if (!(await confirmDialog({...}))) return;` */
export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button and a warning icon; Cancel gets the initial focus. */
  danger?: boolean;
};

type Pending = ConfirmOptions & { id: number; resolve: (ok: boolean) => void };

let pending: Pending | null = null;
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false);
  return new Promise((resolve) => {
    pending = { ...options, id: nextId++, resolve };
    emit();
  });
}

function usePending(): Pending | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => pending,
  );
}

function closeMs(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--modal-close-dur")) || 150;
}

/** Mounted once in App. */
export function ConfirmHost() {
  const current = usePending();
  return current ? <ConfirmDialog key={current.id} req={current} /> : null;
}

function ConfirmDialog({ req }: { req: Pending }) {
  const [state, setState] = useState<"pre" | "open" | "closing">("pre");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const done = useRef(false);

  const finish = (ok: boolean) => {
    if (done.current) return;
    done.current = true;
    setState("closing");
    window.setTimeout(() => {
      if (pending?.id === req.id) {
        pending = null;
        emit();
      }
      req.resolve(ok);
    }, closeMs());
  };

  useEffect(() => {
    const raf = requestAnimationFrame(() => setState("open"));
    (req.danger ? cancelRef : okRef).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };
    // capture, so Escape closes this dialog and not the sheet underneath it
    document.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = state === "open";
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={req.cancelLabel ?? "Cancel"}
        tabIndex={-1}
        onClick={() => finish(false)}
        className={`t-confirm-scrim absolute inset-0 bg-black/55 backdrop-blur-[2px] ${visible ? "is-open" : ""}`}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={req.body ? "confirm-body" : undefined}
        className={`t-modal relative w-full max-w-[400px] rounded-[16px] border border-white/[0.08] bg-panel p-5 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ${
          state === "open" ? "is-open" : state === "closing" ? "is-closing" : ""
        }`}
      >
        <div className="flex gap-3.5">
          {req.danger && (
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-danger/12 text-danger">
              <AlertTriangle size={16} />
            </span>
          )}
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id="confirm-title" className="text-[14.5px] font-medium leading-5 text-ink">
              {req.title}
            </h2>
            {req.body && (
              <p id="confirm-body" className="mt-1.5 text-[12.5px] leading-5 text-ink-secondary">
                {req.body}
              </p>
            )}
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => finish(false)}
            className="h-8 rounded-[9px] px-3.5 text-[12.5px] text-ink-secondary transition hover:bg-white/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/20"
          >
            {req.cancelLabel ?? "Cancel"}
          </button>
          <button
            ref={okRef}
            type="button"
            onClick={() => finish(true)}
            className={`h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 ${
              req.danger
                ? "bg-danger text-white hover:brightness-110 focus-visible:ring-danger/40"
                : "bg-accent text-accent-ink hover:brightness-110 focus-visible:ring-accent/40"
            }`}
          >
            {req.confirmLabel ?? "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}
