import { CHECK_INSTALLS_EVENT, QUITTING_EVENT } from "@agent-native/shell/unsavedEditors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { readThreadShells } from "~/state/entities";
import type { AnyRouter } from "@tanstack/react-router";
import { getOnboardingProviderState } from "~/onboarding/providerReadiness.logic";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { changeHostMod, changeRuntimeMod } from "./hostMods";
import { hasAppProvider, runningInstallNames, startCatalogInstall } from "./installSession";
import { acquire, editors, isAppInstalled } from "./library";
import { localWebModListings } from "./developerToolsCatalog";
import { runModInstall } from "./modInstall";
import { isExternalNativeApp } from "./nativeExternalClient";
import { runtimeMods } from "./runtimeMods";
import {
  expireInstall,
  forgetSavedInstall,
  holdSavedInstall,
  installRevision,
  isQuitting,
  noteQuitting,
  pruneSavedInstalls,
  readSavedInstall,
  savedInstallEnd,
  savedInstalls,
  writeSavedInstall,
  type HeldInstall,
  type SavedInstall,
  type SavedInstallEnd,
} from "./savedInstalls";
import type { useAdaptationHost } from "./useAdaptationHost";
import { reviewedModsForAgent } from "./useReviewedMods";

type Launcher = { router: AnyRouter; host: ReturnType<typeof useAdaptationHost> };

if (typeof window !== "undefined") {
  // Asked before a close, a reload or a quit that can still be cancelled, so it only answers.
  window.addEventListener(CHECK_INSTALLS_EVENT, (event) => {
    const detail = (event as CustomEvent<{ names?: string[]; chats?: string[] }>).detail;
    detail?.names?.push(...runningInstallNames());
    detail?.chats?.push(
      ...readThreadShells()
        .filter(isThreadWorking)
        .map((thread) => thread.title.trim()),
    );
  });
  window.addEventListener(QUITTING_EVENT, (event) => {
    noteQuitting((event as CustomEvent<{ quitting?: boolean }>).detail?.quitting === true);
  });
}

function end(held: HeldInstall, ended: SavedInstallEnd) {
  writeSavedInstall({ ...held.record, ended });
  held.release();
}

/** False once the person stopped it, or the chat it belongs to is gone. */
async function stillWanted(record: SavedInstall, thread: ScopedThreadRef) {
  const atom = environmentThreadDetails.quietThreadAtom(thread);
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom,
    predicate: (detail) => !!detail?.projection,
    timeoutMs: 30_000,
  });
  const projection = appAtomRegistry.get(atom)?.projection;
  // An unread chat proves nothing. Leave the Get for the next start.
  if (!projection) return;
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(thread));
  if (shell?.archivedAt || shell?.deletedAt) return false;
  const run = projection.runs.find((entry) => entry.userMessageId === record.messageId);
  return !(
    run &&
    (run.status === "rolled_back" ||
      (shell?.source?.latestRunStopRequested && shell.latestRun?.runId === run.id))
  );
}

/** Presses Get again for exactly this app or mod, in its own chat. Returns once it has begun. */
async function start(
  held: HeldInstall,
  { router, host }: Launcher,
): Promise<{ finished: Promise<unknown> } | undefined> {
  const { appId, modId, name } = held.record;
  const app = editors.find((entry) => entry.id === appId);
  if (!modId) {
    if (!app) return void end(held, "stopped");
    if (isAppInstalled(appId)) return void end(held, "installed");
    const install = startCatalogInstall(appId, () => false, { router, resume: held });
    return { finished: acquire(app, { current: () => false, install }) };
  }
  const runtime = Object.values(runtimeMods).find((mod) => mod.id === modId && mod.supports(appId));
  if (
    runtime ||
    (app && isExternalNativeApp(app)) ||
    localWebModListings.some((mod) => mod.appId === appId && mod.id === modId)
  ) {
    const late = new AbortController();
    // Getting the app first can take longer than the choice lasts.
    const saving = () => {
      if (expireInstall(held)) late.abort();
      late.signal.throwIfAborted();
    };
    const apply = async (signal: AbortSignal) => {
      if (runtime) return changeRuntimeMod(appId, modId, true, signal, saving);
      const outcome = await changeHostMod(appId, modId, true, signal, saving);
      return outcome === "reload" ? outcome : outcome === "changed";
    };
    const options = { nativeMod: true, resume: held, signal: late.signal };
    return { finished: runModInstall(appId, modId, name, router, apply, options) };
  }
  const row = (await reviewedModsForAgent.read()).items.find(
    (item) => item.id === modId && item.appId === appId,
  );
  if (!row) return void end(held, "stopped");
  if (row.installed) return void end(held, "installed");
  return { finished: reviewedModsForAgent.resume(modId, { router, host }, held) };
}

