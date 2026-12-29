import type { StoreMod } from "../launcher/storeModCatalog";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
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
import { applyVisibleSource } from "./applyVisibleSource";
import { isCanvasDiscussion } from "@t3tools/shared/alwaysOnPolicy";
import { runUserMessageIds } from "../launcher/sourceTurn";
import { createShownChats, holdForShownChat } from "./shownChats";
import { ChatGitHubImport } from "../launcher/CommunityApps";
import { ModImportDialog } from "../launcher/GitHubModImport";
import { GithubSearchConsent } from "../launcher/GithubSearchConsent";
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
import { stageVerifiedLocalPreview } from "../launcher/library";
import { hasSource, source } from "../launcher/sourceClient";
import { readProject, readThreadShell } from "~/state/entities";
import { writeDBeaverScript } from "../launcher/dbeaverClient";
import { claimModTool } from "../launcher/modInstall";
import { appControl } from "../launcher/liveAppState";
import { useAdaptationHost } from "../launcher/useAdaptationHost";
import { reviewedModsForAgent } from "../launcher/useReviewedMods";
import { resumeInstalls } from "../launcher/resumeInstalls";
import { manageInstalledApp, permitsBackgroundTool } from "../launcher/backgroundAction";
import { manageApp } from "../launcher/manageApp";
import {
  canvasPost,
  runCanvasPost,
  createVisibleContent,
  editVisibleSelection,
  editorScene,
  readSelectedChart,
  readVisibleScene,
  editVisibleModel,
  setVisibleBackground,
  updateVisibleScene,
} from "../launcher/editorBridge";
import {
  AppAcquireRequest,
  AppControlRequest,
  AppSettingRequest,
  AppRecentRequest,
  ChatTabsRequest,
  type AppGithubSearchAnswer,
  AppGithubSearchRequest,
  AppImportModRequest,
  AppImportRequest,
  AppManageRequest,
  AppVerifyImportRequest,
  DBeaverScriptRequest,
  EditorApplySourceRequest,
  EditorPrepareSourceRequest,
  EditorBackgroundRequest,
  EditorCadRequest,
  EditorChartReadRequest,
  EditorContentRequest,
  EditorSceneReadRequest,
  EditorSceneUpdateRequest,
  EditorSelectionRequest,
  WorkspaceAppPaneInput,
} from "@t3tools/contracts/agentNativeApps";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runChatTabAction } from "../chat/chatTabControl";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { serverEnvironment } from "~/state/server";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useRouter } from "@tanstack/react-router";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { previewEnvironment } from "~/state/preview";

