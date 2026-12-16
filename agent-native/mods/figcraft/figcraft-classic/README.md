# Classic tools

Find Classic tools under View → Panels. On narrow canvases, the toolbar stays at the bottom.

## Behavior and checks

Move the floating tools into a labeled toolbar above the canvas, with layers docked on the left and properties on the right. Reuse the existing tool actions and flyouts. Keep the selected artwork in place, preserve keyboard shortcuts and allow narrow windows without clipping. Verify that drawing a shape and undoing it still works.

## Source and adaptation

- `apps/figcraft-web/src/kept.rs`
- `apps/figcraft-web/src/web.rs`
- `crates/engine/src/catalog.rs`
- `crates/engine/src/cmd/view.rs`
- `crates/engine/src/prefs.rs`
- `crates/engine/src/view_behaviour_tests.rs`
- `crates/engine/src/view_state.rs`
- `crates/ui-egui/src/app.rs`
- `crates/ui-egui/src/app/control.rs`
- `crates/ui-egui/src/menus/palette.rs`
- `crates/ui-egui/src/toolbar.rs`
- `crates/ui-egui/src/widgets/board_picker.rs`

Start with the pinned figcraft source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Move labeled tools above the canvas.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
