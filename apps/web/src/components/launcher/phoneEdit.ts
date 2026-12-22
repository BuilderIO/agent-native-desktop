import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  CommandId,
  EditPhoneApp,
  MessageId,
  ThreadId,
  type DesktopHandoffErrorReason,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { readAppLaunch, rememberAppLaunch } from "~/appChatStore";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { exploringWithoutAI } from "~/lib/appLauncher";
import { appViewContextForSend } from "~/lib/appViewContext";
import { newMessageId, randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, readThreadShells, waitForThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { editors, isAppInstalled } from "./library";
import { modJobGateway } from "./modJobGateway";
import { editorSourceBusy } from "./prepareAttachedSource";
import { choices, preferredAppChoice } from "./sourceAgent";
import { sourceEditor } from "./editorFeatureRequest";
import { hasSource, source } from "./sourceClient";
import { clearBackgroundSourceThread, registerBackgroundSourceThread } from "./sourceTurn";

const PhoneEditPayload = Schema.Struct({
  ...EditPhoneApp.fields,
  setupApprovalToken: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
});
const isRequest = Schema.is(Schema.Struct({ input: PhoneEditPayload, deadline: Schema.Number }));

export type PhoneEditResult =
  | { readonly threadId: string; readonly messageId?: string }
  | { readonly errorReason: DesktopHandoffErrorReason; readonly errorDetail: string };

const REQUEST_CACHE_KEY = "agent-native:phone-edit-requests:v2";
const REQUEST_CACHE_MAX = 64;

interface CachedRequest {
  readonly appId: string;
  readonly version: string;
  readonly prompt: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly commandId: string;
  readonly status: "dispatching" | "sent";
}

// Persisted locator only (conveys no authority): resolves duplicate sends after a dropped connection
// or lost acknowledgement by preserving the thread, message, and command IDs across retries.
const requestLedger = new Map<string, CachedRequest>();
const inFlightRequests = new Map<string, Promise<PhoneEditResult>>();
// Serialize edits per app checkout so separate apps edit concurrently without blocking each other.
const appQueues = new Map<string, Promise<unknown>>();
let loadedCache = false;

function persistRequestLedger() {
  try {
    globalThis.localStorage?.setItem(
      REQUEST_CACHE_KEY,
      JSON.stringify(Object.fromEntries(requestLedger)),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

function loadRequestCache() {
  if (loadedCache) return;
  loadedCache = true;
  try {
    const raw = globalThis.localStorage?.getItem(REQUEST_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CachedRequest>;
    if (!parsed || typeof parsed !== "object") return;
    for (const [id, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry.appId === "string" &&
        typeof entry.version === "string" &&
        typeof entry.prompt === "string" &&
        typeof entry.threadId === "string" &&
        typeof entry.messageId === "string" &&
        typeof entry.commandId === "string" &&
        (entry.status === "dispatching" || entry.status === "sent")
      ) {
        requestLedger.set(id, entry);
      }
    }
  } catch {
    // Ignore unreadable cache; in-memory dedup still works for this session.
  }
}

function saveRequestCache(requestId: string, entry: CachedRequest) {
  requestLedger.set(requestId, entry);
  while (requestLedger.size > REQUEST_CACHE_MAX) {
    const oldest = requestLedger.keys().next().value;
    if (!oldest) break;
    requestLedger.delete(oldest);
  }
  persistRequestLedger();
}

export function resetPhoneEditLedgerForTests() {
  requestLedger.clear();
  inFlightRequests.clear();
  appQueues.clear();
  loadedCache = true;
}

export interface PhoneEditDeps {
  readonly now: () => number;
  readonly getLocalEnvironmentId: () => EnvironmentId | null;
  readonly getPrimaryEnvironmentId: () => EnvironmentId | null;
  readonly waitForLocalEnvironment: (timeoutMs: number) => Promise<EnvironmentId | null>;
  readonly getServerConfig: (
    environmentId: EnvironmentId,
  ) => ReturnType<typeof environmentServerConfigsAtom.read> extends ReadonlyMap<unknown, infer V>
    ? V | undefined
    : never;
  readonly waitForServerConfig: (environmentId: EnvironmentId, timeoutMs: number) => Promise<void>;
  readonly isExploringWithoutAI: () => boolean;
  readonly readShell: typeof readThreadShell;
  readonly readShells: typeof readThreadShells;
  readonly waitForShell: typeof waitForThreadShell;
  readonly readLaunch: typeof readAppLaunch;
  readonly rememberLaunch: typeof rememberAppLaunch;
  readonly isAppInstalled: (id: string) => boolean;
  readonly findSourceEditor: typeof sourceEditor;
  readonly isEditorBusy: typeof editorSourceBusy;
  readonly resolveModelChoice: (
    config: NonNullable<ReturnType<PhoneEditDeps["getServerConfig"]>>,
    shell: ReturnType<typeof readThreadShell>,
  ) =>
    | {
        readonly status: "ready";
        readonly selection: NonNullable<ReturnType<typeof preferredAppChoice>>["selection"];
      }
    | { readonly status: "sign_in" | "choose_account" };
  readonly hasThreadMessage: (ref: ScopedThreadRef, messageId: string) => boolean;
  readonly createThread: typeof modJobGateway.createThread;
  readonly sendTurn: typeof modJobGateway.sendTurn;
  readonly registerBackground: typeof registerBackgroundSourceThread;
  readonly clearBackground: typeof clearBackgroundSourceThread;
  readonly clearSetupApproval: (token: string) => void;
  readonly watchSetupCancellation: (ref: ScopedThreadRef, messageId: string, token: string) => void;
  readonly buildAppViewContext: typeof appViewContextForSend;
  readonly createMessageId: typeof newMessageId;
  readonly createCommandId: () => CommandId;
}

const defaultDeps: PhoneEditDeps = {
  now: () => Date.now(),
  getLocalEnvironmentId: () => appAtomRegistry.get(localEnvironmentIdAtom),
  getPrimaryEnvironmentId: () => readPrimaryEnvironmentId(),
  waitForLocalEnvironment: async (timeoutMs) => {
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: localEnvironmentIdAtom,
      predicate: (value) => value !== null,
      timeoutMs,
    }).catch(() => undefined);
    return appAtomRegistry.get(localEnvironmentIdAtom);
  },
  getServerConfig: (environmentId) =>
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId),
  waitForServerConfig: async (environmentId, timeoutMs) => {
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentServerConfigsAtom,
      predicate: (configs) => configs.has(environmentId),
      timeoutMs,
    }).catch(() => undefined);
  },
  isExploringWithoutAI: () => exploringWithoutAI(),
  readShell: readThreadShell,
  readShells: readThreadShells,
  waitForShell: waitForThreadShell,
  readLaunch: readAppLaunch,
  rememberLaunch: rememberAppLaunch,
  isAppInstalled: (id) => {
    const app = editors.find((candidate) => candidate.id === id);
    return !app || isAppInstalled(app.id);
  },
  findSourceEditor: sourceEditor,
  isEditorBusy: editorSourceBusy,
  resolveModelChoice: (config, shell) => {
    const projectId = shell?.projectId ?? null;
    // Honor the app/project selection only. Never silently fall through to another account/provider.
    const selected = preferredAppChoice(config, {
      ...(shell?.modelSelection.instanceId ? { instanceId: shell.modelSelection.instanceId } : {}),
      projectId,
    });
    if (selected) return { status: "ready", selection: selected.selection };
    const available = choices(config, "app", projectId);
    return { status: available.length > 0 ? "choose_account" : "sign_in" };
  },
  hasThreadMessage: (ref, messageId) => {
    const detail = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref));
    if (!detail) return false;
    return (
      detail.projection.messages.some((message) => message.id === messageId) ||
      detail.projection.runs.some((run) => run.userMessageId === messageId)
    );
  },
  createThread: (title, origin, install) => modJobGateway.createThread(title, origin, install),
  sendTurn: (thread, text, context, install) =>
    modJobGateway.sendTurn(thread, text, context, install),
  registerBackground: registerBackgroundSourceThread,
  clearBackground: clearBackgroundSourceThread,
  clearSetupApproval: (token) => {
    if (!hasSource) return;
    void source({ action: "clearPhoneSetupApproval", setupApprovalToken: token }).catch(
      () => undefined,
    );
  },
  watchSetupCancellation: (ref, messageId, token) => {
    const key = scopedThreadKey(ref);
    let sawActive = false;
    let settled = false;
    const stop = () => {
      if (settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timeout);
    };
    const unsubscribe = appAtomRegistry.subscribe(
      environmentThreadDetails.quietThreadAtom(ref),
      (detail) => {
        const shell = readThreadShell(ref);
        const run = detail?.projection.runs.find(
          (candidate) => candidate.userMessageId === messageId,
        );
        if (run || threadRuntimeIsActive(shell?.runtime) || shell?.source.activeRunId) {
          sawActive = true;
        }
        const terminal =
          shell?.source.latestRunStopRequested === true ||
          run?.status === "cancelled" ||
          run?.status === "failed" ||
          run?.status === "completed" ||
          (sawActive && !threadRuntimeIsActive(shell?.runtime) && !shell?.source.activeRunId);
        if (terminal) {
          stop();
          clearBackgroundSourceThread(key, messageId);
          if (hasSource) {
            void source({ action: "clearPhoneSetupApproval", setupApprovalToken: token }).catch(
              () => undefined,
            );
          }
        }
      },
    );
    const timeout = setTimeout(() => {
      stop();
      if (hasSource) {
        void source({ action: "clearPhoneSetupApproval", setupApprovalToken: token }).catch(
          () => undefined,
        );
      }
    }, 5 * 60_000);
  },
  buildAppViewContext: appViewContextForSend,
  createMessageId: newMessageId,
  createCommandId: () => CommandId.make(randomUUID()),
};

