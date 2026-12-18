# Quick Export Presets

Save time exporting assets in FigCraft, a free open-source Figma alternative. Click once in the Export panel to toggle @1x, @2x, and @3x PNG, SVG, 2x WebP, or a full Retina PNG bundle without rebuilding export rows by hand, while keeping custom rows and live previews intact.

## Behavior and checks

Render a compact 2x3 preset chip strip inside the Design panel's Export section (`@1x PNG`, `@2x PNG`, `@3x PNG`, `SVG`, `WebP`, and `1x/2x/3x`). Clicking a chip adds its matching export setting (or removes it when already present) in one undoable edit while preserving any custom export rows, suffixes, advanced options, and export preview.

## Source and adaptation

- `crates/ui-egui/src/panels.rs`
- `crates/ui-egui/src/panels/export_panel.rs`
- `crates/ui-egui/src/panels/export_presets.rs`

Start with the pinned figcraft source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing other installed mods and local edits. Keep unrelated changes intact.

## Verify and undo

Build with the host adapter, select a frame or layer, click `1x/2x/3x` and `SVG` to verify export rows and live preview appear in one click, and verify Undo restores the previous export settings cleanly.
