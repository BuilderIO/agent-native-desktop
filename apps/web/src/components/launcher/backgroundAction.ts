import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type DesktopAppActivationPlatform } from "@t3tools/contracts/desktopAppActivation";
import { type AppManageRequest, type AppManageResult } from "@t3tools/contracts/agentNativeApps";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  writeLocalStorageValue,
  useLocalStorage,
} from "~/hooks/useLocalStorage";
import { exploringWithoutAI } from "~/lib/appLauncher";
import { modContext } from "~/lib/appViewContext";
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, resolveAppChatThread } from "~/state/entities";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { modJobGateway } from "./modJobGateway";
import type { useAdaptationHost } from "./useAdaptationHost";
import { threadSelection } from "~/launcherThreadTabs";
import { preferredAppChoice, startSourceAgent } from "./sourceAgent";

type Result = typeof AppManageResult.Type;
type Target = {
  appId: string;
  action: "update" | "uninstall" | "restore";
  modId?: string | undefined;
};
type Request = Target & {
  title: string;
  execute: (signal: AbortSignal) => Promise<Result>;
  onThread?: (ref: ScopedThreadRef) => void;
  retryable?: boolean;
  signal?: AbortSignal;
  github?: {
    host: ReturnType<typeof useAdaptationHost>;
    platform: DesktopAppActivationPlatform;
    workspace: string;
  };
};
const unavailable: Result = {
  status: "unavailable",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Scoped MCP result for the agent.
  message: "No matching active request. Check the installed app before continuing.",
};
const failed: Result = {
  status: "failed",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Scoped MCP result for the agent.
  message: "The action could not be verified. Inspect the app before trying again.",
};
const held: Result = {
  status: "busy",
  message:
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Scoped MCP result for the agent.
    "An install for this app is waiting for the person to answer a request in its own chat. Nothing changed. Ask them to answer it there, then update again.",
};
const record = Schema.NullOr(
  Schema.Struct({
    threadId: ThreadId,
    messageId: Schema.optionalKey(MessageId),
    status: Schema.Literals(["started", "ok", "declined", "busy", "unavailable", "failed"]),
  }),
);
function key(target: Target, environmentId = readPrimaryEnvironmentId()) {
  return (
    "agent-native:action:" +
    JSON.stringify([environmentId, target.appId, target.action, target.modId])
  );
}
function saved(target: Target) {
  return readLocalStorageValue(key(target), null, record);
}
export function useBackgroundAction(target: Target) {
  const [prior] = useLocalStorage(key(target), null, record);
  if (!prior) return null;
  // A saved chat can outlive both the request and the launcher process.
  const environmentId = readPrimaryEnvironmentId();
  const ref = environmentId ? ({ environmentId, threadId: prior.threadId } as const) : undefined;
  const activeThread = ref && active.has(scopedThreadKey(ref)) ? ref : undefined;
  const running = prior.status === "started" && !!activeThread;
  return { ...prior, running, activeThread };
}
export function hasBackgroundAction(target: Target) {
  return !!saved(target);
}

const opening = new Map<string, Promise<boolean>>();
export function openBackgroundAction(target: Target, router: AnyRouter) {
  const scope = key(target);
  const existing = opening.get(scope);
  if (existing) return existing;
  const task = revealAction(target, router)
    .catch(() => false)
    .finally(() => opening.delete(scope));
  opening.set(scope, task);
  return task;
}

