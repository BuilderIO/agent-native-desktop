# Overdue Fresh Start

Reschedule soft-planned overdue tasks with explicit selection and Undo, leaving deadlines and repeats untouched.

## Behavior and checks

Add a Fresh Start triage bar for overdue tasks that defaults bulk actions to soft-planned tasks only, never silently changes hard deadlines, scheduled times, reminders or repeat rules, lets me explicitly select tasks with clear counts and provides instant Undo.

## Source and adaptation

- `src/app/features/work-view/overdue-triage-bar/overdue-triage-bar.component.html`
- `src/app/features/work-view/overdue-triage-bar/overdue-triage-bar.component.scss`
- `src/app/features/work-view/overdue-triage-bar/overdue-triage-bar.component.ts`
- `src/app/features/work-view/work-view.component.html`
- `src/app/features/work-view/work-view.component.ts`

Start with the pinned super-productivity source and read the hunks in `changes.patch` alongside these files. Reapply to a disposable copy containing the other installed mods and local edits. If a file moved, locate the corresponding symbols by the unchanged lines around each hunk. Keep unrelated changes intact. Stop for review if the target is ambiguous or another mod changes the same behavior.

## Verify and undo

Build with the host adapter. Check “Reschedule overdue tasks without moving deadlines.” in the running app, reopen the document or workspace and verify neighboring controls still work. Compare the staged diff before accepting it. Discard a failed preview. Use Undo to restore the previous edition and verify its behavior and saved content.
