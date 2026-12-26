import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useComposerDraftStore } from "../composerDraftStore";
import { useThreadShell } from "../state/entities";
import { isBrowserOrigin } from "./browserOrigin";

/** Whether a thread is the browser chat, whether or not its first message has been sent. */
export function useIsBrowserThread(threadRef: ScopedThreadRef): boolean {
  const originApp = useThreadShell(threadRef)?.originApp;
  const draftOrigin = useComposerDraftStore(
    (store) => store.getDraftThreadByRef(threadRef)?.originApp ?? null,
  );
  return isBrowserOrigin(originApp) || isBrowserOrigin(draftOrigin);
}
