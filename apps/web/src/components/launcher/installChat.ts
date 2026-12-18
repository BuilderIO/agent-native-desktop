import { hideWorkspaceApp } from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { flushSync } from "react-dom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import {
  acquireById,
  acquireCatalogApp,
  activeEditor,
  currentSelection,
  editors,
  isAppTab,
  revealEditorChat,
  visibleChatEditor,
  type ContinueInstall,
} from "./library";
import { isExternalNativeApp } from "./nativeExternalClient";
import { localTabPlaced } from "./useLocalTab";

type Handoff = {
  app: string;
  claim: ContinueInstall;
};
const pending = new Map<string, Handoff>();

// The Store keeps the Get pending until this scratch chat takes it over or its first run ends.
export async function dispatchInstall(
  thread: ScopedThreadRef,
  app: string,
  send: () => Promise<void>,
  resume: ContinueInstall,
) {
  const key = scopedThreadKey(thread);
  const selection = currentSelection();
  const taken = Promise.withResolvers<void>();
  const release = () => {
    if (pending.delete(key)) taken.resolve();
  };
  pending.set(key, {
    app,
    claim: (visible) => {
      pending.delete(key);
      const current = selection === currentSelection();
      return resume(() => current && visible()).finally(() => taken.resolve());
    },
  });
  const timeout = setTimeout(release, 10 * 60_000);
  let runId: string | undefined;
  const unsubscribe = appAtomRegistry.subscribe(
    environmentThreadShells.quietThreadShellAtom(thread),
    (shell) => {
      runId ??= shell?.latestRun?.runId;
      if (
        (runId && shell?.latestRun?.runId !== runId) ||
        shell?.archivedAt ||
        shell?.deletedAt ||
        shell?.source.latestRunStopRequested ||
        (shell?.latestRun &&
          !["preparing", "queued", "starting", "running", "waiting"].includes(
            shell.latestRun.status,
          ))
      )
        release();
    },
  );
  try {
    await send();
    await taken.promise;
  } finally {
    clearTimeout(timeout);
    unsubscribe();
    release();
  }
}

export async function acquireFromChat(
  thread: ScopedThreadRef,
  app: string,
  action: "get" | "open",
  visible: () => boolean,
) {
  const handoff = pending.get(scopedThreadKey(thread));
  const claim = action === "get" && handoff?.app === app ? handoff.claim : undefined;
  if (!claim && !visible()) return { status: "unavailable" as const };
  const entry = editors.find((item) => item.id === app);
  const result = claim
    ? await claim(visible)
    : entry
      ? await acquireCatalogApp(entry, action, visible)
      : await acquireById(app, action);
  if (result.status !== "opened" || isExternalNativeApp({ id: app })) return result;

  const id = activeEditor();
  const superseded = { ...result, status: "superseded" as const };
  if (!visible() || !id || (id !== app && id !== `local:${app}`)) return superseded;
  // A full-page launch is hidden on a chat route. Commit the split before checking the guest slot.
  flushSync(() => {
    hideWorkspaceApp();
    revealEditorChat();
  });
  const selection = currentSelection();
  const placed = isAppTab(id) || id === "t3" ? await localTabPlaced(id) : true;
  if (!visible() || selection !== currentSelection() || visibleChatEditor() !== id)
    return superseded;
  const pane = document.querySelector(`[data-style-tab="${CSS.escape(id)}"]`);
  return placed && pane?.clientWidth && pane.clientHeight ? result : { status: "failed" as const };
}
