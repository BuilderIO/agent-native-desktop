# Slides sidebar

Open Slides in the sidebar to see your frames as numbered slides. Sort left to right puts them in canvas order after you duplicate or drag a frame.

## Behavior and checks

Add a Slides tab to the sidebar that lists the frames as numbered slides. One click on Sort left to right ranks the slides by canvas X, with ties by Y and then the current order, and saves the rank in each frame's customData. Never move a frame, change what covers what, or reorder the scene. One Undo restores the previous order, and the order is saved with the board.

## Source and adaptation

- `packages/excalidraw/components/DefaultSidebar.tsx`
- `packages/excalidraw/components/SlidesMenu.tsx`
- `packages/excalidraw/components/SlidesMenu.scss`
- `packages/excalidraw/element/slides.ts`

Start with the pinned excalidraw source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.
