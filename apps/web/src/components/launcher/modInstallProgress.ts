import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

type Attempt = { thread?: ScopedThreadRef };
const useAttempts = create<ReadonlyMap<string, Attempt>>(() => new Map());

export function useModInstallThread(appId: string, modId: string) {
  const key = JSON.stringify([appId, modId]);
  return useAttempts((state) => state.get(key)?.thread);
}

// Keep only the last selection per card. A late reply to an earlier Get
// must never replace the link for its retry.
export function trackModInstall(
  appId: string,
  modId: string,
  thread: Promise<ScopedThreadRef | null>,
  signal: AbortSignal,
) {
  if (signal.aborted) return;
  const key = JSON.stringify([appId, modId]);
  const attempt: Attempt = {};
  const update = (next?: Attempt) => {
    const state = new Map(useAttempts.getState());
    if (next) state.set(key, next);
    else state.delete(key);
    useAttempts.setState(state, true);
  };
  update(attempt);
  void thread.then((ref) => {
    if (useAttempts.getState().get(key) !== attempt) return;
    if (!ref || signal.aborted) update();
    else update({ thread: ref });
  });
}
