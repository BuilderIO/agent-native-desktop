/** How long a pane read waits for a slow or throttled page before judging it. */
export const WORKSPACE_APP_LOAD_WAIT_MS = 8000;

/** Visible text shorter than this is an empty shell, not content. */
export const WORKSPACE_APP_MIN_CONTENT_LENGTH = 60;

export const WORKSPACE_APP_PARTIAL_NOTE = "The page is still loading; this may be partial.";

export type WorkspaceAppReadVerdict = "ready" | "partial" | "failed" | "wait";

/**
 * A slow page is not a failed page: keep waiting until the budget is spent, then return what
 * is visible (flagged partial when still busy or on a different route) and fail only when
 * nothing rendered or the wrong app is showing.
 */
export function judgeWorkspaceAppRead(
  current: { screen: string; busy: boolean },
  state: { selected: boolean; locationMatches: boolean; expired: boolean },
): WorkspaceAppReadVerdict {
  if (!state.selected) return "failed";
  const hasContent = current.screen.length >= WORKSPACE_APP_MIN_CONTENT_LENGTH;
  if (hasContent && state.locationMatches && !current.busy) return "ready";
  if (!state.expired) return "wait";
  // A redirect or an open panel can change the URL of a page that did render; show it.
  return hasContent ? "partial" : "failed";
}

/** Whether a snapshot shows real content, which is what clears a stale read error. */
export function workspaceAppContentRendered(current: { screen: string; signIn?: boolean }) {
  return !current.signIn && current.screen.length >= WORKSPACE_APP_MIN_CONTENT_LENGTH;
}

/** Shown to the agent when the Mail pane read fails, so it answers instead of stopping. */
export const MAIL_PANE_FALLBACK =
  ' Pane not rendered yet: if tool search lists Mail\'s "list-mail-for-chat", answer from it ({folder:"inbox",split:"important"} or {query}); otherwise say Mail is still loading and retry once.';
