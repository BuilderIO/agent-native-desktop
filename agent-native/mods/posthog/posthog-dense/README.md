# Dense dashboards

Show more charts on one screen with shorter rows and tighter gaps. Only this window changes.

## Behavior and checks

Make dashboards denser so more charts fit on one screen. Use shorter rows and tighter gaps between tiles without changing what a chart shows. Verify that dragging and resizing a tile still work and that the layout returns to stock when the change is off.

## Source and adaptation

- `products/dashboards/frontend/DashboardItems.tsx`
- `products/dashboards/frontend/dashboardCustomization.ts`

Start with the pinned posthog source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Fit more charts on each dashboard.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
