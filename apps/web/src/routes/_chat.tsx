import {
  WorkspaceAppSurface,
  useWorkspaceApp,
  useWorkspaceAppMode,
  resolveWorkspaceApps,
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  openWorkspaceApp,
  closeWorkspaceApp,
  selectedWorkspaceAppKey,
  workspaceAppEntries,
  shellAppKey,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../state/environments";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Outlet, createFileRoute, redirect, useMatches, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

import { ThreadRouteView } from "../components/ThreadRouteView";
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
  const appMode = useWorkspaceAppMode();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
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
        if (appId === "native-settings") {
          void navigate({ to: "/settings/native" });
          return;
        }
        const entry = resolveWorkspaceApps(
          DESKTOP_WORKSPACES,
          DESKTOP_ORIGIN_ALLOWLIST,
        ).entries.find((candidate) => candidate.appId === appId);
        if (appId === "chat") closeWorkspaceApp();
        else {
          if (!entry) return;
          openWorkspaceApp(entry);
        }
        if (modalOpen || appId === "chat") {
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
        }
      }),
    [modalOpen, navigate, shownTarget],
  );
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {workspaceApp && !modalOpen ? (
        <SidebarInset className="h-dvh min-w-0">
          <div className="flex h-full min-h-0 min-w-0">
            {appMode === "panel" ? (
              <div className="min-w-0 flex-1">
                {shownTarget ? (
                  <ThreadRouteView target={shownTarget} background={false} />
                ) : (
                  <Outlet />
                )}
              </div>
            ) : null}
            <div
              className={
                appMode === "panel"
                  ? "h-full min-w-0 w-1/2 shrink-0 border-l border-border"
                  : "h-full min-w-0 flex-1"
              }
            >
              <WorkspaceAppSurface
                entry={workspaceApp}
                environmentId={primaryEnvironmentId}
                getConfig={getWorkspaceAppConfig}
                mode={appMode}
              />
            </div>
          </div>
        </SidebarInset>
      ) : shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
    </>
  );
}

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
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
