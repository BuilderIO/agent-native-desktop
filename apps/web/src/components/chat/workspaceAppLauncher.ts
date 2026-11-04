import type { ShellAppEntry } from "@agent-native/shell";
import { createContext, useContext } from "react";

/**
 * Opens a workspace app as its own right-panel tab. Provided by the chat route, which owns the
 * thread and the preview session command, so the surface launcher can list the workspace apps
 * without ChatView having to carry another prop through.
 */
export interface WorkspaceAppLauncher {
  readonly openApp: (entry: ShellAppEntry) => void;
}

const WorkspaceAppLauncherContext = createContext<WorkspaceAppLauncher | null>(null);

export const WorkspaceAppLauncherProvider = WorkspaceAppLauncherContext.Provider;

/** Null outside the desktop chat route, where no app surface can be opened. */
export const useWorkspaceAppLauncher = (): WorkspaceAppLauncher | null =>
  useContext(WorkspaceAppLauncherContext);
