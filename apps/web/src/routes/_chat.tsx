import {
  WorkspaceAppHost,
  WorkspaceAppLayout,
  useWorkspaceApp,
  useWorkspaceAppCache,
  useInstalledWorkspaceAppEntries,
  hideWorkspaceApp,
  useWorkspaceAppMode,
  useWorkspaceAppError,
  applyWorkspaceAppMode,
  LABS_WORKSPACE_ID,
  openWorkspaceApp,
  openWorkspaceAppSettings,
  focusWorkspaceAppFromShortcut,
  reportWorkspaceAppError,
  registerWorkspaceAppAssistantMentions,
  revealWorkspaceAppChat,
  closeWorkspaceApp,
  cancelWorkspaceAppRouting,
  selectedWorkspaceAppKey,
  workspaceAppEntries,
  workspaceAppLinkEntries,
  workspaceRpcAppId,
  shellAppKey,
  effectiveWorkspaceAppMode,
  showWorkspaceAppBesideChat,
  type ShellAppEntry,
  type WorkspaceAppAssistantMention,
  type WorkspaceAppHeaderMenu,
} from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveWorkspaceAppPath } from "@t3tools/contracts/workspaceAppPath";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { Outlet, createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { useAtomValue } from "@effect/atom-react";
import { primaryServerProvidersAtom } from "~/state/server";
import {
  canvasRepliesEnabled,
  editorRecipients,
  selectNativeAssistantModel,
  selectExternalAssistantModel,
  supportsCanvas,
} from "@t3tools/shared/alwaysOnPolicy";
import { m } from "~/i18n/messages";
import { grantSelectedChartRead } from "~/components/launcher/editorBridge";
import { threadEnvironment } from "~/state/threads";
import { watchEditorAnswer } from "~/components/launcher/editorReply";
import { LauncherSurface } from "~/components/launcher/LauncherSurface";
import { AppPanePicker } from "~/components/launcher/AppPanePicker";
import { LauncherTabs } from "~/components/launcher/LauncherTabs";
import {
  isChatShown,
  setEditor,
  setPickerOpen,
  useLibrary,
  useReportInstalledApps,
} from "~/components/launcher/library";
import { showAppMention } from "~/components/launcher/modAppChat";
import { restoreThreadTab } from "~/components/launcher/ThreadTabs";
import {
  threadSelection,
  visitThreadTabs,
  showThreadTab,
  useLauncherThreads,
  type LauncherTabKey,
} from "~/launcherThreadTabs";
import { chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { handleAppShortcutOpen } from "~/lib/appShortcutOpen";
import { handleNativeOpenApp } from "~/lib/chatNativeOpenApp";

import {
  readThreadApp,
  readThreadLayout,
  rememberThreadLayout,
  rememberAppChatForRoute,
  rememberThreadApp,
  threadAppKeyForRoute,
} from "../appChatStore";
import { AlwaysOnAppReveal } from "../components/alwaysOn/AlwaysOnAppReveal";
import { AppPaneMoreMenu } from "../components/appPane/AppPaneMoreMenu";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import {
  WorkspaceAppLauncherProvider,
  type WorkspaceAppLauncher,
} from "../components/chat/workspaceAppLauncher";
import { useCustomWorkspaceApps } from "../components/customApps/useCustomWorkspaceApps";
import { activeStarterModsByApp } from "../components/mods/modState";
import { ASSISTANT_MENTIONS_MOD } from "../components/onboarding/starterCatalog";
import { addWorkspaceAppSurface } from "../components/preview/addWorkspaceAppSurface";
import { WorkspaceAppAutomation } from "../components/preview/WorkspaceAppAutomation";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { AppMenuBarToggle } from "../components/settings/native/AppMenuBarToggle";
import { ClipsNativeSettings } from "../components/settings/native/ClipsNativeSettings";
import { VoiceNativeSettings } from "../components/settings/native/VoiceNativeSettings";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { SidebarInset } from "../components/ui/sidebar";
import { useComposerDraftStore } from "../composerDraftStore";
import { PrimaryEnvironmentHttpClient } from "../environments/primary/httpClient";
import { isElectron } from "../env";
import { launchTab } from "~/components/launcher/appThread";
import { usePrimarySettings } from "../hooks/useSettings";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useStableCallback } from "../hooks/useStableCallback";
import { resolveOriginAppLabel, resolveThreadAppSelection } from "../lib/originAppLabel";
import { runPrimaryHttp } from "../lib/runtime";
import { activeLegacyWorkspaceAppSurface, useRightPanelStore } from "../rightPanelStore";
import { useAlwaysOnStateForEnvironment } from "../state/alwaysOn";
import { readThreadShell, readThreadShells, useVisibleThreadShells } from "../state/entities";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "../state/environments";
import { previewEnvironment } from "../state/preview";
import { useAtomCommand } from "../state/use-atom-command";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../threadRoutes";

function shortcutDestination(
  appKey: string,
  environmentId: EnvironmentId,
  threads = readThreadShells(),
) {
  return resolveAppShortcutThread({
    source: "shortcut",
    appKey,
    environmentId,
    resumeWindow: { now: Date.now() },
    threads,
    drafts: useComposerDraftStore.getState().draftThreadsByThreadKey,
    launcherThreads: useLauncherThreads.getState(),
    launchTab,
    lastApp: readThreadApp,
  });
}

// The main process toggles the window before sending an open request. Only
// advertise a visible app when this is the thread the shortcut would choose.
function ShortcutSelection({
  appKey,
  threadKey,
}: {
  appKey: string | null;
  threadKey: string | null;
}) {
  const threads = useVisibleThreadShells(!!appKey);
  const environmentId = readPrimaryEnvironmentId();
  const preferred =
    appKey && environmentId ? shortcutDestination(appKey, environmentId, threads) : null;
  const selection = preferred && preferred.key !== threadKey ? null : appKey;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirror the active shortcut destination to the native window controller.
  useEffect(() => {
    void window.desktopBridge?.appShortcuts.reportSelection({ appKey: selection }).catch(() => {});
  }, [selection]);
  return null;
}

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (!target) return null;
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : target.draftId;
}

