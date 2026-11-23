# j-20261120-0657-ce4 — dry run 2: no Working section in the desktop chat list

## D2-12 Working section (REPEAT)
- Root cause: #514 (62d415ff75) only flipped the default to off. It was in main and in the shipped
  team-dmg build, but settings saved with `sidebarWorkingShelfEnabled: true` still turned the shelf on.
- Fix: the shelf and its setting are removed on web, desktop and mobile. A stored opt-in is dropped
  when settings decode. Running chats keep their row and show "Working" inline.
- PR: https://github.com/BuilderIO/agent-native-desktop/pull/538
- Merge sha: 9db669e6fab4db14ab13317770dff5b120205a5e (merged 2026-11-20T15:25:04Z, admin, CI 24 pass / 3 skipped)
- Regression tests (each fails on main):
  - apps/web/src/components/Sidebar.browser.test.tsx "keeps a running thread at its row index with no
    Working group, even with a stored shelf preference". On main the running row moves into the
    collapsed shelf, so the test fails.
  - packages/contracts/src/settings.test.ts: a stored opt-in is dropped on decode.
  - apps/mobile/src/features/threads/threadListV2.test.ts: a running thread keeps its order, and no
    shelf item appears.
- Served sha: https://labs.agent-native.com/_labs/live-apps.json lists Labs web-app shas, which come
  from a different repo, so a desktop merge commit can't be an ancestor there. The ship check is the
  desktop team-dmg build (below).
- Desktop build: the fix is in team-dmg f45088541bd3ae1975029cb0f2538b1d8ad66fd4 (merge is an ancestor).
  Desktop team DMG run 44783252558 succeeded at 2026-11-20T17:36:21Z.
  - The first main→team-dmg sync (run 44763073138) failed on a race, not a conflict: `mergeable` read
    as empty right after PR #539 opened. A rerun merged it. #537 hit the same race at 14:51Z.
- Not verified: the T3 Browser panel was not available in this session, so there was no live-UI pass.
  The proof is the browser-mode test of the real Sidebar component in Chromium. MCP-caller
  verification does not apply here, because this change is in the desktop shell UI and touches no
  app action.

## D2-13 Demo reset
- The reset script lives in fleet-ops: bin/reset-demo.ts, extended in commit 7f9fc4c6 (fleet-ops main).
  - It now deletes Social drafts matching "Why I love Sol 6.2" (`--post-match`) and deletes or archives
    old demo chat threads (`--chat-since`, `--chat-match`, `--chat-mode archive`).
  - `--all`, the default, resets mail splits, drafts, ENG-888, social, the calendar move and chats.
- Only a dry run was done, on qa-fleet@builder.io, and nothing was written. No "Sol 6.2" drafts or
  demo chats exist in the QA account, so the drafts in f500 are in another account, probably
  Steve's demo account. The script only targets the QA account.
- Run: node fleet/flows/collector-lock.mts <app> node ~/Projects/re/v2/bin/reset-demo.ts [--dry-run]
