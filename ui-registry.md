# UI patterns

## Teaching workflow — 2026-12-13

File: `src/components/TeachingFlow.tsx`, inside the existing Skills sheet.
Matches the first-task guide and automation editor; desktop dark and 390px light
layouts checked. The sheet scrolls vertically on narrow screens.

| Property | Classes |
| --- | --- |
| Container | `bg-card rounded-[14px] p-4 space-y-4 ring-1 ring-white/[0.08]` |
| Fields | `bg-field rounded-[9px] px-3 py-2 text-[13px] leading-5 text-ink ring-1 ring-white/[0.08] focus:ring-accent/50` |
| Text | Heading `text-[15px] font-semibold`; labels `text-[12px] text-ink-secondary`; hints `text-[11.5px] leading-5 text-ink-tertiary` |
| Inset result | `bg-sunken rounded-[10px] p-3 ring-1 ring-white/[0.06]` |
| Actions | `rounded-[8px] px-3 py-1.5 text-[12px]`; primary `bg-accent text-accent-ink`; quiet `hover:bg-white/[0.06] hover:text-ink` |
| Focus and state | `focus-visible:outline-2 focus-visible:outline-accent`; disabled `opacity-40`; errors `text-danger` with `role="alert"` |

Four labeled steps communicate progress without making later steps clickable.
Status text accompanies activity indicators. Fields span the available width;
actions wrap. Show the actual test output with a link to its complete result and
steps. Saving a tested skill and creating its automation are separate actions.

## Task status trigger — 2026-12-13

Files: `src/components/AutomationEditor.tsx`, `src/components/AutomationsPanel.tsx`.
Reuses the existing automation form; desktop dark and 390px light layouts checked.

| Property | Classes |
| --- | --- |
| Container | Existing `bg-panel`, `rounded-[18px]`, `border-white/[0.08]` dialog |
| Fields | `bg-field rounded-[9px] px-3 text-[13px] text-ink ring-1 ring-white/[0.07] focus:ring-white/20` |
| Labels and hints | `text-[12.5px] text-ink-secondary`; `text-[11.5px] leading-5 text-ink-tertiary` |
| Spacing | Trigger selector `mb-3`; status controls `gap-2 space-y-2` |
| Primary action | Existing `bg-accent text-accent-ink rounded-[10px] hover:brightness-110` |

Use a full-width status picker on narrow screens and a compact picker beside its
label on desktop. Task triggers display “waiting for an event” instead of a next
scheduled time. Describe the live-only behavior next to the trigger controls.

## Result card — 2026-12-13

File: `src/components/ResultCard.tsx`.
Matches the existing chat cards, tool details, and Files panel. This entry records
the new component's patterns; it does not standardize unrelated existing UI.

| Property | Classes |
| --- | --- |
| Background | `bg-card`; inset file list `bg-sunken` |
| Border | `ring-1 ring-white/[0.08]`; dividers `border-white/[0.06]` |
| Radius | Outer `rounded-[14px]`; inset sections `rounded-[10px]`; buttons `rounded-[7px]` |
| Primary text | `text-ink`, heading `text-[13px] font-semibold` |
| Secondary text | `text-[12px] text-ink-secondary leading-5` |
| Muted text | `text-[11px] text-ink-tertiary` |
| Spacing | Body `p-4 space-y-3`; header `px-4 py-3`; inset sections `p-3` |
| Hover and focus | `hover:bg-white/[0.06] hover:text-ink`; `focus-visible:outline-2 focus-visible:outline-accent` |
| Shadow | None; use a quiet ring inside the chat document |
| Accent | `text-accent bg-accent/10` for review-ready status; `text-danger bg-danger/10` for attention |

Status is always written in text as well as color. A finished run is labeled
“Ready to review”, not verified success. Failed, denied, unfinished, stopped, and
declined work stays visible. Only successful file writes appear as produced files.
The original reply remains intact, and step details use the existing chat controls.

## First-task guide — 2026-12-13

File: `src/components/FirstTaskGuide.tsx`.
Matches the result card and the existing welcome/provider forms.

| Property | Classes |
| --- | --- |
| Background and border | `bg-card ring-1 ring-white/[0.08]` |
| Radius | Guide `rounded-[14px]`; textarea `rounded-[10px]`; controls `rounded-[8px]` |
| Text | Heading `text-[13px] font-semibold text-ink`; description `text-[12px] leading-5 text-ink-secondary`; hint `text-[11px] text-ink-tertiary` |
| Spacing | `p-3.5`; form `space-y-2.5`; controls `gap-2` |
| Fields | `bg-field ring-1 ring-white/[0.08]`; textarea focus `focus:ring-accent/50` |
| Actions | `bg-accent text-accent-ink hover:brightness-110`; quiet `text-ink-secondary hover:bg-white/[0.06] hover:text-ink` |
| Keyboard focus | `focus-visible:outline-2 focus-visible:outline-accent` |

Use a compact starter-request selector so the guide leaves space for conversation
on narrow screens. Status is text; the spinner is supplementary. Starting work is
always an explicit action, and provider setup preserves the request.

## App connection card — 2026-12-13

File: `src/components/AppConnectionCard.tsx`. Inline setup reuses
`AppConnectionSetup` from the Apps panel.

| Property | Classes |
| --- | --- |
| Background and border | `bg-card ring-1 ring-white/[0.08]` |
| Radius | Card `rounded-[14px]`; app glyph `rounded-[10px]`; actions `rounded-[8px]` |
| Text | Heading `text-[13px] font-semibold text-ink`; reason `text-[12px] leading-5 text-ink-secondary`; status hint `text-[11px] leading-4 text-ink-tertiary` |
| Spacing | `my-3 p-4`; identity row `gap-3`; actions `mt-3 gap-2` |
| Status | Confirmed badge `bg-accent/10 text-accent`; error `text-danger` with `role="alert"` |
| Actions | Primary `bg-accent text-accent-ink hover:brightness-110`; secondary `text-ink-secondary hover:bg-white/[0.06] hover:text-ink` |
| Keyboard focus | `focus-visible:outline-2 focus-visible:outline-accent` |

The name and app identity come from the catalog. The badge reflects live account
status; a model offer never claims sign-in succeeded. Sign-in and continuation
require explicit user clicks. Card bodies wrap on narrow screens. Do not put
credentials or OAuth URLs in message content.

Connection recovery: use the same wrapping action row for **Open sign-in page**,
**Copy sign-in link**, and **Check connection**. Status hints use `role="status"`
and distinguish preparing a link from waiting for sign-in. Clipboard confirmation
is text below the controls. The URL itself never appears in the card body.
