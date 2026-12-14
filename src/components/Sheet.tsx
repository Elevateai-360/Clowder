import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface SheetProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: string;
}

/** Centered modal panel with the same chrome the app uses elsewhere. */
export function Sheet({ title, subtitle, onClose, children, width = "max-w-[820px]" }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]"
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative flex max-h-[82vh] w-full ${width} animate-pop-in flex-col overflow-hidden rounded-[16px] border border-white/[0.08] bg-panel shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]`}
      >
        <header className="flex items-start gap-3 border-b border-white/[0.06] px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15.5px] font-medium text-ink">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-[12.5px] leading-5 text-ink-secondary">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="-mr-1 grid size-8 place-items-center rounded-lg text-ink-tertiary transition hover:bg-white/[0.07] hover:text-ink"
          >
            <X size={16} strokeWidth={2} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? "bg-accent" : "bg-white/[0.16]"
      }`}
    >
      <span
        className={`absolute top-[3px] size-4 rounded-full bg-[#fff] shadow-sm transition-all ${
          checked ? "left-[19px]" : "left-[3px]"
        }`}
      />
    </button>
  );
}
