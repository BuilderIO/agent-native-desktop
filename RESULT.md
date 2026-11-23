# Desktop: `team-dmg` & `main` App-Layer Reconciliation

- **Reconciliation PR to `main`:** https://github.com/BuilderIO/agent-native-desktop/pull/531 (merged at `4bc20df46e0a5f9e413d79b38a2755ea46f4c543`, 26/26 CI checks green)
- **Automated `#521` sync PR (`main` → `team-dmg`):** https://github.com/BuilderIO/agent-native-desktop/pull/530 (auto-merged cleanly in 11s at `0c36146e945824aef05fc725d52061e3d691fe0d`)
- **`desktop-team-dmg.yml` run on `team-dmg`:** run `44745828115` (`Require every main commit in this build` = success, `Require app layer identical to main` = success)
- **Config switch used:** existing `showLabsApps` server setting (`packages/contracts/src/settings.ts`, default `false`, exposed in Settings → Labs → "Show Labs apps") gates the Labs-only apps (`automations`, `crm`, `gtm`, `forms`, `product-analytics`, `scheduling`, `team-chat`) in `appProfile.ts`, `AgentNativeApps.ts`, and `appGuides.ts`.

## Hunk Classification (`origin/main` vs `origin/team-dmg` before PR #531)

Before reconciliation, `origin/team-dmg` (`f7374ceebb`) had diverged by 209 files (+20,024 / -1,633) since PR #456, while `origin/main` (`91a47cbb57`) was 1 commit ahead (`#527`, Team Chat catalog registration) with PR #530 blocked by merge conflicts.

### 1. Keep (`team-dmg` intent → landed on `main`)

| Area / File(s) | Summary of hunks kept on `main` |
| --- | --- |
| `apps/server/src/agentNativeApps/appNavigate.ts` (+ `.test.ts`) | Framework `navigate` / `view-screen` pane contract (`PANE_TAB_TOOLS`, `EXPLICIT_NAVIGATE_APPS`, `writeResultId`, `writeResultPath`, `readFollowPath`, `writeRemovesObject`, `navigateArgsForWrite`, `schemaPropertyNames`, `searchResultView`). |
| `apps/server/src/agentNativeApps/appIntentRoute.ts` (+ `.test.ts`) | Hosted Dispatch `route-app-intent` request/response translation and timeout handling. |
| `apps/server/src/agentNativeApps/AgentNativeApps.ts` (+ `.test.ts`, `dispatchConnection.test.ts`) | `showLabsApps` settings subscription + `filterLabsWorkspace`, Dispatch `setCatalog` + `CATALOG_KEY` persistence, `connectQuietly`, `routeIntent` / `resolveDispatch` / `recordCall` telemetry, `lastTools` + metadata-based `isTurnGrantTool`, `create-event` omitting `WORKSPACE_OWN_CALENDAR`. |
| `apps/server/src/agentNativeApps/appGuides.ts` (+ `.test.ts`) | `PANE_TAB_TOOLS` read-only classification, `appGuideHasDataTools`, `navigate`/`view-screen` in guides, `analytics` guide, conditional Labs-only app guidance (`meeting-notes`, `automations`, `crm`, `clips`, `brain`, `product-analytics` — emitted only when present via `showLabsApps`), unified `#524`/`#529` keep-view contract, `custom_app_prepare` routing, 3072-byte total cap and 2048-byte core-4 cap. |
| `apps/server/src/agentNativeApps/TurnGrants.ts` (+ `.test.ts`), `AgentNativeAppClient.ts`, `appActionApproval.ts` (+ `.test.ts`) | Tool `_meta` field, per-tool `isTurnGrantTool` check, read-only exemption for `*_status` polling (`ask_app_status`). |
| `apps/server/src/mcp/toolkits/agentNativeApps/handlers.ts` (+ `.test.ts`), `tools.ts` | `navigate` parameter on `agent_native_app_open`, `claimPaneTab`, `navigatePane`, `followRead`, silent `approveDevice`, `SHOW_PANE_TIMEOUT_MS`/`READ_PANE_TIMEOUT_MS`, `KEEP_VIEW_APPS` + `calendarPathInViewMode`, `searchResultView`, overlap-ranked tool search fallback, `loggedContextBytes`, `showWrite`/`notifyWrite` with `revealId`/`expectedFields`. |
| `agent-native/shell/*` (excl. `-e` backups) | Dispatch catalog (`parseDispatchCatalog`, `filterLabsWorkspace`, `showLabsApps` gating), hosted `appIntentRoute.ts` + explicit-destination `intentRouter.ts` + `keepsWorkspaceAppContext`, `layoutPreferences.ts`, `workspaceAppFocus`, `workspaceAppInteraction`, `workspaceAppLiveState`, `workspaceAppPaneRead`, `workspaceAppReveal`, `workspaceAppScreen`, `workspaceAppSettle`, `workspaceAppSync`, `workspaceAppTabClaim`, `workspaceAppUiCapability`, `useWorkspaceAppEntries`, `AppCatalog.tsx`, `AppIcon.tsx`, `WorkspaceApps.tsx`. |
| `packages/provider-core/src/server/runtimeInstructions.ts` | Already byte-identical between `main` and `team-dmg` (0 hunks). |
| Supporting platform layers required by the app layer & shipped on `team-dmg` | `packages/contracts/*` (`agentNativeApps.ts`, `customApps.ts`, `customAppsRpc.ts`, `settings.ts` `showLabsApps`, `keybindings.ts`, `rpc.ts`, `nativeBridge.ts`), `packages/client-runtime/*`, `packages/shared/*` (theme destructive red fix, keybindings), `apps/server/src/customApps/*` + `mcp/toolkits/customApps/*` + `ws.ts`/`server.ts`/`provider/*`, `apps/desktop/src/*` (`CustomAppLocalSession`, `customAppOrigin`, `BrowserSession`, `Manager`, `DesktopWindow`, `WorkspaceAppShortcuts`), `apps/web/src/*` (`customApps/*`, `appChatStore`, `LabsSettingsPanel` `showLabsApps`, `Sidebar`, `ChatView`, `PreviewView`, `WorkspaceAppAutomation`, `guestThemeSync`, `rightPanelStore` layout persistence, etc.), `apps/mobile/src/features/native-bridge/*` (`#460`), `agent-native/native/meetings/*` (`#464`), `evals/mcp-tool-use/*`, `.github/workflows/ci.yml` (`#488` web test shard crash rerun). |

