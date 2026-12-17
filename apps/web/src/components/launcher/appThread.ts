import { currentWorkspaceAppMode, shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { readAppLaunch, readThreadLayout, rememberAppLaunch } from "~/appChatStore";
import { finalizePromotedDraftThreadByRef, useComposerDraftStore } from "~/composerDraftStore";
import {
  threadSelection,
  useLauncherThreads,
  visitThreadTabs,
  type LauncherTabKey,
} from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells, waitForThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { launcherThreadDefaults } from "./launcherThreadDefaults";

const fresh = new Set<string>();
const opening = new Map<string, Promise<ScopedThreadRef>>();

/** True once, right after this app open created its chat; an existing chat is never fresh. */
export function takeFreshAppThread(ref: ScopedThreadRef) {
  return fresh.delete(scopedThreadKey(ref));
}

export function launchTab(key: string): LauncherTabKey | undefined {
  const app = readAppLaunch(key);
  if (!app) return undefined;
  return "editor" in app ? `editor:${app.editor}` : `workspace:${shellAppKey(app.workspace)}`;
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
) {
  const key = JSON.stringify([project.environmentId, tab]);
  const existing = opening.get(key);
  if (existing) return existing;
  const from = threadSelection.fromHome;
  const pending = findOrCreate(project, tab, title, entry)
    .then((ref) => {
      const destination = scopedThreadKey(ref);
      if (
        from &&
        from !== destination &&
        from === threadSelection.fromHome &&
        parseScopedThreadKey(from)?.environmentId === ref.environmentId
      ) {
        const threads = useLauncherThreads.getState();
        const previous = threads.get(from);
        const existing = threads.get(destination) ?? readThreadLayout(destination);
        // Carry only the tab keys. Each app keeps its own chat and composer draft.
        if (previous?.active) {
          const carry = previous.tabs.filter((key) => !key.startsWith("editor:photo-copy-"));
          visitThreadTabs(destination, {
            ...existing,
            tabs: [...new Set([...carry, ...(existing?.tabs ?? []), tab])],
            active: tab,
            chat: existing?.chat ?? (!!entry && currentWorkspaceAppMode() === "panel"),
            hiddenTab: undefined,
          });
        }
      }
      return ref;
    })
    .finally(() => opening.delete(key));
  opening.set(key, pending);
  return pending;
}

async function findOrCreate(
  project: EnvironmentProject,
  tab: LauncherTabKey,
  title: string,
  entry: ShellAppEntry | null,
) {
  const { environmentId } = project;
  const store = useComposerDraftStore.getState();
  const editor = launchEditor(tab.slice("editor:".length));
  const originApp = entry && shellAppKey(entry);
  const match = resolveAppShortcutThread({
    source: "launcher",
    environmentId,
    appKey: originApp ?? editor,
    editor: !entry,
    threads: readThreadShells(),
    drafts: store.draftThreadsByThreadKey,
    launcherThreads: useLauncherThreads.getState(),
    launchTab,
  });
  if (match?.target.kind === "server") return match.target.threadRef;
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
    const { workspaceId, appId, displayName, icon, catalogId } = entry;
    rememberAppLaunch(key, {
      workspace: {
        workspaceId,
        appId,
        displayName,
        ...(icon && { icon }),
        ...(catalogId && { catalogId }),
      },
    });
  } else {
    rememberAppLaunch(key, { editor });
  }
  if (draft) finalizePromotedDraftThreadByRef(ref);
  fresh.add(key);
  // Acknowledgement can precede the shell stream. Keep concurrent opens joined until it catches up.
  await waitForThreadShell(ref);
  return ref;
}