const decodeInput = Schema.decodeUnknownSync(
  Schema.Union([
    AppAcquireRequest,
    AppControlRequest,
    AppSettingRequest,
    AppRecentRequest,
    ChatTabsRequest,
    AppGithubSearchRequest,
    AppImportRequest,
    AppImportModRequest,
    AppManageRequest,
    AppVerifyImportRequest,
    DBeaverScriptRequest,
    EditorContentRequest,
    EditorSelectionRequest,
    EditorSceneUpdateRequest,
    EditorBackgroundRequest,
    EditorCadRequest,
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

// Each does nothing until its chat is on screen, so it can safely wait for the person to return.
const CANVAS_OPERATIONS = new Set<string | undefined>([
  "createContent",
  "editSelection",
  "updateElements",
  "setBackground",
  "readElements",
  "cadEdit",
]);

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
    settle: (result: { status: "opened" | "declined" | "failed"; detail?: string }) => void;
  } | null>(null);
  const [modImport, setModImport] = useState<{
    requestId: string;
    environmentId: EnvironmentId;
    threadId: string;
    link: string;
  } | null>(null);
  const [githubSearch, setGithubSearch] = useState<{
    requestId: string;
    environmentId: EnvironmentId;
    threadId: string;
    suggested: string;
    controller: AbortController;
    answer: (answer: typeof AppGithubSearchAnswer.Type) => void;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A pending search prompt is declined when its originating chat is no longer visible.
  useEffect(() => {
    if (githubSearch && githubSearch.threadId !== visibleThreadId) githubSearch.controller.abort();
  }, [githubSearch, visibleThreadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop a pending desktop request when its originating chat is no longer visible.
  useEffect(() => {
    if (githubImport && githubImport.threadId !== visibleThreadId) githubImport.cancelIfPending();
  }, [githubImport, visibleThreadId]);
  const isVisible = useEffectEvent((threadId: string) => visibleThreadId === threadId);
  const [chats] = useState(createShownChats);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record departure at commit before pending Connect AI callbacks can deliver into the old chat.
  useLayoutEffect(() => {
    chats.show(
      environmentId && visibleThreadId
        ? scopeThreadRef(environmentId, ThreadId.make(visibleThreadId))
        : null,
    );
    return () => chats.show(null);
  }, [chats, environmentId, visibleThreadId]);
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
  const launcher = useEffectEvent(() => ({ router, host }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Continues the Gets a restart cut short, once their server is known.
  useEffect(() => {
    if (window.desktopBridge && environmentId) void resumeInstalls(environmentId, () => launcher());
  }, [environmentId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the desktop's visible guest with the server's existing preview broker
  useEffect(() => {
    if (!window.desktopBridge || environmentId === null) return;
    // Welcome mounts setup panes before the chat shell has selected a connection.
    setWorkspaceAppEnvironment(environmentId);
    const clientId = `workspace-pane-${randomUUID()}`;
    const atom = previewEnvironment.workspaceAppRequests({ environmentId, input: { clientId } });
    let disposed = false;
    let cancelImport: (() => void) | undefined;
    let cancelGithubSearch: (() => void) | undefined;
    const handled = new Set<string>();
    const closed = new AbortController();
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
            const tagged = isCanvasDiscussion(request.threadId);
            const allowed =
              permitsBackgroundTool(installThread, input) &&
              (!tagged || (!!request.canvasRunId && input.operation === "readElements"));
            const currentPost = () => {
              const shell = readThreadShell(installThread);
              if (
                !request.canvasRunId ||
                shell?.runtime?.activeRunId !== request.canvasRunId ||
                shell.source.latestRunStopRequested
              )
                return;
              const run = registry
                .get(environmentThreadDetails.quietThreadAtom(installThread))
                ?.projection.runs.find((item) => item.id === request.canvasRunId);
              if (
                !run?.userMessageId ||
                run.threadId !== request.threadId ||
                (run.status !== "running" && run.status !== "starting")
              )
                return;
              return canvasPost(run.userMessageId);
            };
            let gaveUp = false;
            let scene: symbol | undefined;
            const onScreen = () =>
              !gaveUp &&
              !disposed &&
              isVisible(request.threadId) &&
              (scene === undefined || scene === editorScene());
            if (
              allowed &&
              !tagged &&
              ((input.operation === "acquireApp" && !isInstallThread(installThread)) ||
                // Setup starts only with its chat and editor on screen; leaving within the first
                // seconds must defer it to the return, not fail it.
                input.operation === "prepareSource" ||
                CANVAS_OPERATIONS.has(input.operation))
            ) {
              const held = holdForShownChat({
                chats,
                registry,
                thread: installThread,
                isShown: () => isVisible(request.threadId),
                timeoutMs: request.timeoutMs,
                connection: atom,
                connectionId,
                signal: closed.signal,
              });
              // A request that gave up is refused below as hidden, even if the chat is back.
              if (held) {
                const editing =
                  input.operation === "updateElements" ||
                  input.operation === "setBackground" ||
                  input.operation === "cadEdit";
                if (editing) scene = chats.whenLeft(installThread)?.scene;
                gaveUp = !(await held) || (editing && !scene);
              }
              if (disposed) return;
            }
            const visibleThread = allowed && onScreen();
            if (
              visibleThread &&
              (input.operation === "liveContext"
                ? input.commit
                : input.operation === undefined && peekWorkspaceAppView()?.appId !== input.app)
            )
              cancelWorkspaceAppRouting();
            if (!allowed && input.operation === "appControl" && input.action === "publish") {
              response = {
                status: "unavailable",
                publishBlockReason: "restricted_chat",
                message:
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- Private tool result for the agent.
                  "This chat cannot publish mods. Open the app's own chat and choose Publish mod in History.",
              };
            } else if (!allowed) {
              response = {
                status: "unavailable",
                message: m(msg("The pane request was invalid.")),
              };
            } else if (tagged) {
              response = await runCanvasPost(input, currentPost, onScreen);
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
              response = await captureVisibleApp(onScreen);
            } else if (input.operation === "createContent") {
              response = await createVisibleContent(
                input,
                request.threadId,
                environmentId,
                onScreen,
              );
            } else if (input.operation === "setAppSetting") {
              response = {
                applied: await setVisibleAppSetting(installThread, input, onScreen),
              };
            } else if (input.operation === "prepareSource") {
              response = await prepareAttachedSource(
                { environmentId, threadId: ThreadId.make(request.threadId) },
                input,
                onScreen,
              );
            } else if (input.operation === "applySource") {
              response = await applyVisibleSource(installThread, input, (owner) => {
                if (!onScreen()) return false;
                const projection = registry.get(
                  environmentThreadDetails.quietThreadAtom(installThread),
                )?.projection;
                const latest = projection?.messages.findLast((message) => message.role === "user");
                if (!projection || latest?.id !== input.messageId) return false;
                if (owner === input.messageId) return true;
                const run = projection.runs.findLast((candidate) => candidate.id === input.runId);
                return (
                  !!run &&
                  latest.runId === run.id &&
                  runUserMessageIds(run, projection.messages).includes(owner)
                );
              });
            } else if (input.operation === "readSelection") {
              response = readSelectedChart(request.threadId);
            } else if (input.operation === "editSelection") {
              response = await editVisibleSelection(input, onScreen);
            } else if (input.operation === "updateElements") {
              response = await updateVisibleScene(input, onScreen);
            } else if (input.operation === "cadEdit") {
              response = await editVisibleModel(input, onScreen);
            } else if (input.operation === "setBackground") {
              response = await setVisibleBackground(input, onScreen);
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
                requestMentionedMod(input, lastUser, onScreen, getMod, previous, () =>
                  matchesInstallRun(installThread, input.installRunId),
                ) ??
                appControl(input, {
                  threadId: request.threadId,
                  threadKey: scopedThreadKey(installThread),
                  current: () =>
                    !disposed &&
                    !!input.runId &&
                    !!input.messageId &&
                    readThreadShell(installThread)?.runtime?.activeRunId === input.runId &&
                    lastUser()?.id === input.messageId,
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
              response = await acquireAppForMessage(installThread, input, onScreen, () =>
                registry
                  .get(environmentThreadDetails.quietThreadAtom(installThread))
                  ?.projection.messages.findLast((message) => message.role === "user"),
              );
              if (input.action === "get" && hasQueuedInstall(installThread))
                response = { ...response, morePending: true };
            } else if (input.operation === "openRecentApp") {
              response =
                isVisible(request.threadId) && environmentId
                  ? await reopenRecentApp(input, environmentId, router, onScreen)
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
                      onScreen,
                      router,
                    )
                  : isVisible(request.threadId)
                    ? await manageApp({
                        ...input,
                        onScreen,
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
            } else if (input.operation === "searchGithubApps") {
              // Consent is a visible choice in the originating chat; anywhere else nothing is sent.
              response = isVisible(request.threadId)
                ? await new Promise<typeof AppGithubSearchAnswer.Type>((settle) => {
                    cancelGithubSearch?.();
                    const controller = new AbortController();
                    const answer = (result: typeof AppGithubSearchAnswer.Type) => {
                      if (controller.signal.aborted && result.status === "approved") return;
                      cancelGithubSearch = undefined;
                      settle(result);
                      setGithubSearch((current) =>
                        current?.controller === controller ? null : current,
                      );
                    };
                    // Leaving the chat or a newer request declines this one: it never authorizes.
                    controller.signal.addEventListener(
                      "abort",
                      () => answer({ status: "declined" }),
                      { once: true },
                    );
                    cancelGithubSearch = () => controller.abort();
                    setGithubSearch({
                      requestId: request.requestId,
                      environmentId,
                      threadId: request.threadId,
                      suggested: input.terms,
                      controller,
                      answer,
                    });
                  })
                : { status: "unavailable" };
            } else if (input.operation === "importModLink") {
              // The dialog is the review. It asks again before anything runs.
              response = isVisible(request.threadId)
                ? (setModImport({
                    requestId: request.requestId,
                    environmentId,
                    threadId: request.threadId,
                    link: input.link,
                  }),
                  { status: "opened" })
                : { status: "unavailable" };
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
                        settle({
                          status: "failed",
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- Private tool result for the agent.
                          detail: "The import dialog was closed or replaced.",
                        });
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
              response = await readVisibleScene(onScreen);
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
      closed.abort();
      cancelImport?.();
      cancelGithubSearch?.();
      unsubscribe();
      stopSync();
      sync.dispose();
      stopAccountChanges();
      stopPreferences();
    };
  }, [registry, environmentId, router, chats]);
  const searching =
    githubSearch &&
    githubSearch.environmentId === environmentId &&
    githubSearch.threadId === visibleThreadId &&
    !githubSearch.controller.signal.aborted;
  return (
    <>
      {searching ? (
        <GithubSearchConsent
          key={githubSearch.requestId}
          suggested={githubSearch.suggested}
          onAnswer={githubSearch.answer}
        />
      ) : null}
      {modImport &&
      modImport.environmentId === environmentId &&
      modImport.threadId === visibleThreadId ? (
        <ModImportDialog
          key={modImport.requestId}
          initialUrl={modImport.link}
          close={() => setModImport((current) => (current === modImport ? null : current))}
        />
      ) : null}
      {githubImport &&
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
      ) : null}
    </>
  );
}
