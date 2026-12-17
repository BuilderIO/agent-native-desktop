# Linked narration

Listen to a new take before replacing the selected caption. The matching audio changes with the text.

## Behavior and checks

Add a Narration panel to Studio. Select a sentence to seek to its cue, listen to the original and audition a local audio file. Show the available time and label estimated word timings. Block takes that overlap the next cue, including after an outside edit. Apply the audio and caption together without overwriting other assets or moving neighboring clips. Test Undo and reopen on a sample project. Leave my actual project and the Studio server untouched.

## Source and adaptation

- `packages/studio/src/components/StudioRightPanels.tsx`
- `packages/studio/src/components/dock/DockTab.tsx`
- `packages/studio/src/components/dock/dockLayout.ts`
- `packages/studio/src/components/dock/panelRegistry.ts`
- `packages/studio/src/components/panels/LinkedNarrationPanel.tsx`
- `packages/studio/src/hooks/usePanelLayout.test.ts`
- `packages/studio/src/utils/linkedNarration.test.ts`
- `packages/studio/src/utils/linkedNarration.ts`
- `packages/studio/src/utils/studioHelpers.ts`
- `packages/studio/src/utils/studioUrlState.ts`

Start with the pinned hyperframes source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Replace a caption and its audio together.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
