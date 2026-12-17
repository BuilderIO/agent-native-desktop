import { activeSourceChat, subscribeActiveEditor, visibleChatEditor } from "./library";
import { source } from "./sourceClient";

export type SourceDigest = { digest: string | null; stamp: string | undefined };

// The outgoing message survives draft promotion. Keep only digests, never patches or replies.
const baselines = new Map<
  string,
  SourceDigest & {
    id: string;
    prepared: boolean;
    workspace: string;
    thread: string | undefined;
    at: number;
    listingRequested: boolean;
  }
>();
// Prepared checkouts stay the source target for follow-up turns in the same editor chat. Closing
// or switching the editor ends that chat, and a recorded thread must match the caller's.
const preparedCheckouts = new Map<string, { workspace: string; thread: string | undefined }>();
let watching = false;
// How each turn's own build ended. A save credits only the request that made it, never another
// turn on the same checkout that settled while it ran. A rejected save lost to a newer change.
const outcomes = new Map<string, "saved" | "rejected">();
// Orders baselines without relying on distinct clock readings.
let clock = 0;

export async function readSourceDigest(
  id: string,
  workspace: string,
): Promise<SourceDigest | null> {
  try {
    const result = await source({ action: "sourceDraft", id, workspace });
    return { digest: result.draftDigest ?? null, stamp: result.proposalStamp };
  } catch {
    return null;
  }
}

export async function rememberSourceDraft(
  workspace: string,
  messageId: string,
  preparedApp?: string,
  known?: SourceDigest,
  thread?: string,
  listingRequested = false,
) {
  const editor = visibleChatEditor();
  const followUp = !preparedApp && editor ? preparedSourceCheckout(editor, thread) : null;
  const fromSource = preparedApp ? null : activeSourceChat(workspace);
  const id = preparedApp ?? fromSource ?? (followUp ? editor : null);
  if (!id) return;
  const checkout = fromSource || !followUp ? workspace : followUp;
  const prepared = !!preparedApp || (!fromSource && !!followUp);
  if (preparedApp) {
    preparedCheckouts.set(preparedApp, { workspace, thread });
    watching ||= !!subscribeActiveEditor((active) => {
      for (const app of preparedCheckouts.keys()) if (app !== active) preparedCheckouts.delete(app);
    });
  }
  // A long build can hold the checkout lock. Send without waiting: a late read may
  // already include this turn's edits, so the baseline stays unknown unless the
  // caller read it before sending.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const before =
    known ??
    (await Promise.race([
      readSourceDigest(id, checkout),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1500);
      }),
    ]).finally(() => clearTimeout(timer)));
  if (!before && !prepared) {
    baselines.delete(messageId);
    return;
  }
  baselines.set(messageId, {
    id,
    workspace: checkout,
    prepared,
    listingRequested,
    digest: before?.digest ?? null,
    stamp: before?.stamp,
    thread,
    at: ++clock,
  });
  if (baselines.size > 32) {
    const oldest = baselines.keys().next().value;
    if (oldest) {
      baselines.delete(oldest);
      outcomes.delete(oldest);
    }
  }
}

export function sourceBaseline(messageId: string, id: string, workspace: string) {
  const entry = baselines.get(messageId);
  return entry?.id === id && entry.workspace === workspace ? entry : null;
}

export function preparedSourceWorkspace(messageId: string, id: string) {
  const entry = baselines.get(messageId);
  return entry?.prepared && entry.id === id ? entry.workspace : null;
}

export function preparedSourceCheckout(id: string, thread?: string) {
  const entry = preparedCheckouts.get(id);
  return entry && (!entry.thread || !thread || entry.thread === thread) ? entry.workspace : null;
}

// The chat's most recent turn on this checkout and the digest it started from. A recorded thread
// must match the caller's, so another chat's turn never decides or takes credit for this build.
export function latestSourceTurn(id: string, workspace: string, thread?: string) {
  let latest: { messageId: string; digest: string | null; at: number } | undefined;
  for (const [messageId, entry] of baselines)
    if (
      entry.id === id &&
      entry.workspace === workspace &&
      (!entry.thread || !thread || entry.thread === thread) &&
      (!latest || entry.at > latest.at)
    )
      latest = { messageId, digest: entry.digest, at: entry.at };
  return latest ?? null;
}

export function noteSourceOutcome(messageId: string | undefined, outcome: "saved" | "rejected") {
  if (messageId && baselines.has(messageId)) outcomes.set(messageId, outcome);
}

export function sourceOutcome(messageId: string) {
  return outcomes.get(messageId);
}
