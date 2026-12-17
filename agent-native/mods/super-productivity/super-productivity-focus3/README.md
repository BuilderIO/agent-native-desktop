# Daily Focus 3

Pin up to 3 Today tasks and fold the rest into a calm queue while keeping urgent items visible.

## Behavior and checks

Add a Daily Focus 3 cap on the Today list. Let me pin up to 3 top tasks, show X / 3 done progress and collapse the remaining non-urgent queue without deleting anything. Keep urgent and due-today deadline tasks visible even when the queue is collapsed. Persist my picks for the day and verify completing, reopening and toggling Focus 3 off.

## Source and adaptation

- `src/app/features/work-view/daily-focus-cap/daily-focus-cap.component.html`
- `src/app/features/work-view/daily-focus-cap/daily-focus-cap.component.scss`
- `src/app/features/work-view/daily-focus-cap/daily-focus-cap.component.ts`
- `src/app/features/work-view/work-view.component.html`
- `src/app/features/work-view/work-view.component.ts`

Start with the pinned super-productivity source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Pin three tasks for today and fold the rest away.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
