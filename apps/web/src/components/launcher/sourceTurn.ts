import { activeSourceChat } from "./library";
import { source } from "./sourceClient";

// The outgoing message survives draft promotion. Keep only digests, never patches or replies.
const baselines = new Map<
  string,
  { id: string; workspace: string; digest: string | null; stamp: string | undefined }
>();

async function readSourceDigest(id: string, workspace: string) {
  try {
    const result = await source({ action: "sourceDraft", id, workspace });
    return { digest: result.draftDigest ?? null, stamp: result.proposalStamp };
  } catch {
    return null;
  }
}

export async function rememberSourceDraft(workspace: string, messageId: string) {
  const id = activeSourceChat(workspace);
  if (!id) return;
  // A long preview can hold the checkout lock. Send normally with an unknown baseline in that case.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const before = await Promise.race([
    readSourceDigest(id, workspace),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 1500);
    }),
  ]).finally(() => clearTimeout(timer));
  baselines.set(messageId, { id, workspace, digest: before?.digest ?? null, stamp: before?.stamp });
  if (baselines.size > 32) {
    const oldest = baselines.keys().next().value;
    if (oldest) baselines.delete(oldest);
  }
}

export function sourceBaseline(messageId: string, id: string, workspace: string) {
  const entry = baselines.get(messageId);
  return entry?.id === id && entry.workspace === workspace ? entry.digest : null;
}

export function proposalChanged(messageId: string, workspace: string, stamp: string | undefined) {
  const before = baselines.get(messageId);
  return before?.workspace === workspace && before.stamp !== stamp;
}
