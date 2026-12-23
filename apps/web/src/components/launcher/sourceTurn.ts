import { currentAppCaptureTarget, type AppCaptureTarget } from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { DateTime } from "effect";
import { activeSourceChat, subscribeActiveEditor, visibleChatEditor } from "./library";
import { source } from "./sourceClient";
import { isExternalNativeApp } from "./nativeExternalClient";

export type SourceDigest = {
  interruptedSave?: boolean;
  digest: string | null;
  stamp: string | undefined;
};

export type TurnSaveReceipt =
  | { readonly status: "building"; readonly promise: Promise<unknown>; readonly digest?: string }
  | {
      readonly status: "saved";
      readonly changeId: string;
      readonly digest?: string;
      readonly owner: string | undefined;
    }
  | { readonly status: "rejected"; readonly digest?: string }
  | {
      readonly status: "refused";
      readonly reason: "stale" | "baseline" | "failed" | "clean" | "changed";
      readonly detail?: string;
      readonly digest?: string;
    };

export interface BackgroundSourceOwner {
  readonly appId: string;
  readonly messageId: string;
}

// The outgoing message survives draft promotion. Keep only digests, never patches or replies.
const baselines = new Map<
  string,
  SourceDigest & {
    id: string;
    prepared: boolean;
    background?: boolean;
    document?: WeakRef<AppCaptureTarget>;
    workspace: string;
    thread: string | undefined;
    at: number;
    listingRequested: boolean;
    selectedChange?: string;
    finalDigest?: string;
  }
>();
// Prepared checkouts belong to their turn's thread and app so moving around on the Mac never
// discards an in-flight background edit's checkout, while foreground conversation switches
// still clear non-background prepared checkouts.
const preparedCheckouts = new Map<
  string,
  { workspace: string; thread: string | undefined; background?: boolean }
>();
subscribeActiveEditor(() => {
  for (const [key, entry] of preparedCheckouts) {
    if (!entry.background && (!entry.thread || !backgroundOwners.has(entry.thread))) {
      preparedCheckouts.delete(key);
    }
  }
});
const receipts = new Map<string, TurnSaveReceipt>();
// Background phone edits own their thread and app independently of the visible Mac tab.
const backgroundOwners = new Map<string, BackgroundSourceOwner>();
// Baseline reads still waiting on the checkout lock after their turn was sent.
const lateReads = new Map<
  string,
  { id: string; workspace: string; thread: string | undefined; done: Promise<void> }
>();
// Orders baselines without relying on distinct clock readings.
let clock = 0;

function checkoutKey(id: string, thread?: string) {
  return thread ? `${thread}\u0000${id}` : id;
}

export function registerBackgroundSourceThread(threadKey: string, owner: BackgroundSourceOwner) {
  backgroundOwners.set(threadKey, owner);
}

export function clearBackgroundSourceThread(threadKey: string, messageId?: string) {
  const existing = backgroundOwners.get(threadKey);
  if (!existing) return;
  if (messageId && existing.messageId && existing.messageId !== messageId) return;
  backgroundOwners.delete(threadKey);
  const threadId = parseScopedThreadKey(threadKey)?.threadId;
  preparedCheckouts.delete(checkoutKey(existing.appId, threadId));
}

export function backgroundSourceOwner(threadKey: string): BackgroundSourceOwner | undefined {
  return backgroundOwners.get(threadKey);
}

export function isBackgroundSourceTurn(
  ref: ScopedThreadRef,
  appId: string,
  messageId?: string,
): boolean {
  const key = scopedThreadKey(ref);
  const owner = backgroundOwners.get(key);
  if (!owner || owner.appId !== appId) return false;
  return owner.messageId === messageId;
}

export function recordTurnSaveReceipt(
  messageId: string | undefined,
  receipt: TurnSaveReceipt,
): void {
  if (!messageId) return;
  if (receipts.get(messageId)?.status === "saved") return;
  receipts.set(messageId, receipt);
  for (const listener of listeners) listener();
  if (receipts.size > 64) {
    const oldest = receipts.keys().next().value;
    if (oldest) receipts.delete(oldest);
  }
}

