import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { showThreadTab } from "~/launcherThreadTabs";
import { readLauncherPreview } from "~/lib/appLauncher";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { useLocation, useRouter } from "@tanstack/react-router";
import { activeEditor, useLibrary } from "./library";
import type { DraftId } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { randomUUID } from "~/lib/utils";

let latestRequest = 0;
function beginRequest() {
  latestRequest += 1;
  return latestRequest;
}
const isPlatform = Schema.is(DesktopAppActivationPlatform);

export function useSourceChat(sourceMod = false) {
  const gt = useGT();
  const workspace = useOpenLocalWorkspace();
  const newThread = useNewThreadHandler();
  // Preparation can outlive a reconnect. Refresh the local connection and draft handler,
  // while keeping the original editor and route as the navigation guard.
  const currentHandlers = useStableCallback(() => ({ workspace, newThread }));
  const router = useRouter();
  const location = useLocation({ select: (l) => l.href });
  const { active, tabs } = useLibrary();
  return async (workspacePath: string, prompt: string): Promise<DraftId> => {
    const current = () => activeEditor() === active && router.state.location.href === location;
    if (!current()) throw new Error("The active chat changed.");
    const request = beginRequest();
    let opened: DraftId | undefined;
    const platform = window.desktopBridge?.getClientPlatform();
    const { workspace: local, newThread: createDraft } = currentHandlers();
    if (!local.ready || !isPlatform(platform)) {
      throw new Error(gt("This computer's server is not connected yet"));
    }
    if (!isAbsolutePath(workspacePath)) {
      throw new Error(gt("Agent-Native could not read the folder's path."));
    }
    const response = await local.open(
      {
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot: workspacePath,
        platform,
      },
      async (projectRef) => {
        if (request !== latestRequest || !current()) return null;
        const draft = await createDraft(projectRef, {
          fresh: true,
          localSource: true,
          ...(active && readLauncherPreview()
            ? {
                onFreshDraft: (threadId) =>
                  showThreadTab(
                    scopedThreadKey({ environmentId: projectRef.environmentId, threadId }),
                    `editor:${active}`,
                    true,
                    tabs.find((tab) => tab.app.id === active)?.app.name,
                  ),
              }
            : {}),
          ...(sourceMod && prompt ? { sourceMod: true } : {}),
          envMode: "local",
          startFromOrigin: false,
          prompt,
        });
        opened = draft?.draftId;
        return draft;
      },
    );
    if (!response.ok) throw new Error(response.message);
    if (
      !opened ||
      activeEditor() !== active ||
      request !== latestRequest ||
      router.state.location.pathname !== "/draft/" + opened
    )
      throw new Error("The active chat changed.");
    return opened;
  };
}
