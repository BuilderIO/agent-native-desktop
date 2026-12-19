import type { StoreMod } from "../launcher/storeModCatalog";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import { requestMentionedMod } from "../chat/composerMods";
import { requestStoreGet } from "../launcher/storeGet";
import { useNavigateToLauncher } from "../../hooks/useNavigateToLauncher";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { RegistryContext } from "@effect/atom-react";
import {
  LABS_ORIGIN,
  applyWorkspaceDispatchCatalog,
  clearSignedOutLabsCatalog,
  currentWorkspaceCatalogInput,
  forgetWorkspaceAccount,
  getConnectedWorkspaces,
  reportWorkspaceAccount,
  subscribeWorkspaceAccountChanges,
  subscribeWorkspacePreferences,
  approveWorkspaceAppDevicePane,
  cancelWorkspaceAppRouting,
  effectiveWorkspaceAppMode,
  peekWorkspaceAppView,
  authorizeWorkspaceAppDevice,
  claimWorkspaceAppPaneTab,
  createWorkspaceAppSync,
  currentCatalogRows,
  mintWorkspaceAppPaneTurnGrant,
  onWorkspaceAppGuestReady,
  readDispatchCatalog,
  readWorkspaceAccount,
  readWorkspaceAppPane,
  setWorkspaceAppEnvironment,
} from "@agent-native/shell";
import { captureVisibleApp } from "./captureVisibleApp";
import { buildSourceEdits } from "../launcher/applySourceDraft";
import { ChatGitHubImport } from "../launcher/CommunityApps";
import { reopenRecentApp } from "../launcher/reopenRecent";
import { prepareAttachedSource, setVisibleAppSetting } from "../launcher/prepareAttachedSource";
import { acquireAppForMessage } from "../chat/composerApps";
import { environmentThreadDetails } from "~/state/threads";
import {
  importForInstall,
  isInstallThread,
  sessionForThread,
  matchesInstallRun,
  hasQueuedInstall,
} from "../launcher/installSession";
import {
  stageVerifiedLocalPreview,
  visibleChatEditor,
  visibleSourceWorkspace,
  waitForModLoaded,
} from "../launcher/library";
import { hasSource, source } from "../launcher/sourceClient";
import { readProject, readThreadShell } from "~/state/entities";
import {
  latestSourceTurn,
  preparedSourceCheckout,
  settledSourceTurns,
} from "../launcher/sourceTurn";
import { writeDBeaverScript } from "../launcher/dbeaverClient";
import { claimModTool } from "../launcher/modInstall";
import { appControl } from "../launcher/liveAppState";
import { useAdaptationHost } from "../launcher/useAdaptationHost";
import { reviewedModsForAgent } from "../launcher/useReviewedMods";
import { manageInstalledApp, permitsBackgroundTool } from "../launcher/backgroundAction";
import { manageApp } from "../launcher/manageApp";
import {
  createVisibleContent,
  editVisibleSelection,
  readSelectedChart,
  readVisibleScene,
  setVisibleBackground,
  updateVisibleScene,
} from "../launcher/editorBridge";
import {
  AppAcquireRequest,
  AppControlRequest,
  AppSettingRequest,
  AppRecentRequest,
  ChatTabsRequest,
  AppImportRequest,
  AppManageRequest,
  AppVerifyImportRequest,
  DBeaverScriptRequest,
  EditorApplySourceRequest,
  EditorPrepareSourceRequest,
  ThreadId,
  EditorBackgroundRequest,
  EditorChartReadRequest,
  EditorContentRequest,
  EditorSceneReadRequest,
  EditorSceneUpdateRequest,
  EditorSelectionRequest,
  WorkspaceAppPaneInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runChatTabAction } from "../chat/chatTabControl";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { serverEnvironment } from "~/state/server";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useRouter } from "@tanstack/react-router";
import { useContext, useEffect, useEffectEvent, useState } from "react";
import { previewEnvironment } from "~/state/preview";

