# All Tasks

See every task across Inbox, projects and backlog in one filterable master list.

## Behavior and checks

Add an All Tasks view in the left navigation that brings Inbox, every project and backlog tasks into one master list with Overdue, Deadlines, Today, Unscheduled and High Priority filter chips, project pills, search and one-click Plan Today.

## Source and adaptation

- `src/app/app.routes.ts`
- `src/app/core-ui/magic-side-nav/magic-nav-config.service.ts`
- `src/app/core-ui/main-header/page-title/page-title.component.ts`
- `src/app/pages/all-tasks-page/all-tasks-page.component.html`
- `src/app/pages/all-tasks-page/all-tasks-page.component.scss`
- `src/app/pages/all-tasks-page/all-tasks-page.component.ts`

Start with the pinned super-productivity source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Search tasks across all your projects.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
