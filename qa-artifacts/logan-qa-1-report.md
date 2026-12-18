# Priority Inbox exploratory QA

The Store journey passed at **480 × 860** and **1280 × 860**. Priority Inbox appeared in Installed, the synthetic Mail guest showed the priority conversation first, and uninstall restored the original inbox with all three messages present. The mod stayed out of Installed after reloading the desktop renderer and was available to get again.

Two reproducible P2 state bugs surfaced when Dispatch was slow or unavailable. Both recovered once the settings check succeeded. No P0 or P1 reproduced.

## Findings

### P2 · Uninstall confirmation is silently dropped during a settings refresh

1. Install Priority Inbox and open **Store → Installed → Manage Priority Inbox → Uninstall**.
2. Refocus the desktop window while the confirmation is open. Keep the resulting Dispatch settings read pending.
3. Click **Uninstall**, then let the read complete.

The confirmation closes and the app shows no error or pending state. Electron issues no uninstall request, and Priority Inbox stays enabled. Once the refresh finishes, repeating the same command succeeds. The confirmation should stay available while the refresh runs or carry the confirmed intent through the check. Reproduced at both widths by dispatching the renderer's window focus event and holding the actual guest request to the synthetic Dispatch service.

[480px](480-bug-confirmation-dropped.png) · [1280px](1280-bug-confirmation-dropped.png)

### P2 · Installed reports an empty list when it cannot verify mod state

1. Install Priority Inbox and open **Store → Installed**.
2. Refocus the window with the synthetic Dispatch settings read returning HTTP 503.

The Mods section says **No mods installed yet.** although the stored Priority Inbox flag is still on. A subsequent successful refresh restores the row. Installed should report the failed check and give the user a way to retry. Reproduced at both widths.

[480px](480-bug-installed-false-empty-state.png) · [1280px](1280-bug-installed-false-empty-state.png)

## Journey evidence

| Step                                                         | Observed result                                                                                                                                                                    | 480px                                                                                                                   | 1280px                                                                                                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Start in Store → Apps and search for Priority Inbox          | Mixed case also matched. **View mods** preserved the search and opened the matching listing.                                                                                       | [Apps](480-01-apps.png), [search](480-02-search.png)                                                                    | [Apps](1280-01-apps.png), [search](1280-02-search.png)                                                                     |
| Enter an invalid GitHub repository URL                       | A URL with only an owner showed inline validation. Enter left the dialog open.                                                                                                     | [Validation](480-03-invalid-import.png)                                                                                 | [Validation](1280-03-invalid-import.png)                                                                                   |
| Enter a valid-format GitHub repository URL in the QA profile | The unconnected profile offered **Connect AI** and blocked import. Cancel and Escape returned to the search. Reopening the dialog started with an empty input.                     | [Blocked](480-04-blocked-import.png)                                                                                    | [Blocked](1280-04-blocked-import.png)                                                                                      |
| Back out of the mod detail and cancel a queued install       | Back left the mod untouched. Cancel removed Priority Inbox from the queue while Split Reading Pane finished installing. The temporary Split Reading Pane install was then removed. | [Detail](480-05-mod-detail.png), [queue](480-06-queued-cancel.png)                                                      | [Detail](1280-05-mod-detail.png), [queue](1280-06-queued-cancel.png)                                                       |
| Install and verify Priority Inbox                            | One Dispatch write enabled Priority Inbox. Installed showed **Manage** and the synthetic Mail guest moved the launch checklist above the newsletter.                               | [Before](480-07-mail-before.png), [Installed](480-08-installed.png), [Mail active](480-09-mail-active.png)              | [Before](1280-07-mail-before.png), [Installed](1280-08-installed.png), [Mail active](1280-09-mail-active.png)              |
| Cancel uninstall, then confirm it                            | Cancel issued no write. Confirm disabled Priority Inbox, removed its row from Installed, and restored the three messages in their original order.                                  | [Confirm](480-10-uninstall-confirmation.png), [Installed](480-11-removed.png), [Mail restored](480-12-mail-removed.png) | [Confirm](1280-10-uninstall-confirmation.png), [Installed](1280-11-removed.png), [Mail restored](1280-12-mail-removed.png) |

At 1280px I left Mail open and switched between it and the Store. The same Mail webview picked up both install and uninstall without a reload. [Mail after live uninstall](1280-mail-live-update.png)

## Environment and scope

- Baseline `ca0e7f268`. Built the desktop app from the checkout and ran Electron 44.10.1 under `xvfb-run` on Ubuntu 24.04 x64 with Node 24. Each journey had a fresh QA profile, a separate temporary OS home, and basic password storage. Verified the Electron user-data path was inside the QA proof root.
- Served synthetic Dispatch and Mail responses inside Electron's session, with external renderer network traffic blocked. Seeded only the newsletter, launch checklist, and quarterly planning messages. The Electron Store renderer, preload, IPC, local server, and Mail guest were real. The synthetic Mail page rendered the flag returned by the fixture. The production Mail backend, message-ranking implementation, real accounts, and authenticated GitHub import were outside the test.
- The affected entry points were Store → Apps, Mods, Installed, and the Mail guest in Desktop. Built-in mod changes here use the Electron guest and do not require a connected model provider. Web, mobile, and remote connection modes were outside this Desktop QA run.
- The repository's real Electron smoke script passed startup, seeded-thread rendering, and seven network-boundary checks. [Smoke capture](smoke/window.png)
- Desktop and web typechecks passed. All 55 focused Store browser tests passed across `StoreFocus`, `StoreDiscovery`, and `CommunityApps`. `ModPackages.test.ts` passed all seven tests.
