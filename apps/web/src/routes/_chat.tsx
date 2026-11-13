import { WorkspaceAppAutomation } from "../components/preview/WorkspaceAppAutomation";
import {
  WorkspaceAppHost,
  WorkspaceAppLayout,
  useWorkspaceApp,
  useWorkspaceAppCache,
  useWorkspaceAppMode,
  useWorkspaceAppError,
  resolveWorkspaceApps,
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  openWorkspaceApp,
  openWorkspaceAppSettings,
  reportWorkspaceAppError,
  closeWorkspaceApp,
  selectedWorkspaceAppKey,
  setOpenAppChatHandler,
  takeAgentOpenedWorkspaceApp,
  workspaceAppEntries,
  shellAppKey,
  effectiveWorkspaceAppMode,
  showWorkspaceAppBesideChat,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { AppMenuBarToggle } from "../components/settings/native/AppMenuBarToggle";
import { ClipsNativeSettings } from "../components/settings/native/ClipsNativeSettings";
import { VoiceNativeSettings } from "../components/settings/native/VoiceNativeSettings";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "../state/environments";
import { resolveThreadAppSelection } from "../lib/originAppLabel";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Outlet, createFileRoute, redirect, useMatches, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

import { handleNativeOpenApp } from "~/lib/chatNativeOpenApp";
import { addWorkspaceAppSurface } from "../components/preview/addWorkspaceAppSurface";
import {
  planWorkspaceAppOpen,
  WorkspaceAppLauncherProvider,
  type WorkspaceAppLauncher,
} from "../components/chat/workspaceAppLauncher";
import { previewEnvironment } from "../state/preview";
import { useAtomCommand } from "../state/use-atom-command";
import { useStableCallback } from "../hooks/useStableCallback";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { readThreadShell, readThreadShells } from "../state/entities";
import { useComposerDraftStore } from "../composerDraftStore";
import { resolveAppChatThread } from "../lib/chatThreadActions";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (!target) return null;
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : target.draftId;
}

const getWorkspaceAppConfig = (environmentId: EnvironmentId, profileId: string) => {
  const bridge = window.desktopBridge?.preview;
  if (!bridge) return Promise.reject(new Error("Desktop bridge unavailable"));
  return bridge.getPreviewConfig(environmentId, profileId);
};

