import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  ThreadId,
  type AppManageRequest,
  type AppManageResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { exploringWithoutAI } from "~/lib/appLauncher";
import { modContext } from "~/lib/appViewContext";
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { modJobGateway } from "./modJobGateway";
import { choices } from "./sourceAgent";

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
const record = Schema.NullOr(
  Schema.Struct({
    threadId: ThreadId,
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
export function hasBackgroundAction(target: Target) {
  return !!saved(target);
}

export async function openBackgroundAction(target: Target, router: AnyRouter) {
  const environmentId = readPrimaryEnvironmentId();
  const prior = saved(target);
  if (!environmentId || !prior) return false;
  const ref = { environmentId, threadId: prior.threadId };
  const { openModChat } = await import("./modAppChat");
  if (readPrimaryEnvironmentId() !== environmentId) return false;
  const shell = readThreadShell(ref);
  // A missing shell may simply be reconnecting, or outside the current Recent page.
  if (!shell?.deletedAt) {
    await openModChat(router, ref);
    return true;
  }
  if (exploringWithoutAI()) return false;
  const title = target.action + " " + target.appId;
  const replacement = await modJobGateway.createThread(title, null);
  if (replacement?.environmentId !== environmentId || environmentId !== readPrimaryEnvironmentId())
    return false;
  const next = { environmentId, threadId: ThreadId.make(replacement.threadId) };
  await modJobGateway.sendTurn(
    next,
    "Previous conversation unavailable. Requested " +
      title +
      (target.modId ? " (" + target.modId + ")" : "") +
      ". Last recorded step: " +
      prior.status +
      ". Inspect the installed state and explain the next safe action. Do not repeat or change anything.",
  );
  writeLocalStorageValue(
    key(target, environmentId),
    { ...prior, threadId: next.threadId },
    null,
    record,
  );
  await openModChat(router, next);
  return true;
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
const active = new Map<string, { target: Target; claim: () => Promise<Result> }>();
const pending = new Map<string, Promise<Result>>();
export async function manageInstalledApp(
  thread: ScopedThreadRef,
  input: typeof AppManageRequest.Type,
  visible: boolean,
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
  if (!visible || input.action !== "update" || !input.modId || !updateMod) return unavailable;
  return updateMod(input.app, input.modId, thread, new AbortController().signal);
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
  const available = choices(config, "app");
  const preferred = config.settings.defaultModelSelection?.instanceId;
  const modelSelection = (
    available.find((c) => c.selection.instanceId === preferred) ??
    (available.length === 1 ? available[0] : undefined)
  )?.selection;
  if (!modelSelection) return unavailable;
  const controller = new AbortController();
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  const created = await modJobGateway.createThread(request.title, null, {
    environmentId,
    modelSelection,
    signal,
  });
  if (
    !created ||
    created.environmentId !== environmentId ||
    readPrimaryEnvironmentId() !== environmentId ||
    signal.aborted
  )
    return unavailable;
  const thread = { environmentId, threadId: ThreadId.make(created.threadId) };
  const id = scopedThreadKey(thread);
  const save = (status: NonNullable<typeof record.Type>["status"]) =>
    writeLocalStorageValue(
      key(request, environmentId),
      { threadId: thread.threadId, status },
      null,
      record,
    );
  save("started");
  request.onThread?.(thread);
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
      "Work only on this request. Preserve edits and data. No publishing, other apps, shell, or focus changes.",
      "Check the tool receipt. Resolve recoverable problems with scoped app tools before asking for help.",
      request.retryable === false
        ? "Do not repeat this action."
        : "Retry once only after resolving a failure.",
      "Stop on decline, busy or unavailable. Report success only for a verified result. Keep it brief.",
    ].join(" "),
  );
  const messageId = newMessageId();
  const atom = environmentThreadDetails.quietThreadAtom(thread);
  let receipt: Result | undefined;
  let running: Promise<Result> | undefined;
  let attempts = 0;
  function claim(): Promise<Result> {
    const shell = readThreadShell(thread);
    const latest = appAtomRegistry.get(atom)?.projection.runs.at(-1);
    if (
      signal.aborted ||
      shell?.archivedAt ||
      shell?.deletedAt ||
      shell?.source.latestRunStopRequested ||
      latest?.userMessageId !== messageId ||
      !["running", "waiting"].includes(latest.status) ||
      exploringWithoutAI() ||
      readPrimaryEnvironmentId() !== environmentId
    )
      return Promise.resolve(unavailable);
    if (running) return running;
    if (receipt && (receipt.status !== "failed" || request.retryable === false || attempts >= 2))
      return Promise.resolve(receipt);
    attempts++;
    running = Promise.resolve()
      .then(() => request.execute(signal))
      .catch(() => failed)
      .then((result) => {
        receipt = result;
        save(result.status);
        running = undefined;
        return result;
      });
    return running;
  }
  active.set(id, { target: request, claim });
  try {
    await modJobGateway.sendTurn(
      thread,
      request.title + " " + formatComposerContextReference(context),
      { version: 1, records: [context] },
      { messageId, modelSelection },
    );
    await waitForAtomValue({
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
  } finally {
    active.delete(id);
    controller.abort();
    await running;
  }
  if (!receipt) save("failed");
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
