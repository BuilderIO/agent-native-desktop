import type { ShellAppEntry } from "@agent-native/shell";

/**
 * The workspace app a preview session belongs to, if any. Agent-opened app previews are shown as
 * that app's own tab; everything else stays a browser tab. Matching is by the profile the open
 * used first, then by the app's own origin and path so a deep link still belongs to its app.
 */
export function workspaceAppEntryForSession(
  session: { readonly profileId?: string | undefined; readonly url: string | undefined },
  entries: readonly ShellAppEntry[],
): ShellAppEntry | undefined {
  if (session.profileId !== undefined) {
    const byProfile = entries.find((entry) => entry.profileId === session.profileId);
    if (byProfile !== undefined) return byProfile;
  }
  if (session.url === undefined || session.url.length === 0) return undefined;
  let target: URL;
  try {
    target = new URL(session.url);
  } catch {
    return undefined;
  }
  return entries.find((entry) => {
    let app: URL;
    try {
      app = new URL(entry.url);
    } catch {
      return false;
    }
    if (app.origin !== target.origin) return false;
    if (target.pathname === app.pathname) return true;
    // Only a path segment boundary counts: /mail-2 must not claim /mail-21.
    return target.pathname.startsWith(`${app.pathname.replace(/\/$/, "")}/`);
  });
}
