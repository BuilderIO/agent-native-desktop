# Inbox

See questions and approvals waiting for you across projects. Open a request to respond in its original chat.

## Behavior and checks

Shows pending questions, approvals and plans in one-line sidebar rows, including approvals for commands, tools and permissions. Each chat appears once while it waits, even if pinned, and goes back to Pinned when you answer. Open a row to answer or review in the chat. Hover over its title for the full request. Clear hides only that request. Show brings cleared requests back. Nothing is approved for you. The Inbox disappears when there are no pending requests.

## Source and adaptation

- `apps/web/src/components/Sidebar.tsx`
- `apps/web/src/components/sidebar/SidebarInbox.tsx`
- `apps/web/src/components/sidebar/inbox.logic.test.ts`
- `apps/web/src/components/sidebar/inbox.logic.ts`

Start with the pinned t3 source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Find chats that need a response.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
