import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import type { ComposerThreadDraftState, DraftThreadEnvMode } from "../composerDraftStore";

type ComposerModelSelectionState = Pick<
  ComposerThreadDraftState,
  "activeProvider" | "modelSelectionByProvider" | "modelSelectionExplicit"
>;

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}

interface NewThreadHandler {
  (
    projectRef: ScopedProjectRef,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
      originApp?: string | null;
      fresh?: boolean;
    },
  ): Promise<unknown>;
}

export interface ChatThreadActionContext {
  readonly activeDraftThread: ThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  /** The workspace app open beside the chat, if any: the new thread belongs to it (Steve 11/4). */
  readonly originApp?: string | null;
  readonly handleNewThread: NewThreadHandler;
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function resolveNewThreadModelSelectionOverride(input: {
  readonly projectDefaultSelection: ModelSelection | null;
  readonly carrySelection: ModelSelection | null;
  readonly carrySourceDraftId: string | null;
  readonly destinationDraftId: string;
}): ModelSelection | null {
  return (
    input.projectDefaultSelection ??
    (input.carrySourceDraftId === input.destinationDraftId ? null : input.carrySelection)
  );
}

export async function startNewChatFromContext(
  context: ChatThreadActionContext,
  startScratch: () => Promise<unknown>,
): Promise<void> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (projectRef) await context.handleNewThread(projectRef, { fresh: true });
  else await startScratch();
}

/**
 * A project's "automatic" (null) model override must not hide the environment default, or a
 * new chat falls back to the last-used model instead of the default chosen in Settings (QA #45).
 */
export function resolveConfiguredDefaultModelSelection(
  projectResolved: ModelSelection | null,
  environmentDefault: ModelSelection | null,
): ModelSelection | null {
  return projectResolved ?? environmentDefault;
}

export function hasExplicitComposerModelSelection(
  draft: ComposerModelSelectionState | null | undefined,
): boolean {
  const activeProvider = draft?.activeProvider;
  return (
    draft?.modelSelectionExplicit === true &&
    activeProvider !== null &&
    activeProvider !== undefined &&
    draft.modelSelectionByProvider[activeProvider] !== undefined
  );
}

export function resolveThreadActionProjectRef(
  context: ChatThreadActionContext,
): ScopedProjectRef | null {
  if (context.activeThread) {
    return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
  }
  if (context.activeDraftThread) {
    return scopeProjectRef(
      context.activeDraftThread.environmentId,
      context.activeDraftThread.projectId,
    );
  }
  return context.defaultProjectRef;
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  await context.handleNewThread(
    projectRef,
    context.originApp === undefined || context.originApp === null
      ? undefined
      : { originApp: context.originApp },
  );
  return true;
}

/** Steve 11/4: an app's chat reopens that app's most recent thread, never a plain chat or another
 * app's thread. `threads` is most-recent-first, matching the thread list's own order. */
export interface AppScopedThread {
  readonly id: string;
  /** Shell app id the thread was created from; null/absent for a plain chat. */
  readonly originApp?: string | null;
  readonly latestUserAuthoredMessageAt?: string | null;
}

export type AppChatTarget =
  | { readonly kind: "reuse"; readonly threadId: string }
  | { readonly kind: "create"; readonly originApp: string };

/** How recently an app's own thread must have been active to be reopened (Steve 11/4: "from the
 * last few hours"). One constant, one place. */
export const RECENT_APP_THREAD_WINDOW_MS = 4 * 60 * 60 * 1000;

/** The thread an app's chat button should reopen, when one qualifies; the caller needs the full
 * record to navigate, so this returns it rather than an id. */
export function resolveAppChatThread<T extends AppScopedThread>(input: {
  readonly appId: string;
  readonly threads: readonly T[];
  readonly nowMs: number;
}): T | null {
  const target = resolveAppChatTarget({
    appId: input.appId,
    threads: input.threads,
    nowMs: input.nowMs,
  });
  if (target.kind !== "reuse") return null;
  return input.threads.find((thread) => thread.id === target.threadId) ?? null;
}

export function resolveAppChatTarget(input: {
  readonly appId: string;
  readonly threads: readonly AppScopedThread[];
  /** Injected so the window is testable and callers share one clock reading per action. */
  readonly nowMs: number;
}): AppChatTarget {
  const existing = input.threads.find(
    (thread) => thread.originApp === input.appId && isRecentEnoughForApp(thread, input.nowMs),
  );
  return existing
    ? { kind: "reuse", threadId: existing.id }
    : { kind: "create", originApp: input.appId };
}

function isRecentEnoughForApp(thread: AppScopedThread, nowMs: number): boolean {
  const stamp = thread.latestUserAuthoredMessageAt;
  // An app thread with no timestamp is treated as recent: it was made in this app and the window
  // is about staleness, not about penalising an untouched draft.
  if (stamp === null || stamp === undefined) return true;
  const at = Date.parse(stamp);
  if (Number.isNaN(at)) return true;
  return nowMs - at <= RECENT_APP_THREAD_WINDOW_MS;
}

/** The origin to stamp on a thread created beside an app, or null for a plain chat. */
export function threadOriginForApp(openAppId: string | null | undefined): string | null {
  const trimmed = openAppId?.trim();
  return trimmed ? trimmed : null;
}
