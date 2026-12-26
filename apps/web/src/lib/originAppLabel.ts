import { shellAppKey, workspaceRpcAppId, type ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function resolveThreadAppSelection(input: {
  currentApp: ShellAppEntry | null;
  panelOpen: boolean;
  entries: readonly ShellAppEntry[];
  originApp: string | null | undefined;
  /** The app the thread last showed beside it, which wins over the app it was started from. */
  lastApp?: string | null | undefined;
  threadEnvironmentId: EnvironmentId;
  paneEnvironmentId: EnvironmentId | null;
}): ShellAppEntry | null {
  if (input.threadEnvironmentId !== input.paneEnvironmentId) return input.currentApp;
  if (input.lastApp === null) return null;
  if (input.lastApp !== undefined) {
    return (
      resolveOriginAppLabel(input.entries, input.lastApp) ??
      resolveOriginAppLabel(input.entries, input.originApp) ??
      input.currentApp
    );
  }
  if (!input.currentApp || !input.panelOpen) return input.currentApp;
  const app = resolveOriginAppLabel(input.entries, input.originApp);
  return app && shellAppKey(app) !== shellAppKey(input.currentApp) ? app : input.currentApp;
}

/**
 * The app label a thread row shows: the workspace app the thread was started from (Steve 11/4
 * per-app chats). A plain chat has no label, and an app that is not in this build's catalog shows
 * nothing rather than a broken icon.
 */
export function resolveOriginAppLabel(
  entries: readonly ShellAppEntry[],
  originApp: string | null | undefined,
): ShellAppEntry | null {
  if (!originApp) return null;
  return (
    entries.find(
      (entry) =>
        shellAppKey(entry) === originApp ||
        workspaceRpcAppId(entry) === originApp ||
        entry.appId === originApp,
    ) ?? null
  );
}

/** What a thread row's meta line says: the app when the thread came from one, the project otherwise,
 * and nothing at all for a plain scratch chat - never the "No project" placeholder (Steve 11/4). */
export function resolveThreadMetaLabel(input: {
  readonly originAppName: string | null | undefined;
  readonly projectDisplayName: string | null | undefined;
  readonly scratchProjectTitle: string;
}): string | null {
  const appName = input.originAppName?.trim();
  if (appName) return appName;
  const projectName = input.projectDisplayName?.trim();
  if (!projectName || projectName === input.scratchProjectTitle) return null;
  return projectName;
}