const getWorkspaceAppConfig = (environmentId: EnvironmentId, profileId: string) => {
  const bridge = window.desktopBridge?.preview;
  if (!bridge) return Promise.reject(new Error("Desktop bridge unavailable"));
  return bridge.getPreviewConfig(environmentId, profileId);
};

function useAppAssistantMentions(environmentId: EnvironmentId | null, enabled: boolean) {
  const router = useRouter();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const configured = usePrimarySettings((settings) => settings.defaultModelSelection);
  const defaultEnabled = usePrimarySettings((settings) => settings.alwaysOnAgentEnabled);
  const activeEnvironmentId = isElectron ? environmentId : null;
  const { data: state } = useAlwaysOnStateForEnvironment(activeEnvironmentId);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const cancelQueued = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const deliver = useEffectEvent(
    async (
      appId: string,
      appKey: string,
      {
        handle,
        source,
        deliveryId,
        prompt,
        response,
        bindCanvas,
        editorProvider,
      }: WorkspaceAppAssistantMention,
    ) => {
      if (!activeEnvironmentId || readPrimaryEnvironmentId() !== activeEnvironmentId) return false;
      const { threadId } = await runPrimaryHttp(
        PrimaryEnvironmentHttpClient.pipe(
          Effect.flatMap((client) =>
            client.assistants.mention({
              headers: {},
              payload: {
                app: appId,
                handle,
                source,
                deliveryId,
                ...(editorProvider ? { editorProvider } : {}),
                sender: "Desktop",
                senderIsOwner: true,
                text: prompt.slice(0, 8_000),
              },
            }),
          ),
        ),
      );
      const ref = { environmentId: activeEnvironmentId, threadId };
      bindCanvas?.(threadId);
      // The prompt and its live answer belong in the visible chat beside the app.
      void showAppMention(router, appKey, ref);
      if (appKey.startsWith("editor:") && response) {
        grantSelectedChartRead(appKey, threadId, deliveryId);
        watchEditorAnswer(
          ref,
          deliveryId,
          response.signal,
          response.send,
          response.stopRequested
            ? {
                signal: response.stopRequested,
                interrupt: async (runId, queued) => {
                  const environmentId = activeEnvironmentId;
                  const result = queued
                    ? await cancelQueued({ environmentId, input: { threadId, runId } })
                    : await interrupt({
                        environmentId,
                        input: { threadId, runId, holdQueue: false },
                      });
                  return result._tag === "Success";
                },
              }
            : undefined,
        );
      }
      return true;
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the opted-in assistant roster to trusted app panes
  useEffect(() => {
    if (!activeEnvironmentId || !state) return;
    const assistants = state.bots.flatMap((bot) =>
      (!bot.isDefault || defaultEnabled) && bot.handle
        ? [{ handle: bot.handle, name: bot.name }]
        : [],
    );
    const addresses = editorRecipients(providers, state.bots);
    const capable = (id: string | undefined) =>
      supportsCanvas(providers.find((provider) => provider.instanceId === id));
    const canvasHandles = new Set(
      addresses.filter((a) => capable(a.editorProvider)).map((a) => a.handle),
    );
    for (const bot of state.bots) {
      const model =
        bot.modelSelection && bot.modelSelection.instanceId !== "hermes"
          ? bot.modelSelection
          : (selectExternalAssistantModel(bot.externalProvider, providers) ??
            selectNativeAssistantModel(configured, providers));
      if (bot.handle && capable(model?.instanceId)) canvasHandles.add(bot.handle);
    }
    return registerWorkspaceAppAssistantMentions({
      environmentId: activeEnvironmentId,
      assistants,
      editorRecipients: addresses,
      ...(canvasRepliesEnabled() && { canvasHandles }),
      editorsOnly: !enabled,
      deliver: (appId, appKey, mention) => deliver(appId, appKey, mention),
    });
  }, [activeEnvironmentId, state, enabled, defaultEnabled, providers, configured]);
}

function ChatRouteLayout() {
  useReportInstalledApps();
  const enabledStarterMods = usePrimarySettings((settings) => settings.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((settings) => settings.pausedStarterMods);
  const starterMods = activeStarterModsByApp({
    enabledStarterMods,
    pausedStarterMods,
  });
  const navigate = useNavigate();
  const workspaceApp = useWorkspaceApp();
  // An editor's side chat is only a chat: never the launcher, My Apps or a nested app.
  const {
    sideChat,
    pickerOpen,
    active,
    tabs,
    panel,
    modsBesideChat,
    styleWorkspace,
    appPaneHidden,
  } = useLibrary();
  const editorChatOpen = sideChat;
  const workspaceAppCache = useWorkspaceAppCache();
  const appMode = useWorkspaceAppMode();
  const router = useRouter();
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const workspaceAppError = useWorkspaceAppError();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  useCustomWorkspaceApps(primaryEnvironmentId);
  useAppAssistantMentions(
    primaryEnvironmentId,
    enabledStarterMods.includes(ASSISTANT_MENTIONS_MOD) &&
      !pausedStarterMods.includes(ASSISTANT_MENTIONS_MOD),
  );

  const visibleWorkspaceApp =
    workspaceApp &&
    !editorChatOpen &&
    (!workspaceAppCache.length ||
      workspaceAppCache.some(
        (app) =>
          shellAppKey(app.entry) === shellAppKey(workspaceApp) &&
          (app.environmentId === undefined || app.environmentId === primaryEnvironmentId),
      ))
      ? workspaceApp
      : null;
  const showWorkspacePicker =
    pickerOpen && !modalOpen && (!!visibleWorkspaceApp || (!!shownTarget && !active));
  const paneVisible = (!!visibleWorkspaceApp && !modalOpen) || showWorkspacePicker;
  const besideChat = paneVisible && (!visibleWorkspaceApp || appMode === "panel");
  // Per-app chats: a draft carries its app until it becomes a thread; a thread carries it for good.
  const chatOriginApp =
    useComposerDraftStore((store) =>
      shownTarget?.kind === "draft"
        ? (store.getDraftSession(shownTarget.draftId)?.originApp ?? null)
        : null,
    ) ??
    (shownTarget?.kind === "server"
      ? (readThreadShell(shownTarget.threadRef)?.originApp ?? null)
      : null);
  // A failed first send can replace the draft's thread without changing its URL.
  // Keep visible-app requests scoped to the replacement as soon as it exists.
  const shownThreadAppKey = useComposerDraftStore((store) =>
    shownTarget ? threadAppKeyForRoute(shownTarget, store) : null,
  );
  const installedApps = useInstalledWorkspaceAppEntries();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finish a cold restore when the local catalog arrives after the route
  useEffect(() => {
    if (
      modalOpen ||
      !shownThreadAppKey ||
      threadSelection.restore !== shownThreadAppKey ||
      threadSelection.shortcut ||
      shownTarget?.kind !== "server" ||
      shownTarget.threadRef.environmentId !== primaryEnvironmentId ||
      selectedWorkspaceAppKey() ||
      active
    )
      return;
    const layout =
      useLauncherThreads.getState().get(shownThreadAppKey) ?? readThreadLayout(shownThreadAppKey);
    const tab = layout ? layout.active : launchTab(shownThreadAppKey);
    if (
      (!tab && !layout) ||
      (tab?.startsWith("workspace:") &&
        !installedApps.some((app) => "workspace:" + shellAppKey(app) === tab))
    )
      return;
    threadSelection.restore = null;
    if (layout) visitThreadTabs(shownThreadAppKey, layout);
    else if (tab) showThreadTab(shownThreadAppKey, tab, true);
    restoreThreadTab(shownThreadAppKey, tab ?? null, layout?.chat ?? true, layout?.hiddenTab);
  }, [modalOpen, shownThreadAppKey, shownTarget, primaryEnvironmentId, installedApps, active]);
  const visiblePaneThread =
    !modalOpen && shownThreadAppKey ? parseScopedThreadKey(shownThreadAppKey) : null;
  const legacyAppSurface = useRightPanelStore((state) =>
    activeLegacyWorkspaceAppSurface(
      shownTarget?.kind === "server"
        ? state.byThreadKey[scopedThreadKey(shownTarget.threadRef)]
        : undefined,
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a selected legacy preview tab to the desktop shell
  useEffect(() => {
    if (!window.desktopBridge || modalOpen || !legacyAppSurface || !shownThreadAppKey) return;
    const ref = parseScopedThreadKey(shownThreadAppKey);
    if (!ref || ref.environmentId !== primaryEnvironmentId) return;
    const entry = workspaceAppLinkEntries().find((candidate) => {
      if (
        workspaceRpcAppId(candidate) !== legacyAppSurface.appId &&
        candidate.appId !== legacyAppSurface.appId
      )
        return false;
      try {
        resolveWorkspaceAppPath(candidate.url, legacyAppSurface.url);
        return true;
      } catch {
        return false;
      }
    });
    if (!entry) return;
    void showWorkspaceAppBesideChat(entry, legacyAppSurface.url).then(
      (shown) => {
        if (shown) useRightPanelStore.getState().closeSurface(ref, legacyAppSurface.id);
      },
      (error: unknown) => {
        reportWorkspaceAppError(
          error instanceof Error ? error.message : m(msg("Could not open the workspace app.")),
        );
      },
    );
  }, [legacyAppSurface, modalOpen, primaryEnvironmentId, shownThreadAppKey]);
  const selectedAppKey = workspaceApp ? shellAppKey(workspaceApp) : null;
  const selectedTab: LauncherTabKey | null = selectedAppKey
    ? `workspace:${selectedAppKey}`
    : active && !appPaneHidden
      ? `editor:${active}`
      : null;
  const selectedName =
    workspaceApp?.displayName ?? tabs.find((tab) => tab.app.id === active)?.app.name;
  const chatVisible = workspaceApp ? appMode === "panel" : isChatShown({ panel, modsBesideChat });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record the committed guest only for its current route, including picker and keyboard opens
  useLayoutEffect(() => {
    if (
      modalOpen ||
      !shownThreadAppKey ||
      threadSelection.current !== shownThreadAppKey ||
      selectedWorkspaceAppKey() !== selectedAppKey ||
      styleWorkspace
    )
      return;
    // A copy belongs to its PhotoCraft chat. Edit copy opens it while another app's chat is still
    // routed, and recording it there would make that chat show the copy instead of its own app.
    const strayCopy =
      selectedTab?.startsWith("editor:photo-copy-") &&
      launchTab(shownThreadAppKey) !== "editor:photocraft";
    if (selectedTab && !strayCopy) {
      threadSelection.restore = null;
      showThreadTab(shownThreadAppKey, selectedTab, chatVisible, selectedName);
    }
  }, [
    modalOpen,
    shownThreadAppKey,
    selectedAppKey,
    selectedTab,
    selectedName,
    chatVisible,
    styleWorkspace,
  ]);
  const layout = useLauncherThreads((threads) =>
    shownThreadAppKey ? threads.get(shownThreadAppKey) : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist the route's own strip, including an explicitly closed pane
  useLayoutEffect(() => {
    if (shownThreadAppKey && layout && threadSelection.current === shownThreadAppKey)
      rememberThreadLayout(shownThreadAppKey, layout);
  }, [shownThreadAppKey, layout]);

  const recordedAppKey = useRef(selectedAppKey);
  // Only an app change is recorded: right after a thread switch the previous thread's app is still shown.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the shell's app selection, an external store, against the shown thread
  useEffect(() => {
    if (recordedAppKey.current === selectedAppKey) return;
    recordedAppKey.current = selectedAppKey;
    if (shownThreadAppKey) rememberThreadApp(shownThreadAppKey, selectedAppKey);
  }, [selectedAppKey, shownThreadAppKey]);
  async function openShortcutThread(entry: ShellAppEntry) {
    const environmentId = readPrimaryEnvironmentId();
    if (!environmentId) return false;
    const appKey = shellAppKey(entry);
    const match = shortcutDestination(appKey, environmentId);
    if (!match || match.target.kind === "draft") {
      // Let the same index route as a Store launch create a thread only after
      // the guest opens. It also retains the composer of a legacy app draft.
      setEditor(null);
      hideWorkspaceApp();
      await navigate({ to: "/", search: {} });
      if (readPrimaryEnvironmentId() !== environmentId || router.state.location.pathname !== "/")
        return false;
      return !!(await openWorkspaceApp(entry, "fullPage", {
        persist: false,
        canCommit: () =>
          router.state.location.pathname === "/" && readPrimaryEnvironmentId() === environmentId,
      }));
    }
    const { key } = match;
    const chat = (useLauncherThreads.getState().get(key) ?? readThreadLayout(key))?.chat ?? true;
    threadSelection.shortcut = key;
    try {
      await navigate({ to: "/$environmentId/$threadId", params: match.target.threadRef });
    } catch {
      threadSelection.shortcut = null;
      return false;
    }
    threadSelection.shortcut = null;
    const current = () =>
      threadSelection.current === key &&
      readPrimaryEnvironmentId() === environmentId &&
      !isAppModalPage(router.state.location.pathname);
    if (!key || !current()) return false;
    setEditor(null);
    const opened = await openWorkspaceApp(entry, chat ? "panel" : "fullPage", {
      persist: false,
      canCommit: current,
    });
    if (!opened || !current()) return false;
    showThreadTab(key, `workspace:${appKey}`, chat, entry.displayName);
    return true;
  }
  const handleShortcutOpen = useEffectEvent(
    async (request: { requestId: string; appKey: string | null }) => {
      const bridge = window.desktopBridge?.appShortcuts;
      if (!bridge) return;
      await handleAppShortcutOpen(request, {
        entries: workspaceAppLinkEntries(),
        appKeyOf: shellAppKey,
        releaseEditor: () => setEditor(null),
        openThread: openShortcutThread,
        openApp: openWorkspaceApp,
        focusApp: focusWorkspaceAppFromShortcut,
        closeApp: closeWorkspaceApp,
        selectedAppKey: selectedWorkspaceAppKey,
        modalOpen,
        leaveModal: () => {
          if (shownTarget?.kind === "server")
            return navigate({
              to: "/$environmentId/$threadId",
              params: {
                environmentId: shownTarget.threadRef.environmentId,
                threadId: shownTarget.threadRef.threadId,
              },
            });
          if (shownTarget?.kind === "draft")
            return navigate({
              to: "/draft/$draftId",
              params: { draftId: shownTarget.draftId },
            });
          return navigate({ to: "/" });
        },
        acknowledge: (ack) => bridge.acknowledgeOpen(ack),
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the main-owned shortcut request subscription until route unmount.
  useEffect(
    () =>
      window.desktopBridge?.appShortcuts.onOpen((request) => {
        void handleShortcutOpen(request);
      }),
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Host navigation events require a route-lifetime subscription.
  useEffect(
    () =>
      window.desktopBridge?.native.onOpenApp((appId) => {
        handleNativeOpenApp(appId, {
          entries: workspaceAppLinkEntries().filter(
            (entry) => entry.workspaceId === LABS_WORKSPACE_ID,
          ),
          modalOpen,
          releaseEditor: () => setEditor(null),
          // The app host is hidden behind a modal route, so showing an app means leaving it.
          dismissModal: () => {
            if (shownTarget?.kind === "server")
              void navigate({
                to: "/$environmentId/$threadId",
                params: {
                  environmentId: shownTarget.threadRef.environmentId,
                  threadId: shownTarget.threadRef.threadId,
                },
              });
            else if (shownTarget?.kind === "draft")
              void navigate({
                to: "/draft/$draftId",
                params: { draftId: shownTarget.draftId },
              });
            else void navigate({ to: "/" });
          },
          openApp: (entry) => void openWorkspaceApp(entry),
          openAppSettings: (entry) => void openWorkspaceAppSettings(entry),
          closeApp: () => void closeWorkspaceApp(),
          openNativeSettings: () => void navigate({ to: "/settings/native" }),
        });
      }),
    [modalOpen, navigate, shownTarget],
  );
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const openWorkspaceAppFromLauncher = useStableCallback(
    (entry: ShellAppEntry, path?: string, requestedThread?: ScopedThreadRef) => {
      const threadRef =
        requestedThread ?? (shownTarget?.kind === "server" ? shownTarget.threadRef : null);
      if (
        threadRef !== null &&
        (!window.desktopBridge || threadRef.environmentId !== primaryEnvironmentId)
      ) {
        void addWorkspaceAppSurface({
          threadRef,
          app: entry,
          path,
          openPreview,
        }).catch((error: unknown) =>
          reportWorkspaceAppError(
            error instanceof Error ? error.message : m(msg("Could not open the workspace app.")),
          ),
        );
        return;
      }
      if (path !== undefined && threadRef !== null) revealWorkspaceAppChat();
      const beside =
        (shownTarget || threadRef !== null) &&
        (path !== undefined || effectiveWorkspaceAppMode() !== "fullPage");
      const open = (async () => {
        if (!beside) return openWorkspaceApp(entry);
        return showWorkspaceAppBesideChat(
          entry,
          path === undefined ? undefined : resolveWorkspaceAppPath(entry.url, path),
        );
      })();
      void open.catch((cause: unknown) => {
        reportWorkspaceAppError(
          cause instanceof Error && cause.message.length > 0
            ? cause.message
            : m(msg`Could not open ${{ name: entry.displayName }}.`),
        );
      });
    },
  );
  const workspaceAppLauncher: WorkspaceAppLauncher = {
    openApp: openWorkspaceAppFromLauncher,
  };

  return (
    <WorkspaceAppLauncherProvider value={workspaceAppLauncher}>
      <>
        <ShortcutSelection
          appKey={modalOpen ? null : selectedAppKey}
          threadKey={shownThreadAppKey}
        />
        <AlwaysOnAppReveal
          visibleThread={
            !modalOpen &&
            (selectedAppKey === null || appMode === "panel") &&
            shownTarget?.kind === "server"
              ? shownTarget.threadRef
              : null
          }
          selectedAppKey={selectedAppKey}
        />
        <WorkspaceAppAutomation
          environmentId={primaryEnvironmentId}
          visibleThreadId={
            visiblePaneThread && visiblePaneThread.environmentId === primaryEnvironmentId
              ? visiblePaneThread.threadId
              : null
          }
        />
        {shownTarget?.kind === "server" && !modalOpen ? (
          <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
        ) : null}
        {/* One host keeps every opened guest mounted; only visibility toggles. */}
        <LauncherSurface
          thread={
            visiblePaneThread?.environmentId === primaryEnvironmentId ? visiblePaneThread : null
          }
        >
          <WorkspaceAppLayout compactChat>
            <div
              // The chat pane beside an app keys its composer gaps to its own width (index.css), so
              // a narrow side pane never inherits the wide-window padding.
              data-app-split-chat={besideChat ? "true" : undefined}
              // The app this draft/thread belongs to, so the layout and QA can see it without guessing.
              data-chat-origin-app={chatOriginApp ?? undefined}
              className={
                paneVisible ? (besideChat ? "w-[31%] min-w-0 shrink" : "hidden") : "w-full min-w-0"
              }
            >
              {shownTarget ? (
                <ThreadRouteView
                  target={shownTarget}
                  background={modalOpen || (!!visibleWorkspaceApp && appMode === "fullPage")}
                  compactComposer={besideChat}
                />
              ) : modalOpen ? (
                <SidebarInset className="h-dvh" />
              ) : (
                <Outlet />
              )}
            </div>
            <div
              className={
                paneVisible
                  ? besideChat
                    ? "relative flex h-full min-w-0 flex-1 flex-col border-l border-border"
                    : "relative flex h-full min-w-0 flex-1 flex-col"
                  : "pointer-events-none absolute inset-0 flex flex-col overflow-hidden opacity-0"
              }
              inert={!paneVisible}
            >
              {/* The right-pane header: app tabs, "+", Mods and the pane close. Library editors mount their own in LauncherSurface, never both. */}
              {paneVisible ? <LauncherTabs /> : null}
              <div className="relative min-h-0 flex-1">
                {showWorkspacePicker ? (
                  <div className="absolute inset-0 z-10 bg-background">
                    <AppPanePicker
                      appsOnly={!visibleWorkspaceApp}
                      onDismiss={() => setPickerOpen(false)}
                    />
                  </div>
                ) : null}
                <WorkspaceAppHost
                  showHeader={false}
                  environmentId={primaryEnvironmentId}
                  getConfig={getWorkspaceAppConfig}
                  mode={appMode}
                  visible={!!visibleWorkspaceApp && !modalOpen && !showWorkspacePicker}
                  appSettings={renderWorkspaceAppSettings}
                  starterMods={starterMods}
                  appHeaderMenu={renderAppPaneMenu}
                />
              </div>
            </div>
          </WorkspaceAppLayout>
        </LauncherSurface>
        {!workspaceApp && workspaceAppError ? (
          <div
            role="alert"
            className="fixed inset-x-4 bottom-4 z-50 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
          >
            {workspaceAppError}
          </div>
        ) : null}
        {modalOpen ? <Outlet /> : null}
        <GlobalVoiceInputIndicator hidden={modalOpen} />
      </>
    </WorkspaceAppLauncherProvider>
  );
}

const renderAppPaneMenu: WorkspaceAppHeaderMenu = (entry, pane) => (
  <AppPaneMoreMenu entry={entry} mode={pane.mode} />
);

// Per-app native settings render inside the app's own pane (per-app settings placement decision).
const renderWorkspaceAppSettings = (entry: ShellAppEntry) => {
  if (entry.appId === "voice") return <VoiceNativeSettings />;
  if (entry.appId === "clips") {
    return (
      <>
        <ClipsNativeSettings />
        <AppMenuBarToggle appKey="clips" />
      </>
    );
  }
  if (entry.appId === "meeting-notes") return <AppMenuBarToggle appKey="meetings" />;
  if (entry.appId === "calendar") return <AppMenuBarToggle appKey="calendar" />;
  return null;
};

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => handleThreadRouteSelection(context.appModalPage, params),
  onStay: ({ context, params }) => handleThreadRouteSelection(context.appModalPage, params),
  onLeave: () => {
    threadSelection.current = null;
    threadSelection.fromHome = null;
    retainThreadFindForRoute({ modalPage: false, threadRef: null });
  },
});

function handleThreadRouteSelection(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId" | "draftId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
  if (modalPage) {
    cancelWorkspaceAppRouting();
    return;
  }
  const key = target ? (threadAppKeyForRoute(target) ?? threadRouteTargetKey(target)) : null;
  const previous = threadSelection.current;
  if (previous === key) return;
  if (key) threadSelection.fromHome = null;
  threadSelection.current = key;
  threadSelection.restore = null;
  cancelWorkspaceAppRouting();
  const thread =
    target?.kind === "server"
      ? readThreadShell(target.threadRef)
      : target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
  // A thread being promoted from its draft can show before its shell arrives; the draft still knows its app.
  const originApp =
    thread?.originApp ??
    (target?.kind === "server"
      ? useComposerDraftStore.getState().getDraftThreadByRef(target.threadRef)?.originApp
      : null);
  if (target) rememberAppChatForRoute(originApp, target);
  if (target && key) {
    const saved = useLauncherThreads.getState().get(key) ?? readThreadLayout(key);
    const local =
      (target.kind === "server" ? target.threadRef.environmentId : thread?.environmentId) ===
      readPrimaryEnvironmentId();
    // Native shortcut activations are serialized. The caller selects the requested
    // tab after navigation, so don't race it with the previously active tab.
    if (key === threadSelection.shortcut) {
      if (saved && local) visitThreadTabs(key, saved);
      restoreThreadTab(key, null, true);
      return;
    }
    if (!local) {
      if (saved || launchTab(key)) threadSelection.restore = key;
      restoreThreadTab(key, null, true);
      return;
    }
    // Siblings share a live guest until one chat switches apps. Its selection
    // must not overwrite the other chat's saved app on the way back.
    if (previous && chatTabsFor(useChatSidebarTabs.getState().groups, previous).includes(key)) {
      const pane = useLauncherThreads.getState().get(previous);
      if (
        pane &&
        (!saved || (saved.active ?? saved.hiddenTab) === (pane.active ?? pane.hiddenTab))
      ) {
        visitThreadTabs(key, { ...pane, chat: true });
        return;
      }
    }
    const tab = saved ? saved.active : launchTab(key);
    if (
      tab &&
      (!saved ||
        (tab.startsWith("workspace:") &&
          !workspaceAppEntries().some((entry) => "workspace:" + shellAppKey(entry) === tab)))
    ) {
      threadSelection.restore = key;
      // A late catalog may finish this selection only while the same route is current.
      restoreThreadTab(key, null, true);
      return;
    }
    if (saved) {
      visitThreadTabs(key, saved);
      restoreThreadTab(key, saved.active, saved.chat, saved.hiddenTab);
      return;
    }
    // Legacy chats have no strip. Never fall back to the outgoing full-page guest.
    const last = readThreadApp(key);
    const entry =
      last === null ? null : resolveOriginAppLabel(workspaceAppEntries(), last ?? originApp);
    if (entry) {
      const legacyTab: LauncherTabKey = `workspace:${shellAppKey(entry)}`;
      showThreadTab(key, legacyTab, true);
      restoreThreadTab(key, legacyTab, true);
    } else restoreThreadTab(key, null, true);
    return;
  }
  if (!thread) return;
  const entries = workspaceAppEntries();
  const currentApp =
    entries.find((entry) => shellAppKey(entry) === selectedWorkspaceAppKey()) ?? null;
  const lastApp = readThreadApp(target ? threadAppKeyForRoute(target) : null);
  const nextApp = resolveThreadAppSelection({
    currentApp,
    panelOpen: effectiveWorkspaceAppMode() === "panel",
    entries,
    originApp: thread.originApp,
    lastApp,
    threadEnvironmentId: thread.environmentId,
    paneEnvironmentId: readPrimaryEnvironmentId(),
  });
  if (nextApp === null && lastApp === null) {
    if (currentApp) void closeWorkspaceApp();
    return;
  }
  if (nextApp && nextApp !== currentApp) {
    applyWorkspaceAppMode("panel");
    void showWorkspaceAppBesideChat(nextApp).catch((cause: unknown) => {
      reportWorkspaceAppError(
        cause instanceof Error
          ? cause.message
          : m(msg`Could not open ${{ name: nextApp.displayName }}.`),
      );
    });
  }
}
