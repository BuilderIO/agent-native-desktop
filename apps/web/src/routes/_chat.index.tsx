import { IS_AGENT_NATIVE } from "../branding";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { lazy, Suspense, use, useEffect, useEffectEvent, useRef, useState } from "react";

import { isLauncherIndex, LauncherSideChatContext } from "../lib/appLauncher";
import { isElectron } from "../env";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { resolveEmptyWorkspaceHome } from "../lib/emptyWorkspaceHome";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { expectsPrimaryEnvironment, useEnvironmentShellHasSnapshot } from "../state/shell";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

const LauncherLanding = lazy(async () => ({
  default: (await import("~/components/launcher/LauncherLanding")).LauncherLanding,
}));
function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const search = Route.useSearch();
  // Beside an editor this column is only ever a chat, never the launcher home or My Apps.
  const besideEditor = use(LauncherSideChatContext);
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return !besideEditor && isLauncherIndex({ pathname: "/", search }) ? (
    <Suspense fallback={null}>
      <LauncherLanding />
    </Suspense>
  ) : (
    <IndexDraftLanding besideEditor={besideEditor} />
  );
}

function IndexDraftLanding({ besideEditor }: { readonly besideEditor: boolean }) {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(
    () =>
      router.state.location.pathname === "/" &&
      (besideEditor || !isLauncherIndex(router.state.location)),
  );
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);
  const scratchRequestedRef = useRef<string | null>(null);
  const [scratchFailed, setScratchFailed] = useState(false);

  // A linked machine's cache can beat primary discovery. Bound the wait in case
  // discovery fails before the primary even has a connection state.
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    !bootstrapped &&
    !primaryHasSnapshot &&
    (starting || phase === "connected") &&
    expectsPrimaryEnvironment();
  const timedOut = useDeadlinePassed(waitingForPrimary ? deadline : null);

  const recentProjects = sortScopedProjectsForSidebar(
    projects.filter(
      (project) =>
        project.archivedAt == null &&
        (!IS_AGENT_NATIVE ||
          (project.environmentId === scratchTargetEnvironmentId &&
            project.workspaceRoot === scratchWorkspaceRootFor(project.environmentId))),
    ),
    threads,
    "updated_at",
  );
  // Keep the primary's cached projects usable while it connects. If every
  // machine is offline, preserve the existing recency order.
  const availableProject = recentProjects.find(
    (project) =>
      connected.includes(project.environmentId) ||
      (starting && project.environmentId === primary?.environmentId),
  );
  const mostRecentProject =
    waitingForPrimary && !timedOut ? null : (availableProject ?? recentProjects[0] ?? null);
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
  if (scratchFailed && (IS_AGENT_NATIVE || besideEditor)) {
    return (
      <DraftStartError
        onRetry={() => {
          scratchRequestedRef.current = null;
          setScratchFailed(false);
        }}
      />
    );
  }
  // A pending environment cannot prove the workspace is empty.
  return emptyHome === "add-project" ? <NoProjectsHero /> : null;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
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
