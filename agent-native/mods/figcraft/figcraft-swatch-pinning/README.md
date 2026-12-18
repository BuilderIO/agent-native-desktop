# Pinned Swatches

Add swatch pinning for Figma workflows inside FigCraft, a free open-source Figma alternative. Pin favorite brand and UI colors right inside the color picker, keep them saved across pages and files, click any pinned swatch to apply it, or right-click any page or recent color to pin it immediately.

## Behavior and checks

Display a Pinned section inside FigCraft's color picker popover with a Pin/Pinned toggle for the active solid or gradient-stop color. Left-clicking a pinned swatch applies it immediately (undoable), right-clicking a pinned swatch unpins it, Shift+clicking moves it to the front, and right-clicking any On this page or Recent swatch pins it. Swatches deduplicate by 8-bit RGBA, cap at 24 entries, and persist in `localStorage` under `figcraft.pinnedSwatches` across reloads and files.

## Source and adaptation

- `apps/figcraft-web/src/web.rs`
- `crates/ui-egui/src/services.rs`
- `crates/ui-egui/src/widgets.rs`
- `crates/ui-egui/src/widgets/colorpicker.rs`
- `crates/ui-egui/src/widgets/pinned_swatches.rs`

Start with the pinned figcraft source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing other installed mods and local edits. Keep unrelated changes intact.

## Verify and undo

Build with the host adapter, open the Fill color picker, pin and unpin colors, reload the page to verify local storage persistence, and apply pinned swatches to another layer. Use Undo to restore the previous edition cleanly.
