# Animated Dark Cat Icons

Twelve self-contained animated cat SVG icons for dark UIs. No build step, no
dependencies — open `index.html` (or serve the folder) and use the studio.

## Studio

- **Left rail (82 px):** every state at 44×44 inside a 52×52 tile. The active
  state is ringed in the accent colour. Clicking a tile switches the demo to that
  state and downloads its standalone file.
- **Workflow bar:** 84×84 live preview, coloured uppercase state badge, title,
  description, **▶ Play Agent Workflow** (cycles `idle → thinking → working →
  review → complete → error` every 2.4 s) and **Step Next →**.
- **Card grids:** Core 5 and the 7 bonus states, each with a 112×112 preview box,
  description, **Copy SVG** (with a temporary “Copied!” state) and
  **Download .SVG** (`cat-state-{id}.svg`).

## States

| # | id | colours | motion |
| --- | --- | --- | --- |
| 1 | `idle` | `#38bdf8` `#6366f1` `#a855f7` | float 4.2 s, breathing aura, double blink every 5 s |
| 2 | `working` | `#00f5d4` `#00bbf9` `#4361ee` | 0.75 s bob, pulsing aura, `<>` eyes, spinning dashed ring `r=44` |
| 3 | `review` | `#fde047` `#f59e0b` `#fb7185` | 2.8 s head tilt, expanding radar ping, bobbing `?` badge at (94,24) |
| 4 | `complete` | `#6ee7b7` `#10b981` `#06b6d4` | celebratory hop, `^ ^` eyes, three staggered sparkles |
| 5 | `error` | `#fb7185` `#ef4444` `#c026d3` | shudder burst, 1.2 s alarm aura, `X X` eyes, `!` badge at (94,24) |
| 6 | `thinking` | `#e879f9` `#8b5cf6` `#38bdf8` | gentle sway, lavender eyes, three rising thought orbs |
| 7 | `streaming` | `#00f5d4` `#f72585` `#7209b7` | `hue-rotate` aura, three pulsing equalizer bars |
| 8 | `sleeping` | `#818cf8` `#4f46e5` `#312e81` | 5 s breathing, `◡ ◡` eyes, drifting z / Z |
| 9 | `syncing` | `#5eead4` `#0ea5e9` `#2563eb` | dual counter-rotating sync arcs with arrowheads |
| 10 | `queued` | `#bae6fd` `#38bdf8` `#818cf8` | soft pulse, marching dashed perimeter ring |
| 11 | `paused` | `#fcd34d` `#94a3b8` `#475569` | dimmed breathing aura, still cat, `‖` pause-bar eyes |
| 12 | `offline` | `#94a3b8` `#475569` `#ef4444` | dimmed aura, hollow `○ ○` eyes, stepped neon flicker |

## How the icons are built

`cat-icons.js` exports `STATES`, `WORKFLOW`, `buildCatSvg(state, prefix, { size })`
and `instancePrefix(id)`.

Every icon shares the mandated silhouette
(`M54 46 C62 40,69 30,74 27 …`, `viewBox="0 0 120 120"`) and stacks:

1. a blurred neon aura behind the head (`feGaussianBlur stdDeviation="6.5"`),
2. the dark radial body gradient `#222530 → #0d0e14 → #050508` with a drop shadow,
3. a soft sheen so the silhouette keeps its form at 40 px,
4. a two-pass rim stroke using the state's 3-stop gradient,
5. eyes drawn level and rotated −20° about `(64,65)` onto the tilted head, plus
   the state's badges, rings, orbs, bars or sparkles.

Glowing features use a `feGaussianBlur stdDeviation="2"` → `feMerge` filter.

### Self-containment

A copied or downloaded SVG carries its own `<defs>`, `<style>` and `@keyframes`,
so it animates natively inside `<img>`, Electron and webviews:

```html
<img src="cat-state-idle.svg" width="48" height="48" alt="idle" />
```

### Scoping

Inline usage needs isolation, because several copies share one document. Every
instance gets a prefix (`instancePrefix('idle')` → `cidle7`), applied to all
gradient/filter ids, class names and `@keyframes` names, so 25 icons on the studio
page produce zero duplicate ids. Exports use a stable `ci-<state>` prefix.

## Verification

`scripts/cat-qa.mjs` (in the parent project) drives headless Chrome over CDP:
12 tiles, 12 cards, 25 inline SVGs all carrying keyframes, 0 duplicate ids, no
horizontal overflow at 1440×950 or 390×844, the player advancing and pausing, a
real clipboard write (4.5 kB of SVG on the clipboard), and real
`cat-state-*.svg` downloads.
