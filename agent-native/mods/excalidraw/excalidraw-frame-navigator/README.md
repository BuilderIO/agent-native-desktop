# Frame Navigator

Turn Excalidraw, a free open-source alternative to Miro and FigJam, into a crisp slide deck presenter. Step between frames with arrow keys or the floating counter pill, jump to any frame from the menu, and toggle the laser spotlight in one click without leaving your board.

## Behavior and checks

Add a floating Frame Navigator pill at the bottom of the Excalidraw canvas whenever top-level frames exist. Clicking Present hides editing chrome (Zen and View mode) and fits the active frame to the viewport. ArrowLeft/ArrowRight, PageUp/PageDown, and Space step between frames while presenting; L toggles the built-in laser pointer; Escape restores the previous editing state. Clicking the frame counter opens a jump menu listing every frame, respecting `customData.slideOrder` when the Slides sidebar mod is installed and otherwise ordering frames left-to-right.

## Source and adaptation

- `packages/excalidraw/components/LayerUI.tsx`
- `packages/excalidraw/components/FrameNavigator.tsx`
- `packages/excalidraw/components/FrameNavigator.scss`
- `packages/excalidraw/element/frameNavigator.ts`
- `packages/excalidraw/tests/frameNavigator.test.tsx`

Start with the pinned excalidraw source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. Keep unrelated changes intact.

## Verify and undo

Build with the host adapter and test navigating frames, toggling Presentation Mode and the Laser spotlight, and pressing Escape to restore editing mode. Use Undo to restore the previous edition and confirm normal editing behavior is untouched.
