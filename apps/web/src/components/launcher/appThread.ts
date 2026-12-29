import { shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { presentThreadShell, type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  appLaunchTab,
  readAppLaunch,
  rememberAppLaunch,
  rememberWorkspaceLaunch,
} from "~/appChatStore";
import { finalizePromotedDraftThreadByRef, useComposerDraftStore } from "~/composerDraftStore";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells, resolveAppChatThread, waitForThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { launcherThreadDefaults } from "./launcherThreadDefaults";

const fresh = new Set<string>();
const opening = new Map<string, Promise<ScopedThreadRef>>();

/** True once, right after this app open created its chat; an existing chat is never fresh. */
export function takeFreshAppThread(ref: ScopedThreadRef) {
  return fresh.delete(scopedThreadKey(ref));
}

export async function readBuildBeforeRemoval(ref: ScopedThreadRef) {
  const { orchestrationEnvironment } = await import("~/state/orchestration");
  const atom = orchestrationEnvironment.threadFamily({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId },
  });
  appAtomRegistry.refresh(atom);
  const family = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("5 seconds"),
    ),
  );
  const row = family.threads.find((thread) => thread.id === ref.threadId);
  return row && presentThreadShell(ref.environmentId, row);
}

export function launchTab(key: string): LauncherTabKey | undefined {
  const app = readAppLaunch(key);
  return app && appLaunchTab(app);
}

// A PhotoCraft copy keeps its chat under PhotoCraft, so a lookup must use the same id or it never
// finds that chat and every visit to Home starts another one.
const launchEditor = (id: string) => (id.startsWith("photo-copy-") ? "photocraft" : id);

// The guest is already open. A double click or another activation while the
// local server acknowledges creation must land on the same conversation.
export function appThread(
  project: EnvironmentProject,
  tab: LauncherTabKey,
  title: string,
  entry: ShellAppEntry | null,
  matchProjectId?: ProjectId,
  chat: LocalAppChat = {},
) {
  const key = JSON.stringify([project.environmentId, tab]);
  const existing = opening.get(key);
  if (existing) return existing;
  const pending = findOrCreate(project, tab, title, entry, matchProjectId, chat).finally(() =>
    opening.delete(key),
  );
  opening.set(key, pending);
  return pending;
}

type LocalAppChat = {
  installChat?: boolean | undefined;
  buildThread?: string | null | undefined;
  savedThread?: string | null | undefined;
};

async function findOrCreate(
  project: EnvironmentProject,
  tab: LauncherTabKey,
  title: string,
  entry: ShellAppEntry | null,
  matchProjectId: ProjectId | undefined,
  { buildThread, savedThread, installChat }: LocalAppChat,
) {
  const { environmentId } = project;
  const store = useComposerDraftStore.getState();
  const editor = launchEditor(tab.slice("editor:".length));
  const originApp = entry && shellAppKey(entry);
  let threads = readThreadShells();
  let lookupProjectId = matchProjectId;
  if (buildThread !== undefined && matchProjectId) {
    const ref = buildThread && parseScopedThreadKey(buildThread);
    // The Store creates its Install chat in scratch before the app workspace exists.
    // Only the exact conversation recorded at import can cross the project boundary.
    const installId =
      installChat && ref && ref.environmentId === environmentId ? ref.threadId : undefined;
    if (ref && ref.environmentId === environmentId) {
      const stored = await resolveAppChatThread(ref);
      if (stored === undefined) throw new Error("Could not load the app chat.");
      threads = stored ? [stored] : [];
      if (stored && stored.id === installId) lookupProjectId = stored.projectId;
    }
    if (
      !threads.some(
        (row) =>
          row.environmentId === environmentId &&
          row.projectId === lookupProjectId &&
          (buildThread || (row.latestRun && !row.lineage.parentThreadId)),
      )
    ) {
      const { orchestrationEnvironment } = await import("~/state/orchestration");
      const atom = orchestrationEnvironment.archivedShellSnapshot({ environmentId, input: {} });
      appAtomRegistry.refresh(atom);
      const snapshot = await Effect.runPromise(
        AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }),
      );
      if (installId) {
        lookupProjectId =
          snapshot.threads.find((row) => row.id === installId)?.projectId ?? matchProjectId;
      }
      threads = snapshot.threads
        .filter((row) => row.projectId === lookupProjectId)
        .map((row) => presentThreadShell(environmentId, row));
    }
  }
  const match = resolveAppShortcutThread({
    source: "launcher",
    environmentId,
    appKey: originApp ?? editor,
    ...(lookupProjectId !== undefined && { projectId: lookupProjectId }),
    editor: !entry,
    buildThread,
    savedThread,
    resumeWindow: { now: Date.now() },
    threads,
    drafts: store.draftThreadsByThreadKey,
    launcherThreads: useLauncherThreads.getState(),
    launchTab,
  });
  if (match?.target.kind === "server") {
    const ref = match.target.threadRef;
    if (buildThread !== undefined) {
      const row = threads.find(
        (item) => item.environmentId === environmentId && item.id === ref.threadId,
      );
      if (row?.archivedAt) {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.unarchive,
          { environmentId, input: { threadId: ref.threadId } },
          { reportFailure: false },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      }
      if (row?.settledOverride === "settled") {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.unsettle,
          { environmentId, input: { threadId: ref.threadId, reason: "user" } },
          { reportFailure: false },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      }
    }
    return ref;
  }
  const draft = match && store.getDraftSession(match.target.draftId);
  const ref = { environmentId, threadId: draft?.threadId ?? newThreadId() };
  const { modelSelection, runtimeMode } = launcherThreadDefaults(project);
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.create,
    {
      environmentId,
      input: {
        threadId: ref.threadId,
        projectId: draft?.projectId ?? project.id,
        title,
        originApp,
        modelSelection,
        runtimeMode: draft?.runtimeMode ?? runtimeMode,
        interactionMode: draft?.interactionMode ?? "default",
        branch: draft?.branch ?? null,
        worktreePath: draft?.worktreePath ?? null,
        createdAt: draft?.createdAt ?? new Date().toISOString(),
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  const key = scopedThreadKey(ref);
  if (entry) {
    rememberWorkspaceLaunch(key, entry);
  } else {
    rememberAppLaunch(key, { editor });
  }
  if (draft) finalizePromotedDraftThreadByRef(ref);
  fresh.add(key);
  // Acknowledgement can precede the shell stream. Keep concurrent opens joined until it catches up.
  await waitForThreadShell(ref);
  return ref;
}
