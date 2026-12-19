import { Children, Fragment, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

/**
 * A drop-in replacement for the native <select>: same <option> children, same
 * `onChange={(e) => e.target.value}` shape, but a styled list that opens
 * smoothly and matches the app instead of the operating system's menu.
 */
type Opt = { value: string; label: ReactNode; text: string; disabled: boolean };

export interface SelectProps {
  value?: string | number;
  onChange?: (event: { target: { value: string } }) => void;
  children?: ReactNode;
  className?: string;
  disabled?: boolean;
  id?: string;
  title?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
};

function optionsOf(children: ReactNode, out: Opt[] = []): Opt[] {
  Children.forEach(children, (child) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)) return;
    if (child.type === Fragment || child.type === "optgroup") {
      optionsOf(child.props.children, out);
      return;
    }
    if (child.type !== "option") return;
    const text = textOf(child.props.children);
    out.push({ value: String(child.props.value ?? text), label: child.props.children, text, disabled: !!child.props.disabled });
  });
  return out;
}

const GAP = 6;
const MAX_H = 288;

export function Select({ value, onChange, children, className = "", disabled, id, title, ...aria }: SelectProps) {
  const options = optionsOf(children);
  const current = String(value ?? "");
  const selected = options.find((o) => o.value === current);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number; above: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useId();

  const place = useCallback(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - GAP - 8;
    const aboveRoom = r.top - GAP - 8;
    const above = below < Math.min(MAX_H, options.length * 34 + 8) && aboveRoom > below;
    const maxHeight = Math.max(32, Math.min(MAX_H, above ? aboveRoom : below));
    const width = Math.min(Math.max(r.width, 180), window.innerWidth - 16);
    // a list wider than its trigger lines up with the trigger's outer edge, so it stays inside panels on the right
    const preferred = r.left + r.width / 2 > window.innerWidth / 2 ? r.right - width : r.left;
    const left = Math.max(8, Math.min(preferred, window.innerWidth - width - 8));
    setPos(above ? { left, width, maxHeight, above, bottom: window.innerHeight - r.top + GAP } : { left, width, maxHeight, above, top: r.bottom + GAP });
  }, [options.length]);

  const show = () => {
    if (disabled || !options.length) return;
    place();
    setClosing(false);
    setOpen(true);
    typed.current = { text: "", at: 0 };
    const chosen = options.findIndex((o) => o.value === current && !o.disabled);
    setActive(chosen >= 0 ? chosen : options.findIndex((o) => !o.disabled));
  };

  const hide = useCallback((refocus = true) => {
    if (refocus) trigger.current?.focus({ preventScroll: true });
    // Keep the portal only while its exit animation is running. Reopening
    // cancels that animation, so an old timeout cannot close the new list.
    if (document.documentElement.classList.contains("reduce-motion") || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOpen(false);
      setClosing(false);
    } else setClosing(true);
  }, []);

  const pick = (o: Opt | undefined) => {
    if (!o || o.disabled) return;
    if (o.value !== current) onChange?.({ target: { value: o.value } });
    hide();
  };

  // close on outside press; follow the trigger when the page scrolls or resizes
  useEffect(() => {
    if (!open || closing) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !trigger.current?.contains(t)) hide(false);
    };
    const onScroll = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) place();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
    };
  }, [open, closing, hide, place]);

  // keep the highlighted option in view
  useLayoutEffect(() => {
    if (!open || active < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const step = (from: number, dir: 1 | -1) => {
    for (let i = 1; i <= options.length; i++) {
      const n = (from + dir * i + options.length) % options.length;
      if (!options[n]!.disabled) return n;
    }
    return from;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open || closing) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); setActive((a) => step(a, 1)); return;
      case "ArrowUp": e.preventDefault(); setActive((a) => step(a, -1)); return;
      case "Home": e.preventDefault(); setActive(step(-1, 1)); return;
      case "End": e.preventDefault(); setActive(step(options.length, -1)); return;
      case "Enter":
      case " ": e.preventDefault(); pick(options[active]); return;
      case "Escape": e.preventDefault(); e.stopPropagation(); hide(); return;
      case "Tab": hide(false); return;
    }
    // type to jump, like the native menu
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      const hit = options.findIndex((o) => !o.disabled && o.text.toLowerCase().startsWith(typed.current.text));
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        title={title}
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open && !closing}
        aria-controls={open && !closing ? listId : undefined}
        aria-activedescendant={open && !closing && active >= 0 ? `${listId}-${active}` : undefined}
        {...aria}
        onClick={() => (open && !closing ? hide() : show())}
        onKeyDown={onKeyDown}
        className={`${className} inline-flex cursor-pointer items-center justify-between gap-2 text-left outline-none transition-[box-shadow,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-accent/50 disabled:cursor-not-allowed disabled:opacity-50 ${open && !closing ? "ring-white/20" : ""}`}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? <span className="text-ink-tertiary">Choose…</span>}</span>
        <ChevronDown size={14} aria-hidden className={`shrink-0 text-ink-tertiary transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${open && !closing ? "rotate-180" : ""}`} />
      </button>
      {open && pos &&
        createPortal(
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={aria["aria-label"]}
            aria-labelledby={aria["aria-labelledby"]}
            tabIndex={-1}
            onKeyDown={onKeyDown}
            aria-hidden={closing || undefined}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget && event.animationName === "select-out" && closing) {
                setOpen(false);
                setClosing(false);
              }
            }}
            data-closing={closing || undefined}
            data-above={pos.above || undefined}
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.width, maxWidth: Math.min(window.innerWidth - pos.left - 8, Math.max(pos.width, 420)), maxHeight: pos.maxHeight }}
            className="select-pop fixed z-[1000] overflow-y-auto overscroll-contain rounded-[11px] border border-white/[0.09] bg-raised p-1 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.85)]"
          >
            {options.map((o, i) => {
              const isSel = o.value === current;
              return (
                <div
                  key={`${o.value}-${i}`}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={o.disabled || undefined}
                  onPointerMove={() => !o.disabled && active !== i && setActive(i)}
                  onClick={() => pick(o)}
                  className={`flex min-h-8 cursor-pointer select-none items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12.5px] leading-[18px] transition-colors duration-100 ${
                    o.disabled ? "cursor-not-allowed text-ink-tertiary opacity-50" : i === active ? "bg-white/[0.07] text-ink" : isSel ? "text-ink" : "text-ink-secondary"
                  }`}
                >
                  <span className="min-w-0 flex-1 break-words">{o.label}</span>
                  <Check size={13} strokeWidth={2.4} aria-hidden className={`shrink-0 text-accent ${isSel ? "opacity-100" : "opacity-0"}`} />
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
