# Batch compression

Drop several images into Squoosh and compare their compressed sizes. Save each result as a separate JPEG.

## Behavior and checks

Let me drop several images into Squoosh to compress them one at a time. Show each thumbnail, original and JPEG sizes, a total, Download, Compare and Remove with Undo. Give duplicate names distinct filenames. Keep successful results available when an image fails, when I leave Compare or when I undo a removal. Leave original files untouched and keep the single-image editor.

## Source and adaptation

- `src/client/initial-app/App/index.tsx`
- `src/client/lazy-app/Batch/index.tsx`
- `src/client/lazy-app/Batch/rows.ts`
- `src/client/lazy-app/Batch/style.css`
- `src/client/lazy-app/Compress/index.tsx`
- `src/shared/prerendered-app/Intro/index.tsx`

Start with the pinned squoosh source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Compress several images and save each JPEG.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
