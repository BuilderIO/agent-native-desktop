import { resolveCustomAppEntry } from "../customApps/resolveCustomAppEntry";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ShellAppEntry } from "@agent-native/shell";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { mapAtomCommandResult } from "@t3tools/client-runtime/state/runtime";

import type { BrowserSettingsReadError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { useRightPanelStore } from "~/rightPanelStore";

import { openPreviewSession } from "./openPreviewSession";

/**
 * Opens a workspace app as its own right-panel tab: one preview session on the app's own origin
 * and profile (the same signed-in view the sidebar shows), recorded as that app's surface so the
 * agent and the launcher share one tab per app.
 */
export async function addWorkspaceAppSurface<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly app: ShellAppEntry;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const app = await resolveCustomAppEntry(input.threadRef.environmentId, input.app);
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    url: app.url,
    profileId: input.app.profileId,
  });
  return mapAtomCommandResult(result, (snapshot) => {
    useRightPanelStore.getState().openWorkspaceApp(input.threadRef, {
      appId: input.app.appId,
      url: snapshot.navStatus._tag === "Idle" ? app.url : snapshot.navStatus.url,
      tabId: snapshot.tabId,
      title: input.app.displayName,
    });
  });
}
