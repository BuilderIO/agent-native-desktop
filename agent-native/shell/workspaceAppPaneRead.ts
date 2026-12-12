/**
 * How long a pane read waits for a slow or throttled page before judging it. The agent's answer
 * waits on this, so it stays short: the app's data tools, not the pane, are the source of truth.
 */
export const WORKSPACE_APP_LOAD_WAIT_MS = 1200;
// A write whose pane has not settled refetches once more and waits this long before the read gives up.
export const WORKSPACE_APP_RETRY_WAIT_MS = 1500;

/** How long showing a view waits for its content once the route is confirmed. */
export const WORKSPACE_APP_SHOW_SETTLE_MS = 1200;

/** Visible text shorter than this is an empty shell, not content. */
export const WORKSPACE_APP_MIN_CONTENT_LENGTH = 60;

/** Model-facing: a snapshot caveat, not something to report when the answer came from data. */
export const WORKSPACE_APP_PARTIAL_NOTE =
  "Pane snapshot only; it may lack rows that are still loading. Use the app's data tools for content, and mention incompleteness to the user only if data you needed is missing.";

export type WorkspaceAppReadVerdict = "ready" | "partial" | "failed" | "wait";

/**
 * A slow page is not a failed page: keep waiting until the budget is spent, then return what
 * is visible (flagged partial when still busy or on a different route) and fail only when
 * nothing rendered or the wrong app is showing.
 */
export function judgeWorkspaceAppRead(
  current: { screen: string; busy: boolean; serverError?: boolean },
  state: { selected: boolean; locationMatches: boolean; expired: boolean; show?: boolean },
): WorkspaceAppReadVerdict {
  if (!state.selected || current.serverError) return "failed";
  // A shown view needs no minimum text, but its rows must have landed: agents answer from it.
  if (state.show && state.locationMatches)
    return !current.busy ? "ready" : state.expired ? "partial" : "wait";
  const hasContent = current.screen.length >= WORKSPACE_APP_MIN_CONTENT_LENGTH;
  if (hasContent && state.locationMatches && !current.busy) return "ready";
  if (!state.expired) return "wait";
  // A redirect or an open panel can change the URL of a page that did render; show it.
  return hasContent ? "partial" : "failed";
}

/** Whether a snapshot shows real content, which is what clears a stale read error. */
export function workspaceAppContentRendered(current: {
  screen: string;
  signIn?: boolean;
  serverError?: boolean;
}) {
  return (
    !current.signIn &&
    !current.serverError &&
    current.screen.length >= WORKSPACE_APP_MIN_CONTENT_LENGTH
  );
}

/** Shown to the agent when the Mail pane read fails, so it answers instead of stopping. */
export const MAIL_PANE_FALLBACK =
  ' Pane not rendered yet: if tool search lists Mail\'s "list-mail-for-chat", answer from it ({folder:"inbox",split:"important"} or {query}); otherwise say Mail is still loading and retry once.';

export type PaneSettleOutcome = "ack" | "dom-settled" | "timeout" | "error";

export interface PaneSettleDetails {
  readonly paneSettleOutcome?: PaneSettleOutcome;
  readonly paneSettleMs?: number;
  readonly paneSettleFallbackMs?: number;
}
