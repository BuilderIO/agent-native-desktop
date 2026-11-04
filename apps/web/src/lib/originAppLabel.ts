import { shellAppKey, type ShellAppEntry } from "@agent-native/shell";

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
    entries.find((entry) => shellAppKey(entry) === originApp || entry.appId === originApp) ?? null
  );
}
