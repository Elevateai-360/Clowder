# Invoker — Cat Cursor Pack

32 distinct designs: 16 actions in each of two themes. Each design is exported as a separate 32 × 32, 64 × 64 and 96 × 96 RGBA PNG (96 PNGs total).

## Integration

Use the `manifest.json` to map each action to its asset and suggested hotspot at the chosen image size. Paths are relative to this directory. Use the 32px assets for conventional browser CSS cursors, and native/framework-specific scaling for larger assets if needed. CSS cursor size limits and DPI handling vary by platform.

Example (assuming files are copied under `/cursors`):

```js
function cursorValue(manifest, theme, action, size = 32) {
  const entry = manifest.themes[theme][action];
  const { path, hotspot: [x, y] } = entry.files[String(size)];
  return `url("/cursors/${path}") ${x} ${y}, ${entry.fallback}`;
}
```

Use the same theme as the application, or switch when the application theme changes. Hotspots are estimates derived from the source artwork; verify them in the actual app.

## Source and limitations

These are extracted raster images from the generated presentation sheet, not original layered artwork. Transparency was reconstructed from the flattened card background, so there can be faint edge artifacts or small variations in shape. Some 96px images are upscaled and the 32px artwork may lose detail. All states are static, including wait/progress. This pack has not been tested in the target app.
