import {
  currentWorkspaceAppMode,
  shellAppKey,
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceApp,
  useWorkspaceAppEntries,
  useWorkspaceAppMode,
  type ShellAppEntry,
} from "@agent-native/shell";

import { useLocation, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { ensureLocalApi } from "~/localApi";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect, useEffectEvent, useState } from "react";
import { useAllEnvironmentShellsBootstrapped } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { appThread, takeFreshAppThread } from "./appThread";
import { bindOpeningModJobs } from "./modJobChat";
import { modJobStore } from "./modJobs";
import { useScratchProject } from "~/hooks/useScratchProject";
import { readThreadLayout } from "~/appChatStore";
import {
  showThreadTab,
  threadSelection,
  useLauncherThreads,
  visitThreadTabs,
  type LauncherTabKey,
} from "~/launcherThreadTabs";
import { isLauncherIndex } from "~/lib/appLauncher";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { attachBuildThread, isLocalApp, setEditor, useLibrary, type LocalApp } from "./library";
import { editableAppProject } from "~/lib/editableAppProject";
import { resolveAppInstallThread } from "./installSession";
import { isExternalNativeApp } from "./nativeExternalClient";
import { LauncherHome } from "./LauncherHome";

export function LauncherLanding() {
  const entries = useWorkspaceAppEntries();
  const activeApp = useWorkspaceApp();
  const { active, tabs, appPaneHidden, sideChat, composeMod } = useLibrary();
  const router = useRouter();
  const hash = useLocation({ select: (location) => location.hash });
  const gt = useGT();

  // The mod composer opens its own project. A scratch Recent would race that navigation.
  if (composeMod) return null;
  if (activeApp) {
    const key = shellAppKey(activeApp);
    // Keep the saved launch name in sync with the initial title used by the first prompt.
    const name = workspaceAppName(activeApp);
    return (
      <AppRecent
        key={key}
        tab={`workspace:${key}`}
        name={name}
        entry={{ ...activeApp, displayName: name }}
      />
    );
  }
  const editor = !appPaneHidden && !sideChat && tabs.find((tab) => tab.app.id === active);
  if (editor) {
    if (isLocalApp(editor.app) && editor.app.blocked && !editor.app.saved) return null;
    return (
      <AppRecent
        key={editor.app.id}
        tab={`editor:${editor.app.id}`}
        name={editor.app.name}
        buildThread={editor.buildThread}
        savedThread={
          isLocalApp(editor.app) && (editor.app.saved || editor.app.hasPreview)
            ? (editor.app.buildThread ?? null)
            : undefined
        }
        unfinished={
          isLocalApp(editor.app) && !editor.app.saved && !editor.app.hasPreview && !editor.url
            ? editor.app
            : undefined
        }
        openingJobs={editor.openingJobs}
        entry={null}
      />
    );
  }

  const open = async (entry: ShellAppEntry) => {
    try {
      if (isElectron) return !!(await openWorkspaceApp(entry, "fullPage", { persist: false }));
      await ensureLocalApi().shell.openExternal(entry.url);
      return true;
    } catch {
      reportWorkspaceAppError(gt`Could not open ${{ name: workspaceAppName(entry) }}.`);
      return false;
    }
  };

  return (
    <div
      {...workspaceAreaProps("home", 1, gt`Apps`)}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
    >
      <div className="min-h-0 min-w-0 flex-1">
        <LauncherHome
          key={hash}
          {...(hash === "store" || hash === "mods" ? { initialPage: hash } : {})}
          entries={entries}
          onOpenApp={open}
          onOpenMods={() => void router.navigate({ to: "/mods" })}
        />
      </div>
    </div>
  );
}

/** The index owns the app launch only until navigation commits. Opening or hiding chat
 * while scratch is starting changes the layout, never the identity of this Recent. */
