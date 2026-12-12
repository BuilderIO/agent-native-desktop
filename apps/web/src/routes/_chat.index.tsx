import {
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceApp,
  useWorkspaceAppEntries,
  useWorkspaceAppMode,
  type ShellAppEntry,
} from "@agent-native/shell";
import { IS_AGENT_NATIVE } from "../branding";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import { getLastChatHref } from "../components/sidebar/mainAppLocation";
import { isLauncherHome, isLauncherIndex, useLauncherPreview } from "../lib/appLauncher";
import { ensureLocalApi } from "../localApi";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { resolveEmptyWorkspaceHome } from "../lib/emptyWorkspaceHome";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

const LauncherHome = lazy(async () => ({
  default: (await import("~/components/launcher/LauncherHome")).LauncherHome,
}));

function LauncherLanding() {
  const entries = useWorkspaceAppEntries();
  const activeApp = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const router = useRouter();
  const gt = useGT();

  if (activeApp && mode === "panel") return <NoProjectsHero />;

  const open = (entry: ShellAppEntry) => {
    const launch = isElectron
      ? openWorkspaceApp(entry, "fullPage", { persist: false })
      : ensureLocalApi().shell.openExternal(entry.url);
    void launch.catch(() => {
      reportWorkspaceAppError(gt("Could not open {name}.", { name: entry.displayName }));
    });
  };

  return (
    <div
      {...workspaceAreaProps("home", 1, gt("Apps"))}
      className="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-background"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="min-h-0 min-w-0 flex-1">
        <Suspense fallback={null}>
          <LauncherHome
            entries={entries}
            onOpenApp={open}
            onChats={() => {
              const href = getLastChatHref();
              if (href) void router.navigate({ href });
              else dispatchMenuAction("chat.new");
            }}
            onNewChat={() => dispatchMenuAction("chat.new")}
            onOpenMods={() => void router.navigate({ to: "/mods" })}
            onOpenSettings={() => dispatchMenuAction("open-settings")}
          />
        </Suspense>
      </div>
    </div>
  );
}

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const search = Route.useSearch();
  const launcherPreview = useLauncherPreview();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return launcherPreview && isLauncherIndex({ pathname: "/", search }) ? (
    <LauncherLanding />
  ) : (
    <IndexDraftLanding />
  );
}

function IndexDraftLanding() {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(
    () => router.state.location.pathname === "/" && !isLauncherHome(router.state.location),
  );
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);
  const scratchRequestedRef = useRef<string | null>(null);
  const [scratchFailed, setScratchFailed] = useState(false);

  const mostRecentProject =
    sortScopedProjectsForSidebar(
      projects.filter(
        (project) =>
          project.archivedAt == null &&
          (!IS_AGENT_NATIVE ||
            (project.environmentId === scratchTargetEnvironmentId &&
              project.workspaceRoot === scratchWorkspaceRootFor(project.environmentId))),
      ),
      threads,
      "updated_at",
    )[0] ?? null;
  const attempt = startState.retryRequest;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft thread in the most recent project and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (mostRecentProject === null || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
    if (readProject(projectRef) === null) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread(projectRef, { replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, handleNewThread, mostRecentProject]);

  const emptyHome = resolveEmptyWorkspaceHome({
    bootstrapped,
    scratchEnvironmentId: scratchTargetEnvironmentId,
    scratchFailed,
  });
  const shouldOpenScratch = mostRecentProject === null && emptyHome === "open-scratch";

  // Nothing to open yet: create the no-project workspace and let the effect above start its draft.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one scratch project per environment; the draft effect opens it once it exists
  useEffect(() => {
    if (
      !shouldOpenScratch ||
      scratchTargetEnvironmentId === null ||
      scratchRequestedRef.current === scratchTargetEnvironmentId ||
      !isStillOnIndex()
    ) {
      return;
    }
    scratchRequestedRef.current = scratchTargetEnvironmentId;
    void openScratchProject(scratchTargetEnvironmentId).then((project) => {
      if (project === null) setScratchFailed(true);
    });
  }, [shouldOpenScratch, openScratchProject, scratchTargetEnvironmentId]);

  if (mostRecentProject !== null) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  // A pending environment cannot prove the workspace is empty.
  return emptyHome === "add-project" ? <NoProjectsHero /> : null;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt("Home", { $context: "the home screen" }));
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new thread</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The project is still available. Try opening the draft again.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  validateSearch: (search: Record<string, unknown>): { newThread?: true } =>
    search.newThread === true ? { newThread: true } : {},
  component: ChatIndexRouteView,
});
