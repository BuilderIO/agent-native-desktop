import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { readThreadLayout } from "~/appChatStore";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { readThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";

type Attempt = {
  appId: string;
  environmentId: EnvironmentId;
  pending: Promise<ScopedThreadRef | null>;
  thread?: ScopedThreadRef;
};
const useAttempts = create<ReadonlyMap<string, Attempt>>(() => new Map());

function cardKey(appId: string, modId: string) {
  return JSON.stringify([readPrimaryEnvironmentId(), appId, modId]);
}

export function useModInstallThread(appId: string, modId: string, saved?: ScopedThreadRef | null) {
  const key = cardKey(appId, modId);
  const attempt = useAttempts((state) => state.get(key));
  return attempt ? attempt.thread : saved;
}

function latestAttempt(appId: string, modId?: string) {
  const attempts = useAttempts.getState();
  if (modId !== undefined) return attempts.get(cardKey(appId, modId));
  const environmentId = readPrimaryEnvironmentId();
  let latest: Attempt | undefined;
  for (const attempt of attempts.values()) {
    if (attempt.appId === appId && attempt.environmentId === environmentId) latest = attempt;
  }
  return latest;
}

// Open can race thread creation. Keep Get order even when a retry resolves
// first or one of several selections sharing the same thread is cancelled.
export async function resolveModInstallThread(
  appId: string,
  modId?: string,
  restore?: () => ScopedThreadRef | null,
) {
  const attempt = latestAttempt(appId, modId);
  const thread = attempt ? await attempt.pending : restore?.();
  if (
    !thread ||
    thread.environmentId !== readPrimaryEnvironmentId() ||
    latestAttempt(appId, modId)?.pending !== attempt?.pending ||
    readThreadLayout(scopedThreadKey(thread))?.closed
  )
    return null;
  const shell = readThreadShell(thread);
  // A newly created thread may precede its shell. A saved one must still be accessible.
  if (!shell) return attempt ? thread : null;
  return isLiveAppChat(shell) ? thread : null;
}

export function trackModInstall(
  appId: string,
  modId: string,
  pending: Promise<ScopedThreadRef | null>,
  signal: AbortSignal,
) {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId || signal.aborted) return;
  const key = cardKey(appId, modId);
  let attempt: Attempt = { appId, environmentId, pending };
  const state = new Map(useAttempts.getState());
  state.delete(key);
  state.set(key, attempt);
  const withdraw = () => {
    if (useAttempts.getState().get(key) !== attempt) return;
    const next = new Map(useAttempts.getState());
    next.delete(key);
    useAttempts.setState(next, true);
  };
  signal.addEventListener("abort", withdraw, { once: true });
  useAttempts.setState(state, true);
  void pending.then((thread) => {
    if (useAttempts.getState().get(key) !== attempt) return;
    if (
      !thread ||
      thread.environmentId !== environmentId ||
      environmentId !== readPrimaryEnvironmentId()
    ) {
      withdraw();
      return;
    }
    attempt = { ...attempt, thread };
    useAttempts.setState(new Map(useAttempts.getState()).set(key, attempt), true);
  });
}