async function revealAction(target: Target, router: AnyRouter) {
  const environmentId = readPrimaryEnvironmentId();
  const prior = saved(target);
  if (!environmentId || !prior) return false;
  const ref = { environmentId, threadId: prior.threadId };
  const location = router.state?.location;
  const selected = threadSelection.current;
  const current = (threadId = ref.threadId) =>
    readPrimaryEnvironmentId() === environmentId &&
    router.state?.location === location &&
    threadSelection.current === selected &&
    saved(target)?.threadId === threadId;
  const { openModChat } = await import("./modAppChat");
  if (!current()) return false;
  const shell = await resolveAppChatThread(ref);
  if (shell === undefined || !current()) return false;
  if (isLiveAppChat(shell)) {
    await openModChat(router, ref);
    return true;
  }
  if (exploringWithoutAI() || globalThis.navigator?.onLine === false) return false;
  const title = target.action + " " + target.appId;
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  const modelSelection = config && preferredAppChoice(config)?.selection;
  if (!modelSelection) return false;
  const replacement = await modJobGateway.createThread(title, null, {
    environmentId,
    modelSelection,
    signal: new AbortController().signal,
  });
  if (replacement?.environmentId !== environmentId || !current()) return false;
  const next = { environmentId, threadId: ThreadId.make(replacement.threadId) };
  const messageId = newMessageId();
  writeLocalStorageValue(
    key(target, environmentId),
    { ...prior, threadId: next.threadId, messageId },
    null,
    record,
  );
  await modJobGateway.sendTurn(
    next,
    "Previous conversation unavailable. Requested " +
      title +
      (target.modId ? " (" + target.modId + ")" : "") +
      ". Last recorded step: " +
      prior.status +
      (prior.status === "started"
        ? ". The previous run was interrupted before verification."
        : prior.status === "declined"
          ? ". Permission was declined."
          : prior.status === "failed"
            ? ". The requested change was not verified."
            : ". The original conversation cannot be opened.") +
      " Inspect the installed state and explain the next safe action. Do not repeat or change anything.",
    undefined,
    { messageId, modelSelection, diagnostic: true },
  );
  if (!current(next.threadId)) return false;
  await openModChat(router, next);
  return true;
}

/** The install chat for this app that can't go on until the person answers it. */
async function waitingInstall(appId: string) {
  const { pendingInstallThread } = await import("./installSession");
  const ref = pendingInstallThread(appId);
  const shell = ref && readThreadShell(ref);
  return isLiveAppChat(shell) && (shell.hasPendingApprovals || shell.hasPendingUserInput)
    ? ref
    : undefined;
}

export async function openWaitingInstall(router: AnyRouter, appId: string) {
  const ref = await waitingInstall(appId);
  if (!ref) return false;
  const { openModChat } = await import("./modAppChat");
  await openModChat(router, ref);
  return true;
}

// Switching the whole app would only fail once it reaches the waiting install.
async function heldByInstall({ appId, action, modId }: Target) {
  return (
    appId !== "t3" &&
    action !== "uninstall" &&
    (!modId || modId === "source-edition") &&
    !!(await waitingInstall(appId))
  );
}

type Handler = (
  app: string,
  modId: string,
  thread: ScopedThreadRef,
  signal: AbortSignal,
) => Promise<Result>;
let updateMod: Handler | undefined;
export function registerReviewedModUpdate(handler: Handler) {
  updateMod = handler;
}

// Only the locator survives a restart. Never restore permission to mutate from local storage.
const active = new Map<string, { target: Request; claim: () => Promise<Result> }>();
export function permitsBackgroundTool(
  thread: ScopedThreadRef,
  input: { operation?: string | undefined; target?: unknown; app?: unknown; action?: unknown },
) {
  const item = active.get(scopedThreadKey(thread));
  if (!item) return true;
  if (input.operation === "manageApp") return input.target === "installed";
  if (input.operation === "verifyImport") return !!item.target.github;
  return (
    input.operation === "appControl" &&
    input.app === item.target.appId &&
    (input.action === "state" || input.action === "listMods")
  );
}

function latestRun(thread: ScopedThreadRef) {
  return appAtomRegistry
    .get(environmentThreadDetails.quietThreadAtom(thread))
    ?.projection.runs.at(-1);
}