const listeners = new Set<() => void>();
export function subscribeSaveReceipts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function turnSaveReceipt(messageId: string | undefined): TurnSaveReceipt | undefined {
  return messageId ? receipts.get(messageId) : undefined;
}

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
  selectedChange?: string,
  options?: { readonly background?: boolean },
) {
  const background = options?.background === true;
  const editor = background ? null : visibleChatEditor();
  const followUp = !preparedApp && editor ? preparedSourceCheckout(editor, thread) : null;
  const fromSource = preparedApp || background ? null : activeSourceChat(workspace);
  const id = preparedApp ?? fromSource ?? (followUp ? editor : null);
  // A native profile has no source checkout to diff or rebuild.
  if (!id || isExternalNativeApp({ id })) return;
  // Never borrow the visible Mac document for a background phone edit.
  const target = background ? null : currentAppCaptureTarget("editor:" + id);
  const checkout = fromSource || !followUp ? workspace : followUp;
  const prepared = !!preparedApp || (!fromSource && !!followUp);
  if (preparedApp) {
    preparedCheckouts.set(checkoutKey(preparedApp, thread), { workspace, thread, background });
    if (!thread) preparedCheckouts.set(preparedApp, { workspace, thread, background });
  }
  receipts.delete(messageId);
  // A long build of this app holds the checkout lock, so the read may wait for it. Send without
  // waiting: a late read may already include this turn's edits, so it only counts once it finds
  // the checkout clean, which no edit of this turn can produce. Otherwise the baseline stays unknown,
  // and the turn still counts as the chat's latest, so an earlier clean turn never decides for it.
  const remember = (digest: SourceDigest | null) => {
    baselines.set(messageId, {
      id,
      workspace: checkout,
      prepared,
      ...(background ? { background: true } : {}),
      ...(target && { document: new WeakRef(target) }),
      listingRequested,
      ...(selectedChange ? { selectedChange } : {}),
      digest: digest?.digest ?? null,
      stamp: digest?.stamp,
      ...(digest?.interruptedSave && { interruptedSave: true }),
      thread,
      at,
    });
  };
  const at = ++clock;
  lateReads.delete(messageId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = known ? Promise.resolve(known) : readSourceDigest(id, checkout);
  const before = await Promise.race([
    read,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 1500);
    }),
  ]).finally(() => clearTimeout(timer));
  remember(before ?? null);
  if (before === undefined) {
    const done = read.then((digest) => {
      if (lateReads.get(messageId)?.done !== done) return;
      lateReads.delete(messageId);
      if (digest?.digest === "" && baselines.get(messageId)?.digest === null) remember(digest);
    });
    lateReads.set(messageId, { id, workspace: checkout, thread, done });
  }
  if (thread && !background && !listingRequested) {
    const { observeLocalSourceTurn } = await import("./sourceSettlement");
    observeLocalSourceTurn(thread, messageId);
  }
  if (baselines.size > 32) {
    const oldest = baselines.keys().next().value;
    if (oldest) {
      const evicted = baselines.get(oldest);
      baselines.delete(oldest);
      receipts.delete(oldest);
      if (evicted?.thread) {
        const stillReferenced = [...baselines.values()].some(
          (entry) => entry.id === evicted.id && entry.thread === evicted.thread,
        );
        if (!stillReferenced) {
          preparedCheckouts.delete(checkoutKey(evicted.id, evicted.thread));
        }
      }
    }
  }
}

// Waits for this chat's baseline reads on this checkout that outlived the send, so a decision sees
// their result. Reads of other apps or chats never hold it.
export async function settledSourceTurns(id: string, workspace: string, thread?: string) {
  await Promise.all(
    [...lateReads.values()]
      .filter(
        (read) => read.id === id && read.workspace === workspace && sameThread(read.thread, thread),
      )
      .map((read) => read.done),
  );
}

function sameThread(recorded: string | undefined, thread: string | undefined) {
  return !recorded || !thread || recorded === thread;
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
  if (thread) {
    const scoped = preparedCheckouts.get(checkoutKey(id, thread));
    if (scoped) return scoped.workspace;
  }
  const entry = preparedCheckouts.get(id);
  return entry && (!entry.thread || !thread || entry.thread === thread) ? entry.workspace : null;
}

// The chat's most recent turn on this checkout and the digest it started from. A recorded thread
// must match the caller's, so another chat's turn never decides or takes credit for this build.
export function latestSourceTurn(id: string, workspace: string, thread?: string) {
  let latest:
    | { messageId: string; digest: string | null; at: number; selectedChange?: string }
    | undefined;
  for (const [messageId, entry] of baselines)
    if (
      entry.id === id &&
      entry.workspace === workspace &&
      sameThread(entry.thread, thread) &&
      (!latest || entry.at > latest.at)
    )
      latest = {
        messageId,
        digest: entry.digest,
        at: entry.at,
        ...(entry.selectedChange ? { selectedChange: entry.selectedChange } : {}),
      };
  return latest ?? null;
}

export function sourceOwner(messageId: string) {
  return baselines.get(messageId);
}
/** Chronological user message IDs belonging to `run`, always including `run.userMessageId`. */
export function runUserMessageIds(
  run: { readonly id: string; readonly userMessageId: string },
  messages?: ReadonlyArray<{
    readonly id: string;
    readonly runId: string | null;
    readonly role: string;
    readonly createdAt: DateTime.DateTime;
  }>,
): readonly string[] {
  const ordered = (messages ?? [])
    .filter((message) => message.runId === run.id && message.role === "user")
    .toSorted((a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt))
    .map((message) => message.id);
  return ordered.includes(run.userMessageId) ? ordered : [run.userMessageId, ...ordered];
}

/**
 * Resolves the run's active source message when a steer prepared a newer baseline than the run's
 * original message. Falls back to `fallback` when none of the run's messages recorded a baseline.
 */
export function resolveSourceTurnMessageId(
  messageIds: readonly string[],
  fallback: string,
  id: string,
  sourceWorkspace: string | null,
): string {
  let latest: { messageId: string; at: number } | undefined;
  for (const messageId of messageIds) {
    const entry = baselines.get(messageId);
    if (!entry || entry.id !== id) continue;
    if (sourceWorkspace ? entry.workspace !== sourceWorkspace : !entry.prepared) continue;
    if (!latest || entry.at > latest.at) latest = { messageId, at: entry.at };
  }
  return latest?.messageId ?? fallback;
}