/** Returns once the Get runs again, so the next one keeps its place behind it. */
async function resume(id: string, unlock: () => void, launcher: () => Launcher) {
  const record = readSavedInstall(id);
  if (!record || record.ended) return unlock();
  const thread = { environmentId: record.environmentId, threadId: record.threadId };
  // An unwatched chat is dropped at once. Without its runs, a turn that is still going looks
  // gone and would be sent a second time.
  let unwatch: (() => void) | undefined = appAtomRegistry.mount(
    environmentThreadDetails.quietThreadAtom(thread),
  );
  const release = () => {
    unwatch?.();
    unwatch = undefined;
    unlock();
  };
  let held: HeldInstall = { record, release };
  const wanted = await stillWanted(record, thread);
  if (wanted === undefined) return release();
  if (!wanted) {
    forgetSavedInstall(id);
    return release();
  }
  const revision = await installRevision(record.appId, record.modId);
  // The chat and the desktop took a moment to answer. Only the Get as it is now may go on.
  const latest = readSavedInstall(id);
  if (!latest || latest.ended) return release();
  const ended = savedInstallEnd(latest, revision, Date.now());
  if (ended) {
    const installed = !record.modId && isAppInstalled(record.appId);
    return end(held, installed ? "installed" : ended);
  }
  held = { record: { ...latest, resumes: latest.resumes + 1 }, release };
  writeSavedInstall(held.record);
  const settle = () => {
    // An install that ran removed its own record. One that could not start still has to say so.
    const row = readSavedInstall(id);
    if (!isQuitting() && row && !row.ended) end(held, held.ended ?? "stopped");
    else release();
  };
  const begun = await start(held, launcher()).catch(() => undefined);
  if (begun) void begun.finished.catch(() => undefined).then(settle);
  else settle();
}

/** Continues the Gets a quit or crash cut short, each once, without asking again. */
export async function resumeInstalls(environmentId: EnvironmentId, launcher: () => Launcher) {
  pruneSavedInstalls(Date.now());
  const pending = savedInstalls().filter(
    (row) => !row.ended && row.environmentId === environmentId,
  );
  if (!pending.length) return;
  // Without an account each Get asks for one in its chat, so only wait until that is known.
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentServerConfigsAtom,
    predicate: (configs) => {
      const providers = configs.get(environmentId)?.providers;
      return (
        hasAppProvider() ||
        (!!providers?.length &&
          providers.every((provider) => getOnboardingProviderState(provider) !== "checking"))
      );
    },
    timeoutMs: 60_000,
  });
  if (!appAtomRegistry.get(environmentServerConfigsAtom).has(environmentId)) return;
  await Promise.all(
    [...new Set(pending.map((row) => row.appId))].map(async (appId) => {
      const rows = pending.filter((row) => row.appId === appId);
      // Two windows that start together must not split these, or each holds up the other's queue.
      const collected = await holdSavedInstall(JSON.stringify(["resume", environmentId, appId]));
      if (!collected) return;
      // The app before its mods, then the mods in click order. All are held first, so the first
      // one can take every turn of theirs out of the queue.
      const held = await Promise.all(
        [...rows.filter((entry) => !entry.modId), ...rows.filter((e) => e.modId)].map(
          async ({ id }) => ({ id, unlock: await holdSavedInstall(id) }),
        ),
      );
      collected();
      // Another window may still be installing one, or have picked it up first.
      for (const { id, unlock } of held) if (unlock) await resume(id, unlock, launcher);
    }),
  );
}
