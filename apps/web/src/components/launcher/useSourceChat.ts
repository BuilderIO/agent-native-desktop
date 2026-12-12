import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { randomUUID } from "~/lib/utils";

const isPlatform = Schema.is(DesktopAppActivationPlatform);

export function useSourceChat() {
  const gt = useGT();
  const workspace = useOpenLocalWorkspace();
  const newThread = useNewThreadHandler();
  return async (workspacePath: string, prompt: string): Promise<void> => {
    const platform = window.desktopBridge?.getClientPlatform();
    if (!workspace.ready || !isPlatform(platform)) {
      throw new Error(gt("This computer's server is not connected yet"));
    }
    if (!isAbsolutePath(workspacePath)) {
      throw new Error(gt("Agent-Native could not read the folder's path."));
    }
    const response = await workspace.open(
      {
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot: workspacePath,
        platform,
      },
      async (projectRef) => {
        const draft = await newThread(projectRef, {
          fresh: true,
          envMode: "local",
          startFromOrigin: false,
          prompt,
        });
        if (draft) {
          const store = useComposerDraftStore.getState();
          // The managed checkout exists only on this computer, even if another project shares its repository.
          store.setDraftThreadContext(draft.draftId, {
            projectRef,
            environmentSelection: "manual",
            loadBalancedEnvironmentId: null,
            runtimeMode: "approval-required",
          });
          store.setRuntimeMode(draft.draftId, "approval-required");
        }
        return draft;
      },
    );
    if (!response.ok) throw new Error(response.message);
  };
}