function ChatRouteLayout() {
  const navigate = useNavigate();
  const workspaceApp = useWorkspaceApp();
  const workspaceAppCache = useWorkspaceAppCache();
  const appMode = useWorkspaceAppMode();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  // Per-app chats (Steve 11/4): opening the chat for an app reopens that app's thread when it was
  // active inside the window, otherwise it starts a new thread tied to this app. It never falls back
  // to a plain chat or another app's thread.
  const chooseChatForApp = useEffectEvent((appKey: string) => {
    const match = resolveAppChatThread({
      appId: appKey,
      threads: readThreadShells().map((shell) => ({
        id: shell.id,
        environmentId: shell.environmentId,
        originApp: shell.originApp ?? null,
        latestUserAuthoredMessageAt: shell.latestUserAuthoredMessageAt ?? null,
      })),
      nowMs: Date.now(),
    });
    if (match) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: match.environmentId, threadId: match.id },
      });
      return;
    }
    if (defaultProjectRef) void handleNewThread(defaultProjectRef, { originApp: appKey });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shell's chat button tied to this route's thread actions
  useEffect(() => {
    setOpenAppChatHandler((appKey) => chooseChatForApp(appKey));
    return () => setOpenAppChatHandler(null);
  }, []);
  // Switching apps with the chat open follows that app's chat too: the pane is sticky, its thread is
  // per app (Steve 11/4 addendum). Only runs while the split layout is showing.
  const openAppKey = workspaceApp ? shellAppKey(workspaceApp) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the open app so the sticky chat shows that app's thread
  useEffect(() => {
    if (appMode !== "panel" || openAppKey === null) return;
    if (takeAgentOpenedWorkspaceApp(openAppKey)) return;
    chooseChatForApp(openAppKey);
  }, [appMode, openAppKey]);
  const workspaceAppError = useWorkspaceAppError();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const visibleWorkspaceApp =
    workspaceApp &&
    (!workspaceAppCache.length ||
      workspaceAppCache.some(
        (app) =>
          shellAppKey(app.entry) === shellAppKey(workspaceApp) &&
          (app.environmentId === undefined || app.environmentId === primaryEnvironmentId),
      ))
      ? workspaceApp
      : null;
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const threadTarget = useThreadRouteTarget();
  // Read matches, not location, so this agrees with the params useThreadRouteTarget reads.
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  // Settings and Usage render over the thread that opened them, so ChatView never remounts.
  const [backgroundTarget, setBackgroundTarget] = useState(threadTarget);
  if (!modalOpen && threadRouteTargetKey(backgroundTarget) !== threadRouteTargetKey(threadTarget)) {
    setBackgroundTarget(threadTarget);
  }
  const shownTarget = modalOpen ? backgroundTarget : threadTarget;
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native shortcuts need the visible route selection, including settings overlays.
  useEffect(() => {
    void window.desktopBridge?.appShortcuts
      .reportSelection({ appKey: modalOpen || !workspaceApp ? null : shellAppKey(workspaceApp) })
      .catch(() => {});
  }, [workspaceApp, modalOpen]);
  const handleShortcutOpen = useEffectEvent(
    async (request: { requestId: string; appKey: string | null }) => {
      const bridge = window.desktopBridge?.appShortcuts;
      if (!bridge) return;
      let opened = false;
      try {
        const entry = workspaceAppEntries().find(
          (candidate) => shellAppKey(candidate) === request.appKey,
        );
        if (request.appKey === null) await closeWorkspaceApp();
        else if (entry) await openWorkspaceApp(entry);
        opened = selectedWorkspaceAppKey() === request.appKey;
        if (opened && modalOpen) {
          if (shownTarget?.kind === "server")
            await navigate({
              to: "/$environmentId/$threadId",
              params: {
                environmentId: shownTarget.threadRef.environmentId,
                threadId: shownTarget.threadRef.threadId,
              },
            });
          else if (shownTarget?.kind === "draft")
            await navigate({ to: "/draft/$draftId", params: { draftId: shownTarget.draftId } });
          else await navigate({ to: "/" });
        }
      } catch {
        opened = false;
      }
      await bridge.acknowledgeOpen({ ...request, opened }).catch(() => {});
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
        const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
        handleNativeOpenApp(appId, {
          entries,
          modalOpen,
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
              void navigate({ to: "/draft/$draftId", params: { draftId: shownTarget.draftId } });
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
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openWorkspaceAppFromLauncher = useStableCallback((entry: ShellAppEntry) => {
    const plan = planWorkspaceAppOpen(
      shownTarget?.kind === "server" ? "thread" : (shownTarget?.kind ?? "none"),
    );
    if (plan.kind === "app-surface" && shownTarget?.kind === "server") {
      void addWorkspaceAppSurface({
        threadRef: shownTarget.threadRef,
        app: entry,
        openPreview,
      }).catch(() => undefined);
      return;
    }
    // No thread to put an App tab beside yet: open the app itself, the path the sidebar and the app
    // shortcuts already take, rather than refusing the click.
    void openWorkspaceApp(entry).catch((cause: unknown) => {
      reportWorkspaceAppError(
        cause instanceof Error && cause.message.length > 0
          ? cause.message
          : `Could not open ${entry.displayName}.`,
      );
    });
  });
  const workspaceAppLauncher: WorkspaceAppLauncher = { openApp: openWorkspaceAppFromLauncher };

  return (
    <WorkspaceAppLauncherProvider value={workspaceAppLauncher}>
      <>
        <WorkspaceAppAutomation environmentId={primaryEnvironmentId} />
        {shownTarget?.kind === "server" && !modalOpen ? (
          <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
        ) : null}
        {/* One host keeps every opened guest mounted; only visibility toggles. */}
        <WorkspaceAppLayout>
          <div
            // The chat pane beside an app keys its composer gaps to its own width (index.css), so
            // a narrow side pane never inherits the wide-window padding.
            data-app-split-chat={
              visibleWorkspaceApp && !modalOpen && appMode === "panel" ? "true" : undefined
            }
            // The app this draft/thread belongs to, so the layout and QA can see it without guessing.
            data-chat-origin-app={chatOriginApp ?? undefined}
            className={
              visibleWorkspaceApp && !modalOpen
                ? appMode === "panel"
                  ? "w-1/2 min-w-0 shrink-0"
                  : "hidden"
                : "w-full min-w-0"
            }
          >
            {shownTarget ? (
              <ThreadRouteView
                target={shownTarget}
                background={modalOpen || (!!visibleWorkspaceApp && appMode === "fullPage")}
                compactComposer={!!visibleWorkspaceApp && appMode === "panel"}
              />
            ) : modalOpen ? (
              <SidebarInset className="h-dvh" />
            ) : (
              <Outlet />
            )}
          </div>
          <div
            className={
              visibleWorkspaceApp && !modalOpen
                ? appMode === "panel"
                  ? "relative h-full w-1/2 shrink-0 border-l border-border"
                  : "relative h-full min-w-0 flex-1"
                : "invisible absolute h-0 w-0 overflow-hidden"
            }
          >
            <WorkspaceAppHost
              environmentId={primaryEnvironmentId}
              getConfig={getWorkspaceAppConfig}
              mode={appMode}
              visible={!!visibleWorkspaceApp && !modalOpen}
              appSettings={renderWorkspaceAppSettings}
            />
          </div>
        </WorkspaceAppLayout>
        {!workspaceApp && workspaceAppError ? (
          <div
            role="alert"
            className="fixed inset-x-4 bottom-4 z-50 rounded-md border border-border bg-background p-3 text-sm shadow-sm"
          >
            {workspaceAppError}
          </div>
        ) : null}
        {modalOpen ? <Outlet /> : null}
      </>
    </WorkspaceAppLauncherProvider>
  );
}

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
    selectedThreadRouteKey = null;
    retainThreadFindForRoute({ modalPage: false, threadRef: null });
  },
});

let selectedThreadRouteKey: string | null = null;

function handleThreadRouteSelection(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId" | "draftId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
  if (modalPage) return;
  const key = threadRouteTargetKey(target);
  if (selectedThreadRouteKey === key) return;
  selectedThreadRouteKey = key;
  const thread =
    target?.kind === "server"
      ? readThreadShell(target.threadRef)
      : target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
  if (!thread) return;
  const entries = workspaceAppEntries();
  const currentApp =
    entries.find((entry) => shellAppKey(entry) === selectedWorkspaceAppKey()) ?? null;
  const nextApp = resolveThreadAppSelection({
    currentApp,
    panelOpen: effectiveWorkspaceAppMode() === "panel",
    entries,
    originApp: thread.originApp,
    threadEnvironmentId: thread.environmentId,
    paneEnvironmentId: readPrimaryEnvironmentId(),
  });
  if (nextApp && nextApp !== currentApp)
    void showWorkspaceAppBesideChat(nextApp).catch((cause: unknown) => {
      reportWorkspaceAppError(
        cause instanceof Error ? cause.message : `Could not open ${nextApp.displayName}.`,
      );
    });
}