const decodeInput = Schema.decodeUnknownSync(
  Schema.Union([
    AppAcquireRequest,
    AppControlRequest,
    AppSettingRequest,
    AppRecentRequest,
    ChatTabsRequest,
    AppImportRequest,
    AppManageRequest,
    AppVerifyImportRequest,
    DBeaverScriptRequest,
    EditorContentRequest,
    EditorSelectionRequest,
    EditorSceneUpdateRequest,
    EditorBackgroundRequest,
    EditorSceneReadRequest,
    EditorChartReadRequest,
    EditorApplySourceRequest,
    EditorPrepareSourceRequest,
    Schema.Struct({ operation: Schema.Literal("captureVisibleApp") }),
    Schema.Struct({
      app: Schema.String,
      baseUrl: Schema.String,
      operation: Schema.Literal("liveContext"),
      commit: Schema.optionalKey(Schema.Boolean),
      claimTab: Schema.optionalKey(Schema.Boolean),
      observe: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({ ...WorkspaceAppPaneInput.fields, writeId: Schema.optionalKey(Schema.String) }),
  ]),
);

function previousUser(messages: readonly OrchestrationV2ConversationMessage[] | undefined) {
  if (!messages) return;
  const last = messages.findLastIndex((message) => message.role === "user");
  return messages.findLast((message, index) => index < last && message.role === "user");
}

export function WorkspaceAppAutomation({
  environmentId,
  visibleThreadId,
}: {
  environmentId: EnvironmentId | null;
  visibleThreadId: string | null;
}) {
  const [githubImport, setGithubImport] = useState<{
    requestId: string;
    environmentId: EnvironmentId;
    threadId: string;
    cancelIfPending: () => void;
    signal: AbortSignal;
    repo: string;
    settle: (result: { status: "opened" | "failed"; detail?: string }) => void;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop a pending desktop request when its originating chat is no longer visible.
  useEffect(() => {
    if (githubImport && githubImport.threadId !== visibleThreadId) githubImport.cancelIfPending();
  }, [githubImport, visibleThreadId]);
  const isVisible = useEffectEvent((threadId: string) => visibleThreadId === threadId);
  const registry = useContext(RegistryContext);
  const router = useRouter();
  const host = useAdaptationHost(null);
  const navigate = useNavigateToLauncher();
  const getMod = useEffectEvent(async (mod: StoreMod) => {
    await navigate("store");
    requestStoreGet("mods", mod.name, mod.id, mod.modFor);
  });
  const installReviewed = useEffectEvent((ids: readonly string[]) =>
    reviewedModsForAgent.install(ids, { router, host }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the desktop's visible guest with the server's existing preview broker
  useEffect(() => {
    if (!window.desktopBridge || environmentId === null) return;
    // Welcome mounts setup panes before the chat shell has selected a connection.
    setWorkspaceAppEnvironment(environmentId);
    const clientId = `workspace-pane-${randomUUID()}`;
    const atom = previewEnvironment.workspaceAppRequests({ environmentId, input: { clientId } });
    let disposed = false;
    let cancelImport: (() => void) | undefined;
    const handled = new Set<string>();
    const unsubscribe = registry.subscribe(
      atom,
      (result) => {
        if (!AsyncResult.isSuccess(result) || result.value.type !== "request") return;
        const { request, connectionId } = result.value;
        if (handled.has(request.requestId)) return;
        handled.add(request.requestId);
        void (async () => {
          let response;
          try {
            const input = decodeInput(request.input);
            const installThread = scopeThreadRef(environmentId, ThreadId.make(request.threadId));
            const allowed = permitsBackgroundTool(installThread, input);
            const visibleThread = allowed && isVisible(request.threadId);
            if (
              visibleThread &&
              (input.operation === "liveContext"
                ? input.commit
                : input.operation === undefined && peekWorkspaceAppView()?.appId !== input.app)
            )
              cancelWorkspaceAppRouting();
            if (!allowed) {
              response = {
                status: "unavailable",
                message: m(msg("The pane request was invalid.")),
              };
            } else if (
              ((input.operation === "acquireApp" && input.action === "get") ||
                (input.operation === "appControl" && input.action === "installMod") ||
                input.operation === "importGithubApp") &&
              (!(await matchesInstallRun(installThread, input.installRunId)) || disposed)
            ) {
              response = {
                status: "unavailable",
                // oxlint-disable-next-line t3code/no-untranslated-copy -- Private tool result for the agent.
                message: "This selection belongs to another turn.",
              };
            } else if (input.operation === "captureVisibleApp") {
              response = await captureVisibleApp(() => !disposed && isVisible(request.threadId));
            } else if (input.operation === "createContent") {
              response = await createVisibleContent(
                input,
                request.threadId,
                environmentId,
                () => !disposed && isVisible(request.threadId),
              );
            } else if (input.operation === "setAppSetting") {
              response = {
                applied: await setVisibleAppSetting(
                  installThread,
                  input,
                  () => !disposed && isVisible(request.threadId),
                ),
              };
            } else if (input.operation === "prepareSource") {
              response = await prepareAttachedSource(
                { environmentId, threadId: ThreadId.make(request.threadId) },
                input,
                () => !disposed && isVisible(request.threadId),
              );
            } else if (input.operation === "applySource") {
              // Builds the visible side chat's checkout only when this chat's latest turn started
              // clean; earlier unsaved edits fall back to Review. The owner is read again after
              // waiting, so a closed or switched chat never builds, and a build another turn
              // started reports no changes of its own.
              const owner = () => {
                const app = !disposed && isVisible(request.threadId) ? visibleChatEditor() : null;
                const checkout =
                  app &&
                  (visibleSourceWorkspace() ?? preparedSourceCheckout(app, request.threadId));
                return app && checkout ? { app, checkout } : null;
              };
              const before = visibleThread ? owner() : null;
              if (before) await settledSourceTurns(before.app, before.checkout, request.threadId);
              const after = before && owner();
              const id = after?.app === before?.app ? (after?.app ?? null) : null;
              const workspace =
                after?.checkout === before?.checkout ? (after?.checkout ?? null) : null;
              const turn =
                id && workspace ? latestSourceTurn(id, workspace, request.threadId) : null;
              const built =
                id && workspace && turn?.digest === ""
                  ? await buildSourceEdits(id, workspace, undefined, turn.messageId)
                  : null;
              response =
                !id || !workspace
                  ? { applied: false, reason: "failed" }
                  : !built
                    ? { applied: false, reason: "changed" }
                    : built.applied
                      ? built.owner === turn?.messageId
                        ? {
                            applied: true,
                            // Saved is not loaded: report whether the open app reloaded the new
                            // build, so the agent checks the screen before claiming success.
                            loaded: await waitForModLoaded(built.changeId, 15_000),
                          }
                        : { applied: false, reason: "clean" }
                      : built;
            } else if (input.operation === "readSelection") {
              response = readSelectedChart(request.threadId);
            } else if (input.operation === "editSelection") {
              response = {
                applied: await editVisibleSelection(
                  input,
                  () => !disposed && isVisible(request.threadId),
                ),
              };
            } else if (input.operation === "updateElements") {
              response = await updateVisibleScene(
                input,
                () => !disposed && isVisible(request.threadId),
              );
            } else if (input.operation === "setBackground") {
              response = {
                applied: await setVisibleBackground(
                  input,
                  () => !disposed && isVisible(request.threadId),
                ),
              };
            } else if (input.operation === "appControl") {
              // App state and controls belong to the app, not to a chat on screen, so a hidden or
              // background chat reaches them too.
              const messages = () =>
                registry.get(environmentThreadDetails.quietThreadAtom(installThread))?.projection
                  .messages;
              const lastUser = () =>
                (messages() ?? []).findLast((message) => message.role === "user");
              const previous = input.action === "installMod" ? previousUser(messages()) : undefined;
              response = await (claimModTool(installThread, input) ??
                requestMentionedMod(
                  input,
                  lastUser,
                  () => !disposed && isVisible(request.threadId),
                  getMod,
                  previous,
                  () => matchesInstallRun(installThread, input.installRunId),
                ) ??
                appControl(input, {
                  threadId: request.threadId,
                  threadKey: scopedThreadKey(installThread),
                  installReviewed,
                }));
              if (
                (input.action === "installMod" || input.action === "state") &&
                response.status === "ok" &&
                hasQueuedInstall(installThread)
              )
                response = {
                  ...response,
                  message:
                    response.message +
                    " More selections are queued. Give a brief update without asking what’s next.",
                };
            } else if (input.operation === "acquireApp") {
              response = await acquireAppForMessage(
                installThread,
                input,
                () => !disposed && isVisible(request.threadId),
                () =>
                  registry
                    .get(environmentThreadDetails.quietThreadAtom(installThread))
                    ?.projection.messages.findLast((message) => message.role === "user"),
              );
              if (input.action === "get" && hasQueuedInstall(installThread))
                response = { ...response, morePending: true };
            } else if (input.operation === "openRecentApp") {
              response =
                isVisible(request.threadId) && environmentId
                  ? await reopenRecentApp(
                      input,
                      environmentId,
                      router,
                      () => !disposed && isVisible(request.threadId),
                    )
                  : { status: "unavailable" };
            } else if (input.operation === "dbeaverScript") {
              response = isVisible(request.threadId)
                ? await writeDBeaverScript(input.sql, input.name)
                : { status: "unavailable" };
            } else if (input.operation === "manageApp") {
              response =
                input.target === "installed"
                  ? await manageInstalledApp(
                      scopeThreadRef(environmentId, ThreadId.make(request.threadId)),
                      input,
                      !disposed && isVisible(request.threadId),
                    )
                  : isVisible(request.threadId)
                    ? await manageApp({
                        ...input,
                        thread: scopeThreadRef(environmentId, ThreadId.make(request.threadId)),
                      })
                    : {
                        status: "unavailable",
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
                        message: "This chat is not visible.",
                      };
            } else if (input.operation === "tabs") {
              response = isVisible(request.threadId)
                ? await runChatTabAction(
                    scopedThreadKey(scopeThreadRef(environmentId, request.threadId as ThreadId)),
                    input,
                  )
                : {
                    status: "unavailable",
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
                    message: "This chat is not visible.",
                    activeId: null,
                    tabs: [],
                  };
            } else if (input.operation === "verifyImport") {
              const ref = { environmentId, threadId: ThreadId.make(request.threadId) };
              const thread = readThreadShell(ref);
              const imported = sessionForThread(ref)?.imported;
              const workspace =
                hasSource && thread?.projectId === input.projectId
                  ? (imported?.workspace ??
                    readProject({ environmentId, projectId: input.projectId })?.workspaceRoot)
                  : undefined;
              if (!workspace) {
                response = {
                  status: "unavailable" as const,
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
                  message: "No local app workspace is attached to this thread on this desktop.",
                };
              } else {
                try {
                  const { verification } = await source({
                    action: "localVerify",
                    workspace,
                    ...(input.waitMs === undefined ? {} : { waitMs: input.waitMs }),
                  });
                  if (imported)
                    imported.preview =
                      verification?.appId === imported.id &&
                      verification.status === "ready" &&
                      verification.previewUrl
                        ? {
                            url: verification.previewUrl,
                            crossOriginIsolated: verification.crossOriginIsolated === true,
                          }
                        : undefined;
                  if (verification?.appId) {
                    // An empty url withdraws any readiness an earlier attempt staged.
                    const url =
                      verification.status === "ready" ? (verification.previewUrl ?? "") : "";
                    stageVerifiedLocalPreview({
                      id: verification.appId,
                      url,
                      crossOriginIsolated: !!url && verification.crossOriginIsolated === true,
                    });
                  }
                  response = verification ?? {
                    status: "unavailable" as const,
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
                    message: "Local app verification returned no result.",
                  };
                } catch (error) {
                  response = {
                    status: "unavailable" as const,
                    message:
                      error instanceof Error && error.message
                        ? error.message
                        : // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
                          "Could not verify this local app workspace.",
                  };
                }
              }
            } else if (input.operation === "importGithubApp") {
              const origin = { environmentId, threadId: ThreadId.make(request.threadId) };
              response = isInstallThread(origin)
                ? await importForInstall(origin, input.repo)
                : isVisible(request.threadId)
                  ? await new Promise((settle) => {
                      cancelImport?.();
                      const controller = new AbortController();
                      let opened = false;
                      const cancel = () => {
                        controller.abort();
                        settle({ status: "failed" });
                      };
                      cancelImport = cancel;
                      setGithubImport({
                        requestId: request.requestId,
                        environmentId,
                        threadId: request.threadId,
                        repo: input.repo,
                        signal: controller.signal,
                        cancelIfPending() {
                          if (!opened) cancel();
                        },
                        settle(result) {
                          if (result.status === "opened") opened = true;
                          settle(result);
                        },
                      });
                    })
                  : { status: "unavailable" };
            } else if (input.operation === "readElements") {
              response = await readVisibleScene(() => !disposed && isVisible(request.threadId));
            } else if (input.operation === "liveContext") {
              const visiblePane = () =>
                effectiveWorkspaceAppMode() === "panel" ? peekWorkspaceAppView() : null;
              const claimed =
                visibleThread &&
                input.claimTab &&
                input.observe &&
                visiblePane()?.appId === input.app
                  ? await claimWorkspaceAppPaneTab(input)
                  : undefined;
              const view = visiblePane();
              response = isVisible(request.threadId)
                ? {
                    ...(input.observe ? { view } : {}),
                    ...(claimed && "tabId" in claimed && view?.appId === input.app
                      ? { claimedTabId: claimed.tabId }
                      : {}),
                  }
                : {};
            } else {
              response =
                input.operation === "approveDevice"
                  ? await approveWorkspaceAppDevicePane(input, visibleThread)
                  : input.operation === "readContext" || visibleThread
                    ? input.operation === "mintTurnGrant"
                      ? await mintWorkspaceAppPaneTurnGrant(input)
                      : input.operation === "claimTab"
                        ? await claimWorkspaceAppPaneTab(input)
                        : await readWorkspaceAppPane(input)
                    : {
                        app: input.app,
                        status: "error" as const,
                        code: "pane_not_available" as const,
                        message: m(
                          msg(
                            "This thread is not visible on the connected desktop. Open it there or use the app's tools.",
                          ),
                        ),
                      };
            }
          } catch {
            response = {
              app: "app",
              status: "error" as const,
              code: "invalid_request" as const,
              message: m(msg("The pane request was invalid.")),
            };
          }
          if (disposed) return;
          await runAtomCommand(registry, previewEnvironment.workspaceAppRespond, {
            environmentId,
            input: {
              clientId,
              connectionId,
              requestId: request.requestId,
              ok: true,
              result: response,
            },
          });
        })();
      },
      { immediate: true },
    );
    const pushCatalog = async () => {
      await runAtomCommand(
        registry,
        serverEnvironment.setAppCatalog,
        { environmentId, input: currentWorkspaceCatalogInput() },
        { reportFailure: false, reportDefect: false },
      );
    };
    void pushCatalog();
    let reportingAccountOrigin: string | null = null;
    const sync = createWorkspaceAppSync({
      readCatalog: readDispatchCatalog,
      readAccount: readWorkspaceAccount,
      onAccountChange: async (origin, account) => {
        reportingAccountOrigin = origin;
        reportWorkspaceAccount(origin, account);
        reportingAccountOrigin = null;
        if (origin === LABS_ORIGIN && account === null) clearSignedOutLabsCatalog();
        await pushCatalog();
      },
      applyCatalog: (value, entry) =>
        applyWorkspaceDispatchCatalog(value, entry) ? currentCatalogRows() : null,
      pushCatalog,
      connect: async (app) => {
        const result = await runAtomCommand(
          registry,
          serverEnvironment.connectApp,
          { environmentId, input: { app } },
          { reportFailure: false, reportDefect: false },
        );
        return result._tag === "Success"
          ? result.value
          : { status: "unavailable", reason: "request_failed" };
      },
      approve: (entry, url) => authorizeWorkspaceAppDevice(entry, url, environmentId),
      now: () => Date.now(),
    });
    const stopAccountChanges = subscribeWorkspaceAccountChanges(({ origin, account, changed }) => {
      if (reportingAccountOrigin === origin) return;
      if (changed) sync.forgetWorkspace(origin);
      if (origin === LABS_ORIGIN && account === null) clearSignedOutLabsCatalog();
      void pushCatalog();
    });
    let lastConnectedWorkspaces = getConnectedWorkspaces();
    const stopPreferences = subscribeWorkspacePreferences(() => {
      const connected = getConnectedWorkspaces();
      if (lastConnectedWorkspaces === connected) return;
      const nextOrigins = new Set(connected.map((workspace) => workspace.origin));
      for (const workspace of lastConnectedWorkspaces) {
        if (!nextOrigins.has(workspace.origin)) {
          forgetWorkspaceAccount(workspace.origin);
          sync.forgetWorkspace(workspace.origin, true);
        }
      }
      lastConnectedWorkspaces = connected;
      void pushCatalog();
    });
    const stopSync = onWorkspaceAppGuestReady(sync);
    return () => {
      disposed = true;
      cancelImport?.();
      unsubscribe();
      stopSync();
      sync.dispose();
      stopAccountChanges();
      stopPreferences();
    };
  }, [registry, environmentId, router]);
  return githubImport &&
    githubImport.environmentId === environmentId &&
    githubImport.threadId === visibleThreadId &&
    !githubImport.signal.aborted ? (
    <ChatGitHubImport
      key={githubImport.requestId}
      signal={githubImport.signal}
      repo={githubImport.repo}
      onSettled={githubImport.settle}
      close={() => setGithubImport((current) => (current === githubImport ? null : current))}
    />
  ) : null;
}