function liveActionRun(thread: ScopedThreadRef) {
  const shell = readThreadShell(thread);
  const run = latestRun(thread);
  if (
    !run ||
    !["running", "waiting"].includes(run.status) ||
    !isLiveAppChat(shell) ||
    shell.source.latestRunStopRequested ||
    globalThis.navigator?.onLine === false ||
    exploringWithoutAI() ||
    readPrimaryEnvironmentId() !== thread.environmentId
  )
    return;
  return run;
}

const pending = new Map<string, Promise<Result>>();
export async function manageInstalledApp(
  thread: ScopedThreadRef,
  input: typeof AppManageRequest.Type,
  visible: () => boolean,
  router?: AnyRouter,
): Promise<Result> {
  if (
    !input.app ||
    input.target !== "installed" ||
    thread.environmentId !== readPrimaryEnvironmentId()
  )
    return unavailable;
  const item = active.get(scopedThreadKey(thread));
  if (item) {
    if (
      item.target.appId !== input.app ||
      item.target.action !== input.action ||
      item.target.modId !== input.modId
    )
      return unavailable;
    return item.claim();
  }
  if (!visible()) return unavailable;
  if (input.action === "uninstall" || input.action === "restore" || input.action === "update") {
    const prior = saved({ action: input.action, appId: input.app, modId: input.modId });
    if (prior?.threadId === thread.threadId) {
      const latest = latestRun(thread);
      if (!latest || !prior.messageId || latest.userMessageId === prior.messageId)
        return unavailable;
    }
  }
  if (
    (input.action === "update" || input.action === "restore") &&
    (await heldByInstall({ appId: input.app, action: input.action, modId: input.modId }))
  ) {
    if (router && visible()) await openWaitingInstall(router, input.app);
    return held;
  }
  const signal = new AbortController().signal;
  if (input.modId)
    return input.action === "update" && updateMod
      ? updateMod(input.app, input.modId, thread, signal)
      : unavailable;
  const runId = input.action === "uninstall" ? liveActionRun(thread)?.id : undefined;
  const currentChat = () => !!runId && visible() && liveActionRun(thread)?.id === runId;
  const { installedAction } = await import("./installedAction");
  return installedAction(input.app, input.action, signal, thread, currentChat);
}

