import { useAtomValue } from "@effect/atom-react";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
} from "@t3tools/contracts/desktopAppActivation";
import { type ScopedProjectRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useEffect } from "react";
import { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { useStableCallback } from "~/hooks/useStableCallback";
import { provideEditableAppProject } from "~/lib/editableAppProject";
import { randomUUID } from "~/lib/utils";
import { readProjects } from "~/state/entities";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { localWebEditableProject } from "./localWebEditableProject";
import { localWebEditWorkspace } from "./localWebClient";
import { source } from "./sourceClient";

const isPlatform = Schema.is(DesktopAppActivationPlatform);

// Registers once. The route asks it for a project before it falls back to scratch.
export function useLocalWebEditableProject() {
  const workspace = useOpenLocalWorkspace();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const projectFor = useStableCallback(async (workspaceRoot: string) => {
    const platform = window.desktopBridge?.getClientPlatform();
    if (!workspace.ready || !isPlatform(platform))
      throw new Error("This computer's server is not connected yet");
    const opened: { ref?: ScopedProjectRef } = {};
    // The callback runs once the project exists. Returning null starts no thread, so the answer
    // is the captured project and the refusal to open a thread is expected.
    await workspace.open(
      {
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot,
        platform,
      },
      async (ref) => {
        opened.ref = ref;
        return null;
      },
    );
    const { ref } = opened;
    const project = ref
      ? readProjects().find(
          (candidate) =>
            candidate.environmentId === ref.environmentId && candidate.id === ref.projectId,
        )
      : undefined;
    if (!project) throw new Error("Agent-Native could not open the app's change folder.");
    return project;
  });
  const environmentId = useStableCallback(() => localEnvironmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the app project resolver with the route's provider for as long as the launcher is mounted.
  useEffect(
    () =>
      provideEditableAppProject(
        localWebEditableProject({
          localEnvironmentId: environmentId,
          workspace: localWebEditWorkspace,
          localAppWorkspace: (id) => source({ action: "localWorkspace", id }),
          projectFor,
        }),
      ),
    [environmentId, projectFor],
  );
}
