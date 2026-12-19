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

## Artwork and motion

Each of the seven agents has a robot-cat portrait and an articulated full-body pose.
`robot-cat.js` defines the accessories, expressions, gestures and body artwork.
`buildCatSvg` accepts the agent ID as `agent` and renders the full figure with
`full: true`. The app supplies the workspace palette. Other agents receive a
consistent accessory, tilt and gesture tempo based on their saved ID. Arcs distinguish working, syncing and queued states.
Review, error, complete, paused and offline have shape-coded badges. Thinking
and streaming use dots and bars. Sleeping closes the eyes. Reduced motion
keeps the status marks visible without movement.

Run `node scripts/export-cats.mjs` after editing either generator module to regenerate
the twelve standalone SVGs.

### Self-containment

A copied or downloaded SVG carries its own `<defs>`, `<style>` and `@keyframes`,
so it animates natively inside `<img>`, Electron and webviews:

```html
<img src="cat-state-idle.svg" width="48" height="48" alt="idle" />
```

### Scoping

Inline usage needs isolation, because several copies share one document. Every
instance gets a prefix (`instancePrefix('idle')` → `cidle7`), applied to all
gradient ids, class names and `@keyframes` names, so 25 icons on the studio
page produce zero duplicate ids. Exports use a stable `ci-<state>` prefix.

## Verification

`scripts/cat-qa.mjs` (in the parent project) drives headless Chrome over CDP:
12 tiles, 12 cards, 25 inline SVGs all carrying keyframes, 0 duplicate ids, no
horizontal overflow at 1440×950 or 390×844, the player advancing and pausing, a
real clipboard write, and real
`cat-state-*.svg` downloads.
