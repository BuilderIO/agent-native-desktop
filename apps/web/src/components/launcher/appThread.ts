import { shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_MODEL,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { readAppLaunch, readThreadApp, rememberAppLaunch } from "~/appChatStore";
import { finalizePromotedDraftThreadByRef, useComposerDraftStore } from "~/composerDraftStore";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells, waitForThreadShell } from "~/state/entities";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";

const opening = new Map<string, Promise<ScopedThreadRef>>();

export function launchTab(key: string): LauncherTabKey | undefined {
  const app = readAppLaunch(key);
  if (!app) return undefined;
  return "editor" in app ? `editor:${app.editor}` : `workspace:${shellAppKey(app.workspace)}`;
}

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
  const pending = findOrCreate(project, tab, title, entry).finally(() => opening.delete(key));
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
  const editor = tab.slice("editor:".length);
  const originApp = entry && shellAppKey(entry);
  const match = resolveAppShortcutThread({
    environmentId,
    appKey: originApp ?? editor,
    editor: !entry,
    threads: readThreadShells(),
    drafts: store.draftThreadsByThreadKey,
    launcherThreads: useLauncherThreads.getState(),
    launchTab,
    lastApp: readThreadApp,
  });
  if (match?.target.kind === "server") return match.target.threadRef;
  const draft = match && store.getDraftSession(match.target.draftId);
  const ref = { environmentId, threadId: draft?.threadId ?? newThreadId() };
  const settings = appAtomRegistry.get(primaryServerSettingsAtom);
  const defaults = resolveProjectSettings(settings, project.id, project).settings;
  // thread.create requires a selection even in Explore without AI. It allocates
  // only a shell. Provider setup and turn.start stay on the normal send path.
  const modelSelection = defaults.defaultModelSelection ??
    settings.defaultModelSelection ??
    resolveProjectDefaultProviderModelSelection(
      appAtomRegistry.get(primaryServerProvidersAtom),
      settings,
      project.id,
    ) ?? {
      instanceId: defaultInstanceIdForDriver(ProviderDriverKind.make("codex")),
      model: DEFAULT_MODEL,
    };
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
        runtimeMode: draft?.runtimeMode ?? defaults.defaultRuntimeMode,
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
    rememberAppLaunch(key, { editor: editor.startsWith("photo-copy-") ? "photocraft" : editor });
  }
  if (draft) finalizePromotedDraftThreadByRef(ref);
  // Acknowledgement can precede the shell stream. Keep concurrent opens joined until it catches up.
  await waitForThreadShell(ref);
  return ref;
}