async function dispatch(
  request: Request,
  environmentId: ScopedThreadRef["environmentId"],
): Promise<Result> {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (
    !config ||
    exploringWithoutAI() ||
    request.signal?.aborted ||
    globalThis.navigator?.onLine === false
  )
    return unavailable;
  if (await heldByInstall(request)) return held;
  const selected = preferredAppChoice(config);
  if (!selected) return unavailable;
  const modelSelection = selected.selection;
  const controller = new AbortController();
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  const input = {
    target: "installed",
    action: request.action,
    app: request.appId,
    modId: request.modId,
  };
  const context = modContext(
    request.title,
    [
      "First use agent_native_manage_app " + JSON.stringify(input) + ". Search if deferred.",
      request.github
        ? "After staging, rebuild only this app in its managed workspace and verify it. Preserve the saved copy and edits. Leave activation to the owner. Never publish."
        : "Work only on this request. Preserve edits and data. No publishing, other apps, shell, or focus changes.",
      "Check the receipt. On failure inspect this app with app_get_state and resolve recoverable problems before asking for help.",
      request.retryable === false
        ? "Do not repeat this action."
        : "Retry once only after resolving a failure.",
      "Stop on decline, busy or unavailable. Report success only for a verified result. Keep it brief.",
    ].join(" "),
  );
  const messageId = newMessageId();
  let thread: ScopedThreadRef | undefined;
  const save = (status: NonNullable<typeof record.Type>["status"]) => {
    if (thread)
      writeLocalStorageValue(
        key(request, environmentId),
        { threadId: thread.threadId, messageId, status },
        null,
        record,
      );
  };
  let unsubscribe: (() => void) | undefined;
  function bind(ref: ScopedThreadRef) {
    if (
      signal.aborted ||
      ref.environmentId !== environmentId ||
      readPrimaryEnvironmentId() !== environmentId
    )
      return false;
    thread = ref;
    unsubscribe = appAtomRegistry.subscribe(
      environmentThreadShells.quietThreadShellAtom(ref),
      (shell) => {
        if (shell && (!isLiveAppChat(shell) || shell.source.latestRunStopRequested))
          controller.abort();
      },
    );
    active.set(scopedThreadKey(ref), { target: request, claim });
    save("started");
    request.onThread?.(ref);
    return true;
  }
  let receipt: Result | undefined;
  let running: Promise<Result> | undefined;
  let attempts = 0;
  const stopped = Promise.withResolvers<void>();
  let ended: Promise<unknown> | undefined;
  async function finish() {
    unsubscribe?.();
    if (thread) active.delete(scopedThreadKey(thread));
    controller.abort();
    await running;
    if (!receipt) save("failed");
  }
  function claim(): Promise<Result> {
    if (!thread) return Promise.resolve(unavailable);
    if (signal.aborted || liveActionRun(thread)?.userMessageId !== messageId)
      return Promise.resolve(unavailable);
    if (running) return running;
    if (receipt && (receipt.status !== "failed" || request.retryable === false || attempts >= 2))
      return Promise.resolve(receipt);
    if (attempts > 0) save("started");
    attempts++;
    running = Promise.resolve()
      .then(async () => {
        if (await heldByInstall(request)) return held;
        return signal.aborted ? unavailable : request.execute(signal);
      })
      .catch(() => failed)
      .then((result) => {
        receipt = result;
        save(result.status);
        running = undefined;
        if (result === held) stopped.resolve();
        return result;
      });
    return running;
  }
  try {
    const text = request.title + " " + formatComposerContextReference(context);
    const records = { version: 1 as const, records: [context] };
    if (request.github) {
      const { host, workspace, platform } = request.github;
      await startSourceAgent(
        host,
        platform,
        selected,
        workspace,
        text,
        request.title,
        () => {},
        {
          context: records,
          messageId,
          claim: async (ref) => bind(ref),
        },
        signal,
      );
    } else {
      const created = await modJobGateway.createThread(request.title, null, {
        environmentId,
        modelSelection,
        signal,
      });
      if (
        !created ||
        created.environmentId !== environmentId ||
        !bind({ environmentId, threadId: ThreadId.make(created.threadId) }) ||
        !thread
      )
        return unavailable;
      await modJobGateway.sendTurn(thread, text, records, { messageId, modelSelection });
    }
    if (!thread) return unavailable;
    const atom = environmentThreadDetails.quietThreadAtom(thread);
    ended = waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      signal,
      timeoutMs: 30 * 60_000,
      predicate: (detail) => {
        const runs = detail?.projection.runs;
        const run = runs?.find((r) => r.userMessageId === messageId);
        return (
          !!run &&
          (run !== runs?.at(-1) ||
            !!run.queueHeld ||
            ["completed", "cancelled", "interrupted", "rolled_back", "failed"].includes(run.status))
        );
      },
    });
    await Promise.race([ended, stopped.promise]);
  } catch {
    // A lost provider connection cannot undo a completed and verified tool receipt.
    if (!receipt && !running) return failed;
  } finally {
    // The person has to answer first, so return now. The chat stays limited to this app until its run ends.
    if (receipt === held && ended) void ended.catch(() => {}).then(finish);
    else await finish();
  }
  return receipt ?? failed;
}

export function runBackgroundAction(request: Request): Promise<Result> {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId) return Promise.resolve(unavailable);
  const scope = key(request, environmentId);
  const existing = pending.get(scope);
  if (existing) return existing;
  const task = dispatch(request, environmentId)
    .catch(() => failed)
    .finally(() => pending.delete(scope));
  pending.set(scope, task);
  return task;
}