function AppRecent({
  tab,
  name,
  entry,
  openingJobs,
  buildThread,
  savedThread,
  unfinished,
}: {
  unfinished?: LocalApp | undefined;
  buildThread?: string | undefined;
  savedThread?: string | null | undefined;
  tab: LauncherTabKey;
  name: string;
  entry: ShellAppEntry | null;
  openingJobs?: ReadonlySet<string> | undefined;
}) {
  const router = useRouter();
  const gt = useGT();
  const mode = useWorkspaceAppMode();
  const { page } = useLibrary();
  const scratch = useScratchProject();
  const environment = usePrimaryEnvironmentId();
  const ready = useAllEnvironmentShellsBootstrapped();
  const [failed, setFailed] = useState(false);
  const start = useEffectEvent(async (signal: AbortSignal) => {
    if (!environment) return;
    const origin = router.state.location.href;
    const current = () =>
      !signal.aborted &&
      isLauncherIndex(router.state.location) &&
      router.state.location.href === origin;
    const id = tab.startsWith("editor:") ? tab.slice("editor:".length) : "";
    const native = isExternalNativeApp({ id });
    let ref = native ? await resolveAppInstallThread(id) : null;
    if (!current() || (ref && ref.environmentId !== environment)) return;
    if (!ref) {
      const bound = await editableAppProject(environment, tab);
      const project = bound?.project ?? (await scratch.openScratchProject(environment));
      if (!current()) return;
      if (!project) return null;
      const recover = unfinished && bound ? (buildThread ?? null) : undefined;
      ref = await appThread(project, tab, name, entry, bound?.project.id, {
        buildThread: recover,
        installChat: unfinished?.installChat,
        savedThread,
      });
      if (!current()) return;
      if (unfinished && bound && scopedThreadKey(ref) !== buildThread)
        await attachBuildThread(unfinished, scopedThreadKey(ref));
      if (!current()) return;
      if (bound?.workspace && id && takeFreshAppThread(ref)) {
        setEditor(id, true, { source: bound.workspace });
      }
    }
    const key = scopedThreadKey(ref);
    const saved = readThreadLayout(key);
    if (saved && !useLauncherThreads.getState().has(key)) visitThreadTabs(key, saved);
    const chat =
      !!unfinished ||
      key === buildThread ||
      (openingJobs && bindOpeningModJobs(modJobStore, openingJobs, ref)) ||
      (useLauncherThreads.getState().get(key)?.chat ??
        (!!entry && currentWorkspaceAppMode() === "panel"));
    // Only a new app opened via My Apps inherits the live strip. Reopening a
    // tab from another conversation must restore that app's independent layout.
    const from = threadSelection.fromHome;
    const previous =
      from &&
      page === "home" &&
      !router.state.location.hash &&
      parseScopedThreadKey(from)?.environmentId === ref.environmentId
        ? useLauncherThreads.getState().get(from)
        : undefined;
    const initialTabs =
      previous?.active && !previous.tabs.includes(tab) && !tab.startsWith("editor:photo-copy-")
        ? previous.tabs.filter((item) => !item.startsWith("editor:photo-copy-"))
        : undefined;
    showThreadTab(key, tab, chat, name, initialTabs);
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel navigation when the user leaves this app or selects a conversation
  useEffect(() => {
    if (!ready || !environment || failed) return;
    const cancel = new AbortController();
    void start(cancel.signal)
      .catch(() => null)
      .then((opened) => {
        if (!cancel.signal.aborted && opened === null) setFailed(true);
      });
    return () => cancel.abort();
  }, [environment, failed, ready]);

  if (!failed && (!entry || mode !== "panel")) return null;
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3">
      {failed ? (
        <>
          <span role="alert">
            <T>Couldn’t start a new thread</T>
          </span>
          <Button size="sm" onClick={() => setFailed(false)}>
            {gt`Try again`}
          </Button>
        </>
      ) : (
        <Spinner size="md" tone="muted" />
      )}
    </div>
  );
}