function findReusableAppThread(
  deps: PhoneEditDeps,
  environmentId: EnvironmentId,
  appId: string,
  requestedThreadId?: string,
): ScopedThreadRef | null {
  if (requestedThreadId) {
    const ref: ScopedThreadRef = { environmentId, threadId: ThreadId.make(requestedThreadId) };
    const shell = deps.readShell(ref);
    const key = scopedThreadKey(ref);
    const launch = deps.readLaunch(key);
    if (
      shell &&
      isLiveAppChat(shell) &&
      !shell.worktreePath &&
      !shell.linkOrigin &&
      !shell.delegatedFrom &&
      launch &&
      "editor" in launch &&
      launch.editor === appId
    ) {
      return ref;
    }
  }
  let latest: { ref: ScopedThreadRef; updatedAt: number } | null = null;
  for (const shell of deps.readShells()) {
    if (
      shell.environmentId !== environmentId ||
      !isLiveAppChat(shell) ||
      shell.worktreePath ||
      shell.linkOrigin ||
      shell.delegatedFrom ||
      shell.interactionMode !== "default" ||
      (shell.runtimeMode !== "auto" && shell.runtimeMode !== "full-access")
    )
      continue;
    const ref: ScopedThreadRef = { environmentId, threadId: shell.id };
    const launch = deps.readLaunch(scopedThreadKey(ref));
    if (!launch || !("editor" in launch) || launch.editor !== appId) continue;
    const updatedAt = Date.parse(shell.lastVisitedAt ?? shell.updatedAt) || 0;
    if (!latest || updatedAt > latest.updatedAt) latest = { ref, updatedAt };
  }
  return latest?.ref ?? null;
}

