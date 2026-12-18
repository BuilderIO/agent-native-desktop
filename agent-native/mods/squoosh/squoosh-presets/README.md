# Quality Presets

Compress images in one click inside Squoosh, a free local open-source alternative to TinyPNG and ImageOptim. Pick Web AVIF, WebP 80, Social JPG, Tiny PNG (with 256-color palette reduction), or Retina WebP right above the encoder controls while keeping every manual slider intact.

## Behavior and checks

Render a compact strip of compression preset chips inside Squoosh's Compress panel for each comparison side. Selecting a preset switches the encoder, applies its target quality and effort defaults, toggles palette reduction when appropriate (on for Tiny PNG, off for lossy web presets), and highlights the matching active chip. Every manual slider and comparison control remains editable.

## Source and adaptation

- `src/client/lazy-app/Compress/Options/index.tsx`
- `src/client/lazy-app/Compress/Options/presets.ts`
- `src/client/lazy-app/Compress/Options/QualityPresets/index.tsx`
- `src/client/lazy-app/Compress/Options/QualityPresets/style.css`

Start with the pinned squoosh source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing other installed mods and local edits. Keep unrelated changes intact.

## Verify and undo

Build with the host adapter, open an image, click WebP 80 and Tiny PNG to verify real codec switching and byte-size updates, then adjust manual sliders. Use Undo to restore the previous edition cleanly.
