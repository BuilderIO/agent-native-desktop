# Logan-style exploratory QA

Tested on Ubuntu 24.04 x64 in real Electron 44.10.1 under Xvfb at 1440×900. The desktop started in a disposable QA proof root with an isolated Electron profile, server database, and provider directories. I skipped account setup. A local ACP fixture supplied timed replies and edits to a synthetic saved app, QA Board. It refused file writes outside that app's temporary workspace. Electron used a loopback-only browser proxy configuration.

## Reproduced bugs

### P1 · Edit with agent opens the wrong workspace for a saved local app

1. Open a saved local app from My Apps on a fresh profile, then choose **App options → Edit with agent**.
2. Ask for a change to the app's heading.
3. Inspect the provider's working folder and the app pane.

The renderer opened the chat beside QA Board, but the actual provider turn ran in the scratch project. The stock app stayed on screen as the provider rejected the edit. An existing scratch conversation also took precedence over the app's project on subsequent opens.

The fix resolves the saved app's source folder before looking up its conversation and limits reuse to chats in that project. A previous scratch chat stays available in Recent.

The capture before the fix is `logan-qa2-before-scratch-route.png`.

### P1 · Reloading in another chat can strand a completed Auto edit

1. Open QA Board in Auto and start a change with a provider turn that can be paused.
2. Switch to an unrelated chat and reload the Electron renderer there.
3. Let the app's turn finish before returning to its chat.
4. Compare the app's source to its served edition and open App options.

The workspace contained the new heading and the owning chat reported completion. The served app still showed the stock heading. **Undo last save** was absent because the change had never been saved. Auto inferred ownership from an in-memory flag that the reload erased.

The fix records the app, chat, and run awaiting a save in renderer session storage. Only that chat's matching completed run can resume the save. Supervised edits still require an explicit preview and save.

The capture before the fix is `logan-qa2-before-auto-reload-lost-save.png`.

## Journey results

| Scenario                                 | Observation                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auto, switch chats mid-turn              | The unrelated chat completed its own turn independently. Returning to the app's chat applied the edit and exposed Undo. Undo restored the serving snapshot and workspace file. A full Electron restart still showed the stock heading.                                                                                                                                     |
| Auto, completion while away after reload | On the rebuilt desktop, the completed edit saved on returning to its owning chat. Undo restored the stock workspace and app. A full Electron restart still rendered the stock heading and showed no rollback available.                                                                                                                                                    |
| Auto, interrupted repair                 | Removing the entry file made the build report an actionable error and left the working edition visible. The repair asked for an accent. After switching away and reloading, the sidebar's pending-input reminder led back to the owning chat. The answer reached the fixture and the repaired edition rendered.                                                            |
| Supervised, pending input and recovery   | Worked in another chat, reloaded, and selected **Answer: QA Board**. It returned to the original chat, which accepted the answer. The app remained stock through turn completion until preview and explicit save. Undo restored the stock heading in the workspace and served app. After restarting Electron, the stock heading remained and Undo was no longer available. |
| Supervised, newer unsaved edit           | Undo refused to overwrite the newer workspace change and left the saved edition visible. After explicitly discarding the unsaved edit, Undo restored the stock app.                                                                                                                                                                                                        |

The captures are in the local QA artifact directory. See `logan-qa2-after-auto-reload-saved.png`, `logan-qa2-after-auto-reload-undo-reopened.png`, `logan-qa2-auto-repair-reloaded.png`, `logan-qa2-supervised-final-reopened.png`, and `logan-qa2-supervised-conflict-preserved.png`.

## Verification

- The final desktop build, preload check, and repository Electron smoke command passed. The smoke command opened its seeded thread and passed seven network isolation checks.
- Both permission modes ran again on the final build. The saved app and workspace were checked after Undo, including the rendered app after a full Electron restart.
- All 49 focused tests passed across project routing, the local app editor, app snapshots and rollback, and mod packages. The web TypeScript check, changed-file lint, and `git diff --check` passed.
- The broader `check:changed` attempt reached its outer timeout after formatting, lint, and Knip completed. The dedicated checks above ran separately.