async function runSerializedForApp<T>(appId: string, work: () => Promise<T>): Promise<T> {
  const previous = appQueues.get(appId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  appQueues.set(appId, next);
  try {
    return await next;
  } finally {
    if (appQueues.get(appId) === next) appQueues.delete(appId);
  }
}

/**
 * Only the trusted desktop shell receives this IPC. A phone supplies only a prompt and target
 * reference, never a filesystem path or model. Runs completely in the background without ever
 * changing the Mac's visible chat, tab, or window.
 */
export async function startPhoneEdit(
  _router: AnyRouter,
  request: unknown,
  overrides?: Partial<PhoneEditDeps>,
): Promise<PhoneEditResult> {
  const deps: PhoneEditDeps = overrides ? { ...defaultDeps, ...overrides } : defaultDeps;
  if (!isRequest(request)) {
    return {
      errorReason: "failed",
      errorDetail: "Invalid edit request.",
    };
  }
  loadRequestCache();
  const { input, deadline } = request;
  const setupApprovalToken = input.setupApprovalToken;
  const cleanupTokenOnError = (result: PhoneEditResult): PhoneEditResult => {
    if ("errorReason" in result && setupApprovalToken) {
      deps.clearSetupApproval(setupApprovalToken);
    }
    return result;
  };

  // Idempotency: reject requestId reuse against a different target or prompt, and resolve
  // retries of the same request to the exact same thread, message, and command IDs.
  let priorDispatch: CachedRequest | undefined;
  if (input.requestId) {
    const existing = requestLedger.get(input.requestId);
    if (existing) {
      if (
        existing.appId !== input.id ||
        existing.version !== input.version ||
        existing.prompt !== input.prompt
      ) {
        if (setupApprovalToken) deps.clearSetupApproval(setupApprovalToken);
        return {
          errorReason: "failed",
          errorDetail: "This request id belongs to another change. Try sending again.",
        };
      }
      if (existing.status === "sent") {
        if (setupApprovalToken) deps.clearSetupApproval(setupApprovalToken);
        return {
          threadId: existing.threadId,
          messageId: existing.messageId,
        };
      }
      priorDispatch = existing;
    }
    const inflight = inFlightRequests.get(input.requestId);
    if (inflight) return inflight;
  }

  const task = runSerializedForApp(input.id, async (): Promise<PhoneEditResult> => {
    let environmentId = deps.getLocalEnvironmentId();
    if (!environmentId) {
      const waitMs = Math.min(10_000, Math.max(0, deadline - deps.now()));
      if (waitMs > 0) {
        environmentId = await deps.waitForLocalEnvironment(waitMs);
      }
    }
    const editor = deps.findSourceEditor(input.id);
    const local = () =>
      deps.now() < deadline &&
      environmentId === deps.getPrimaryEnvironmentId() &&
      environmentId === deps.getLocalEnvironmentId();

    if (!environmentId || !local()) {
      return {
        errorReason: "unavailable",
        errorDetail: "Agent Native is not ready on this Mac. Open it and try again.",
      };
    }
    let config = deps.getServerConfig(environmentId);
    if (!config) {
      const waitMs = Math.min(10_000, Math.max(0, deadline - deps.now()));
      if (waitMs > 0) {
        await deps.waitForServerConfig(environmentId, waitMs);
        config = deps.getServerConfig(environmentId);
      }
    }
    if (!local()) {
      return {
        errorReason: "unavailable",
        errorDetail: "Agent Native is not ready on this Mac. Open it and try again.",
      };
    }
    if (!editor) {
      return {
        errorReason: "unsupported",
        errorDetail: "This app cannot be edited on this Mac.",
      };
    }
    if (!deps.isAppInstalled(input.id)) {
      return {
        errorReason: "not_found",
        errorDetail: `${editor.name} is not installed on this Mac.`,
      };
    }

    let ref: ScopedThreadRef | null = priorDispatch
      ? { environmentId, threadId: ThreadId.make(priorDispatch.threadId) }
      : findReusableAppThread(deps, environmentId, editor.id, input.threadId);
    if (priorDispatch && ref) {
      // Reconcile an uncertain prior dispatch with the durable thread before retrying.
      if (deps.hasThreadMessage(ref, priorDispatch.messageId)) {
        saveRequestCache(input.requestId!, { ...priorDispatch, status: "sent" });
        return { threadId: priorDispatch.threadId, messageId: priorDispatch.messageId };
      }
    }
    const existingShell = ref ? deps.readShell(ref) : null;
    const modelChoice =
      !deps.isExploringWithoutAI() && config
        ? deps.resolveModelChoice(config, existingShell)
        : ({ status: "sign_in" } as const);
    if (modelChoice.status !== "ready") {
      return {
        errorReason: "unavailable",
        errorDetail:
          modelChoice.status === "choose_account"
            ? "Choose an AI account on your Mac before editing from your phone."
            : "Sign in to an AI provider on your Mac to edit apps.",
      };
    }

    if (!ref) {
      const created = await deps
        .createThread(editor.name, null, {
          editor: editor.id,
          background: true,
          environmentId,
          modelSelection: modelChoice.selection,
        })
        .catch(() => null);
      if (!created || created.environmentId !== environmentId || !local()) {
        return {
          errorReason: "unavailable",
          errorDetail: "Could not open an edit chat on this Mac. Try again.",
        };
      }
      ref = { environmentId, threadId: ThreadId.make(created.threadId) };
    }

    if (!(await deps.waitForShell(ref)) || !local()) {
      return {
        errorReason: "unavailable",
        errorDetail: "Could not load the app chat on this Mac. Try again.",
      };
    }
    const shell = deps.readShell(ref);
    if (!shell) {
      return {
        errorReason: "unavailable",
        errorDetail: "Could not load the app chat on this Mac. Try again.",
      };
    }
    if (shell.worktreePath) {
      return {
        errorReason: "unsupported",
        errorDetail: "This chat is tied to a separate worktree. Start a new change.",
      };
    }
    if (shell.runtimeMode !== "auto" && shell.runtimeMode !== "full-access") {
      return {
        errorReason: "needs_auto_mode",
        errorDetail: "Switch Agent Native to Auto mode on your Mac to edit from your phone.",
      };
    }
    const sameThreadBusy =
      !priorDispatch &&
      (threadRuntimeIsActive(shell.runtime) ||
        Boolean(shell.source.activeRunId) ||
        shell.hasPendingApprovals ||
        shell.hasPendingUserInput);
    if (sameThreadBusy || deps.isEditorBusy(editor.id, ref)) {
      return {
        errorReason: "busy",
        errorDetail: `${editor.name} is already busy on your Mac. Wait for that turn to finish and try again.`,
      };
    }

    const key = scopedThreadKey(ref);
    const messageId = priorDispatch
      ? MessageId.make(priorDispatch.messageId)
      : deps.createMessageId();
    const commandId = priorDispatch
      ? CommandId.make(priorDispatch.commandId)
      : deps.createCommandId();
    deps.rememberLaunch(key, { editor: editor.id });
    deps.registerBackground(key, {
      appId: editor.id,
      messageId,
      expectedVersion: input.version,
      ...(setupApprovalToken ? { setupApprovalToken } : {}),
      ...(input.viewport ? { viewport: input.viewport } : {}),
    });

    const view = deps.buildAppViewContext(input.prompt, null, key, new Set(), {
      editor: { id: editor.id, name: editor.name, source: false, canPrepareSource: true },
      ...(input.viewport ? { phoneViewport: input.viewport } : {}),
    });
    if (!view) {
      deps.clearBackground(key, messageId);
      return {
        errorReason: "failed",
        errorDetail: `Could not attach ${editor.name} to this request. Try again.`,
      };
    }

    // Persist the request-to-thread/message/command binding BEFORE dispatch so a lost
    // acknowledgement or reload reconciles or retries with the exact same commandId.
    if (input.requestId) {
      saveRequestCache(input.requestId, {
        appId: input.id,
        version: input.version,
        prompt: input.prompt,
        threadId: ref.threadId,
        messageId,
        commandId,
        status: "dispatching",
      });
    }

    try {
      await deps.sendTurn(
        { environmentId, threadId: ref.threadId },
        input.prompt + "\n\n" + view.reference,
        {
          version: 1,
          records: [view.record],
          appChat: true,
        },
        {
          messageId,
          commandId,
          creationSource: "mobile",
          modelSelection: modelChoice.selection,
        },
      );
    } catch (error) {
      deps.clearBackground(key, messageId);
      return {
        errorReason: "failed",
        errorDetail:
          error instanceof Error && error.message.trim().length > 0
            ? error.message.trim()
            : "Could not start the change on this Mac. Try again.",
      };
    }

    if (input.requestId) {
      saveRequestCache(input.requestId, {
        appId: input.id,
        version: input.version,
        prompt: input.prompt,
        threadId: ref.threadId,
        messageId,
        commandId,
        status: "sent",
      });
    }
    if (setupApprovalToken) {
      deps.watchSetupCancellation(ref, messageId, setupApprovalToken);
    }
    return { threadId: ref.threadId, messageId };
  }).then(cleanupTokenOnError, (error) => {
    if (setupApprovalToken) deps.clearSetupApproval(setupApprovalToken);
    throw error;
  });

  if (input.requestId) {
    inFlightRequests.set(input.requestId, task);
    void task.finally(() => {
      if (inFlightRequests.get(input.requestId!) === task) {
        inFlightRequests.delete(input.requestId!);
      }
    });
  }
  return task;
}
