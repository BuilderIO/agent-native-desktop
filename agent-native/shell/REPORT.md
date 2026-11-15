# S1 workspace app correction

Changed paths:

- `agent-native/shell/WorkspaceApps.tsx` (new): catalog-keyed selection, persistence, subscription, and full-page guest surface.
- `agent-native/shell/index.ts`: exports the workspace app API.
- `agent-native/shell/appProfile.ts`: catalog lookup for legacy profile labels and CRM display name.
- `agent-native/shell/AppCatalog.tsx`, `agent-native/shell/AppsLauncher.tsx`: remove provenance chips and workspace labels.
- `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/ChatView.tsx`: both launch through the workspace owner; show the CRM beta catalog entry as CRM, with fixture entries kept internally. Grid moves below the composer.
- `apps/web/src/routes/_chat.tsx`: render the workspace app inside SidebarInset using the primary environment and actual desktop bridge.
- `apps/web/src/components/preview/PreviewView.tsx`: recognize old catalog profiles by validated profile lookup.
- `agent-native/shell/REPORT.md`: this report.

Selection is restored only by a workspace/app key resolved against the existing allowlisted manifest; supplied URLs and profile IDs are never trusted. The route calls `window.desktopBridge.preview.getPreviewConfig(environmentId, profileId)` (the actual bridge API, which sends the named IPC payload), and the surface waits for it before attaching the guest. It supplies sandbox, context isolation and disabled Node integration, no preload or popup attribute. Existing native session/origin and attachment guards remain unchanged. This is not S2: no chat attachment, agent context or authority, SSO, or cross-origin exception was added. Existing origin restrictions may affect sign-in redirects and require runtime verification.

Checks: isolated `run.py node_modules/.bin/vp run --filter @t3tools/web typecheck` passed after the final changes; `git diff --check` passed. No GUI, build, install, network, native change, branch, stage, commit, or push. The empty-profile flow, guest attachment, restart persistence, sign-in and visual result have not been exercised here; root owns fresh-profile runtime/build and security review.