### 2. Take (`main` improvements that `team-dmg` lacked → preserved in union)

| Area / File(s) | Summary of hunks taken from `main` |
| --- | --- |
| `agent-native/shell/appProfile.ts` & `appProfile.test.ts` | `#527` Team Chat registration using `appId: "team-chat"`, `displayName: "Team Chat"`, `catalogId: "slack-2"`, `icon: "messages"` (replacing `team-dmg`'s legacy appId), while retaining `"slack-2"` in `LABS_ONLY_CATALOG_IDS` for `showLabsApps` gating. |
| `agent-native/shell/AppIcon.tsx` | `IconMessages` / `messages` glyph merged with `team-dmg`'s additional Labs icons. |
| `agent-native/shell/appShortcuts.test.ts` | `#527` desktop workspace shortcut catalog test for Team Chat. |
| `agent-native/shell/intentRouter.ts` & `intentRouter.test.ts` | Added `"team-chat"` to `IntentAppId`, explicit app names (`"team chat"`), `keepsWorkspaceAppContext`, and `classifyAppIntent` (`"/home"`), plus `"check my dms and draft an email"` deferral case. |
| `apps/mobile/src/features/workspace-apps/mobileApps.ts`, `AppGlyph.tsx`, `apps/mobile/src/features/agent-native-chat/hostedAppPane.test.ts` | `#527` Team Chat phone catalog entry, `IconMessages` glyph, and hosted pane tests. |
| Prior `main` improvements verified preserved | `#524` unified guidance contract & view preservation, `#517` keep-view / zero reloads, `#516` no-approvals bypass, `#514` working shelf default off, `#513`/`#512` sign-in banner removal. (`#508` `prefetchWorkspaceAppIntent` in `ChatComposer.tsx` remains intentionally superseded by Dispatch's hosted `appIntentRoute`.) |

### 3. Drop (drift / accidental artifacts → removed)

| File / Hunk | Reason dropped |
| --- | --- |
| `agent-native/shell/WorkspaceApps.tsx-e` (2,950 lines) | Accidental macOS `sed -i -e` backup committed on `team-dmg` in `b62fcfe3cb`. |
| `agent-native/shell/WorkspaceApps.test.ts-e` (1,784 lines) | Accidental macOS `sed -i -e` backup committed on `team-dmg` in `b62fcfe3cb`. |
| `RESULT.md` (tracked) | Accidentally committed on `main` (`#513`/`#514`) and modified on `team-dmg` (`#520`). Removed from git tracking. |
| `agent-native/shell/workspaceAppNavigationMatrix.test.ts` (2 comments) | Reworded fork-era comments (`// team-dmg ...`) to describe unified behavior. |
| `apps/web/src/components/settings/settingsSearch.ts` | Removed original product name from `show-labs-apps` search terms. |

## Workflow Guard Upgrade (`.github/workflows/desktop-team-dmg.yml`)

Replaced `Keep main's agent guidance` (which only checked `runtimeInstructions.ts`) with `Require app layer identical to main`, which fails the `team-dmg` build if `git diff --quiet FETCH_HEAD --` detects any difference from `origin/main` across:
- `agent-native/shell`
- `apps/server/src/agentNativeApps`
- `apps/server/src/mcp/toolkits/agentNativeApps`
- `packages/contracts/src/agentNativeApps.ts`
- `packages/provider-core/src/server/runtimeInstructions.ts`

Also retained the explicit `"Show:navigate else /issue"` guard on `appGuides.ts`.

## Verification

- `appGuides` byte limits (re-verified on `origin/main` `4bc20df46e` / `origin/team-dmg` `0c36146e94`):
  - Core 4 apps (`mail`, `calendar`, `tasks`, `meeting-notes`): **2047 / 2048 bytes**
  - All apps (`DESKTOP_WORKSPACES` + `brain` + `product-analytics` + calendar identity): **2985 / 3072 bytes**
  - Banned `"Show:navigate else /issue"` string absent: **verified**
- Local tests (re-verified):
  - App layer (`agentNativeApps`, `mcp/toolkits/agentNativeApps`, `agent-native/shell`): **47 files / 1,619 tests passed**
  - Context budget & hosted pane (`AgentContextBudget`, `CodexDeveloperInstructions`, `hostedAppPane`): **3 files / 10 tests passed**
  - Total app-layer suite: **50 files / 1,629 tests passed**
- Typecheck & lint (verified on PR #531): server, web, desktop, contracts, client-runtime, `vp fmt`, `vp lint`, `vp run knip:check`, and **26/26 CI checks passed**.
- `desktop-team-dmg.yml` run `44745828115` on `team-dmg` (`0c36146e94`): **success** (including `Require every main commit in this build` and `Require app layer identical to main`).

## Remaining Diff (`git diff --stat origin/main origin/team-dmg`)

```text
(empty — 0 files changed, 0 insertions, 0 deletions)
```

Ref: j-20261120-0559-081
