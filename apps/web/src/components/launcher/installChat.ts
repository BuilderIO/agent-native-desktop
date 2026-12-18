import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import { acquireById, acquireCatalogApp, editors, type ContinueInstall } from "./library";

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
  const taken = Promise.withResolvers<void>();
  const release = () => {
    if (pending.delete(key)) taken.resolve();
  };
  pending.set(key, {
    app,
    claim: (visible) => {
      pending.delete(key);
      return resume(visible).finally(() => taken.resolve());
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
  if (action === "get" && handoff?.app === app) {
    return handoff.claim(visible);
  }
  if (!visible()) {
    return { status: "unavailable" as const };
  }
  if (action === "open") return acquireById(app, action);
  return acquireCatalogApp(
    editors.find((entry) => entry.id === app),
    action,
    visible,
  );
}
