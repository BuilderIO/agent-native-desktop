# Fixed Dark Mode

Follow Desktop’s theme and keep ink and uploaded images true to their original colors.

## Behavior and checks

Follow the host color scheme in the embedded editor. Use a neutral dark canvas for the default white background and show ink, swatches and images without color filters. Preserve custom backgrounds, saved colors and exports.

## Source and adaptation

- `excalidraw-app/useHandleAppTheme.ts`
- `packages/excalidraw/components/App.tsx`
- `packages/excalidraw/components/HintViewer.scss`
- `packages/excalidraw/css/styles.scss`
- `packages/excalidraw/css/theme.scss`
- `packages/excalidraw/renderer/renderElement.ts`
- `packages/excalidraw/renderer/staticScene.ts`

Start with the pinned excalidraw source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Keep ink and photo colors true.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
