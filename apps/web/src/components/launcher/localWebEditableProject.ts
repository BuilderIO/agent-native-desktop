import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import type { EditableAppProject } from "~/lib/editableAppProject";

const prefix = "editor:";

export interface LocalWebEditableDeps {
  readonly localEnvironmentId: () => EnvironmentId | null;
  readonly workspace: (id: string) => Promise<{ readonly workspace: string }>;
  // The project for a folder, added when it is new. It starts no thread.
  readonly projectFor: (workspaceRoot: string) => Promise<EnvironmentProject>;
  readonly editable?: (id: string) => boolean;
}

/**
 * Binds an editable local web app's chats to its change folder. Other apps, apps whose Get is still
 * closed and other environments are left to the route's own scratch project.
 */
export function localWebEditableProject(deps: LocalWebEditableDeps): EditableAppProject {
  const editable = deps.editable ?? isLocalWebEditable;
  return async (environmentId, tab) => {
    const id = tab.startsWith(prefix) ? tab.slice(prefix.length) : "";
    if (!isLocalWebId(id) || !editable(id) || deps.localEnvironmentId() !== environmentId)
      return null;
    const { workspace } = await deps.workspace(id);
    return { project: await deps.projectFor(workspace), workspace };
  };
}
