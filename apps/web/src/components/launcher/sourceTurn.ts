import { activeSourceChat, subscribeActiveEditor, visibleChatEditor } from "./library";
import { source } from "./sourceClient";

export type SourceDigest = { digest: string | null; stamp: string | undefined };

// The outgoing message survives draft promotion. Keep only digests, never patches or replies.
const baselines = new Map<
  string,
  SourceDigest & { id: string; prepared: boolean; workspace: string; at: number }
>();
// Prepared checkouts stay the source target for follow-up turns in the same editor chat. Closing
// or switching the editor ends that chat, and a recorded thread must match the caller's.
const preparedCheckouts = new Map<string, { workspace: string; thread: string | undefined }>();
let watching = false;
const saved = new Map<string, number>();
// Orders baselines and saves without relying on distinct clock readings.
let clock = 0;

const key = (id: string, workspace: string) => JSON.stringify([id, workspace]);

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
    digest: before?.digest ?? null,
    stamp: before?.stamp,
    at: ++clock,
  });
  if (baselines.size > 32) {
    const oldest = baselines.keys().next().value;
    if (oldest) baselines.delete(oldest);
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

// The digest the checkout had before its most recent turn, or null when no turn recorded one.
export function latestSourceDigest(id: string, workspace: string) {
  let latest: { digest: string | null; at: number } | undefined;
  for (const entry of baselines.values())
    if (entry.id === id && entry.workspace === workspace && (!latest || entry.at > latest.at))
      latest = entry;
  return latest?.digest ?? null;
}

export function noteSourceSaved(id: string, workspace: string) {
  saved.set(key(id, workspace), ++clock);
}

export function sourceSavedSince(id: string, workspace: string, at: number) {
  return (saved.get(key(id, workspace)) ?? 0) > at;
}
