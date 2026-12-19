/**
 * The voice pill's page: a small strip that says what "Hey Chief" is doing.
 * Its look and motion follow the take-over banner (takeoverOverlay.ts). The main process calls
 * window.show(view) and window.hidePill(); Stop is a link the main process intercepts.
 */
export const PILL_SCHEME = "clowder-voice:";

export const PILL_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root {
    --toast-open: 350ms; --toast-close: 250ms; --toast-distance: 16px; --toast-blur: 2px; --toast-scale: 0.97;
    --toast-ease: cubic-bezier(0.22, 1, 0.36, 1);
    --text-swap-dur: 150ms; --text-swap-translate-y: 4px; --text-swap-blur: 2px; --text-swap-ease: ease-in-out;
    --resize-dur: 300ms; --resize-ease: cubic-bezier(0.22, 1, 0.36, 1);
    --blue: #4da3ff; --amber: #f5a524; --ink: #efefef; --soft: #a1a1a1;
  }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; user-select: none; -webkit-user-select: none; cursor: default; }
  body { display: flex; align-items: flex-end; justify-content: center; padding: 0 12px 12px; box-sizing: border-box;
    font: 13px/18px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: var(--ink); }
  .pill { box-sizing: border-box; max-width: 100%; overflow: hidden; border-radius: 22px;
    background: linear-gradient(160deg, rgba(42,43,48,.98), rgba(24,25,29,.98)); box-shadow: inset 0 1px rgba(255,255,255,.09), 0 0 0 1px rgba(255,255,255,0.12), 0 12px 32px rgba(0,0,0,0.45); }
  .row { display: flex; align-items: center; gap: 10px; box-sizing: border-box; width: max-content; max-width: 100%; min-height: 44px; padding: 7px 18px 7px 14px; }
  .pill[data-stop] .row { padding-right: 7px; }
  .text { min-width: 0; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hint { flex: none; color: var(--soft); font-size: 12px; }
  .hint[hidden], a[hidden] { display: none; }
  a { flex: none; display: inline-flex; align-items: center; height: 30px; padding: 0 13px; margin-left: 4px; border-radius: 15px; font-weight: 500; font-size: 12.5px;
    color: var(--ink); text-decoration: none; background: rgba(255,255,255,0.09); transition: background-color 150ms ease-out, transform 150ms ease-out; }
  @media (hover: hover) and (pointer: fine) { a:hover { background: rgba(255,255,255,0.16); } }
  a::before { content: ""; width: 7px; height: 7px; margin-right: 6px; border-radius: 2px; background: currentColor; }
  a:active { transform: scale(0.95); background: rgba(255,255,255,.22); }
  a:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }

  /* what it's doing, as a sign: the same 16 px slot in every state */
  .sign { flex: none; position: relative; width: 16px; height: 16px; display: grid; place-items: center; font-weight: 700; font-size: 14px; line-height: 16px; }
  .sign i { display: none; box-sizing: border-box; }
  [data-kind="listening"] .dot, [data-kind="yourTurn"] .dot { display: block; width: 8px; height: 8px; border-radius: 50%; background: var(--blue); }
  [data-kind="listening"] .dot::after { content: ""; position: absolute; inset: 0; border-radius: 50%; background: var(--blue); opacity: 0.28; animation: breathe 1.6s ease-in-out infinite; }
  [data-kind="yourTurn"] .dot { width: 12px; height: 12px; background: transparent; border: 2.5px solid var(--blue); }
  [data-kind="thinking"] .ring, [data-kind="working"] .ring { display: block; width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.2); border-top-color: var(--ink); animation: turn 700ms linear infinite; }
  [data-kind="speaking"] .bar { display: block; position: absolute; bottom: 1px; width: 3px; height: 14px; border-radius: 1.5px; background: var(--blue); transform-origin: bottom; animation: talk 900ms ease-in-out infinite alternate; }
  .bar:nth-of-type(3) { left: 1px; } .bar:nth-of-type(4) { left: 6.5px; animation-delay: -400ms !important; } .bar:nth-of-type(5) { left: 12px; animation-delay: -700ms !important; }
  [data-kind="asking"] .sign::before { content: "?"; color: var(--amber); }
  [data-kind="missed"] .sign::before { content: "!"; color: var(--amber); }
  [data-kind="stopped"] .sign::before { content: ""; width: 9px; height: 9px; border-radius: 2px; background: var(--soft); }
  [data-kind="thinking"] .text { color: #c9c9c9; }
  /* a question has to be readable in full */
  [data-kind="asking"] .text { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  [data-compact] .row { min-height: 36px; padding: 4px 4px 4px 11px; gap: 8px; }
  [data-compact] .text { max-width: 190px; color: var(--soft); font-size: 12px; }
  [data-compact] a { height: 28px; padding: 0 11px; font-size: 12px; }
  @keyframes breathe { 0%, 100% { transform: scale(0.7); } 50% { transform: scale(1.1); } }
  @keyframes turn { to { transform: rotate(360deg); } }
  @keyframes talk { from { transform: scaleY(0.3); } to { transform: scaleY(1); } }

  /* transitions.dev: toast open / close */
  .t-toast {
    opacity: 0;
    transform: translateY(var(--toast-distance)) scale(var(--toast-scale));
    filter: blur(var(--toast-blur));
    will-change: transform, opacity, filter;
    transition:
      opacity var(--toast-close) var(--toast-ease),
      transform var(--toast-close) var(--toast-ease),
      filter var(--toast-close) var(--toast-ease);
  }
  .t-toast.is-open {
    opacity: 1;
    transform: translateY(0) scale(1);
    filter: blur(0);
    transition:
      opacity var(--toast-open) var(--toast-ease),
      transform var(--toast-open) var(--toast-ease),
      filter var(--toast-open) var(--toast-ease);
  }
  /* transitions.dev: card resize, with the toast it shares an element with */
  .t-toast.is-open.t-resize {
    transition:
      opacity var(--toast-open) var(--toast-ease),
      transform var(--toast-open) var(--toast-ease),
      filter var(--toast-open) var(--toast-ease),
      width var(--resize-dur) var(--resize-ease),
      height var(--resize-dur) var(--resize-ease);
  }
  /* transitions.dev: text states swap, on the whole row */
  .t-text-swap {
    transform: translateY(0);
    filter: blur(0);
    opacity: 1;
    transition:
      transform var(--text-swap-dur) var(--text-swap-ease),
      filter var(--text-swap-dur) var(--text-swap-ease),
      opacity var(--text-swap-dur) var(--text-swap-ease);
  }
  .t-text-swap.is-exit { transform: translateY(calc(var(--text-swap-translate-y) * -1)); filter: blur(var(--text-swap-blur)); opacity: 0; }
  .t-text-swap.is-enter-start { transform: translateY(var(--text-swap-translate-y)); filter: blur(var(--text-swap-blur)); opacity: 0; transition: none; }

  @media (prefers-reduced-motion: reduce) {
    .t-toast, .t-text-swap, .t-toast.is-open.t-resize, a { transition: none !important; }
    a:active { transform: none; }
    .dot::after, .ring, .bar { animation: none !important; }
    .bar:nth-of-type(3) { transform: scaleY(0.5); } .bar:nth-of-type(5) { transform: scaleY(0.7); }
  }
</style></head>
<body>
  <div class="pill t-toast t-resize" id="pill" role="status" aria-live="polite">
    <div class="row t-text-swap" id="row">
      <span class="sign" aria-hidden="true"><i class="dot"></i><i class="ring"></i><i class="bar"></i><i class="bar"></i><i class="bar"></i></span>
      <span class="text" id="text"></span>
      <span class="hint" id="hint" hidden>Say yes or no</span>
      <a href="${PILL_SCHEME}stop" id="stop" hidden>Stop</a>
    </div>
  </div>
<script>
  const $ = (id) => document.getElementById(id);
  const pill = $("pill"), row = $("row");
  const FIXED = { listening: "Listening…", yourTurn: "Your turn…", missed: "Didn't catch that", stopped: "Stopped" };
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const swapMs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--text-swap-dur")) || 150;
  let view = null, timer = 0;

  function paint() {
    const v = view;
    pill.dataset.kind = v.kind;
    const stop = v.kind === "thinking" || v.kind === "working" || v.kind === "speaking";
    pill.toggleAttribute("data-stop", stop);
    pill.toggleAttribute("data-compact", !!v.compact);
    $("stop").hidden = !stop;
    $("hint").hidden = v.kind !== "asking";
    $("text").textContent = v.kind === "thinking" ? "\\u201c" + v.text + "\\u201d" : FIXED[v.kind] || v.text;
  }
  /** Paint, letting the pill's size travel from the old one to the new one. */
  function resize() {
    const from = pill.getBoundingClientRect();
    pill.style.width = pill.style.height = "auto";
    paint();
    const w = pill.offsetWidth, h = pill.offsetHeight;
    pill.style.width = from.width + "px"; pill.style.height = from.height + "px";
    void pill.offsetHeight;
    pill.style.width = w + "px"; pill.style.height = h + "px";
  }
  window.show = (next) => {
    const same = JSON.stringify(next) === JSON.stringify(view);
    const open = pill.classList.contains("is-open");
    view = next;
    if (open && same) return;
    if (!open || still.matches) {
      clearTimeout(timer); timer = 0;
      row.classList.remove("is-exit");
      pill.style.width = pill.style.height = "auto";
      paint();
      void pill.offsetHeight;
      pill.classList.add("is-open");
      return;
    }
    if (timer) return; // a swap is under way: it picks up the newest view
    row.classList.add("is-exit");
    timer = setTimeout(() => {
      timer = 0;
      resize();
      row.classList.remove("is-exit");
      row.classList.add("is-enter-start");
      void row.offsetHeight;
      row.classList.remove("is-enter-start");
    }, swapMs);
  };
  window.hidePill = () => {
    clearTimeout(timer); timer = 0;
    pill.classList.remove("is-open");
    row.classList.remove("is-exit");
  };
</script>
</body></html>`;
