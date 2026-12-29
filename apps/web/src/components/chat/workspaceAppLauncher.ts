import type { ShellAppEntry } from "@agent-native/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, useContext } from "react";

/**
 * Opens a workspace app as its own right-panel tab. Provided by the chat route, which owns the
 * thread and the preview session command, so the surface launcher can list the workspace apps
 * without ChatView having to carry another prop through.
 */
export interface WorkspaceAppLauncher {
  /** `path` names a page inside the app; omitted, the app opens where it was. */
  readonly openApp: (entry: ShellAppEntry, path?: string, targetThread?: ScopedThreadRef) => void;
}

const WorkspaceAppLauncherContext = createContext<WorkspaceAppLauncher | null>(null);

export const WorkspaceAppLauncherProvider = WorkspaceAppLauncherContext.Provider;

/** Null outside the desktop chat route, where no app surface can be opened. */
export const useWorkspaceAppLauncher = (): WorkspaceAppLauncher | null =>
  useContext(WorkspaceAppLauncherContext);

/** What a launcher row can do where the person is standing. */
export type WorkspaceAppLauncherPlan =
  | { readonly kind: "app-surface" }
  | { readonly kind: "open-app" };

/**
 * An App surface is a preview session scoped to a thread, so it needs one to sit beside. A draft has
 * no thread yet; there the launcher opens the app itself - the same thing the sidebar and the app
 * shortcuts do - instead of refusing a click the person already made.
 */
export function planWorkspaceAppOpen(
  target: "thread" | "draft" | "none",
): WorkspaceAppLauncherPlan {
  return target === "thread" ? { kind: "app-surface" } : { kind: "open-app" };
}
