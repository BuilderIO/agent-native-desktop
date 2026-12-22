import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EditPhoneApp,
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
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, readThreadShells, waitForThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { editors, isAppInstalled } from "./library";
import { modJobGateway } from "./modJobGateway";
import { editorSourceBusy } from "./prepareAttachedSource";
import { choices, preferredAppChoice } from "./sourceAgent";
import { sourceEditor } from "./editorFeatureRequest";
import { registerBackgroundSourceThread } from "./sourceTurn";

const isRequest = Schema.is(Schema.Struct({ input: EditPhoneApp, deadline: Schema.Number }));

export type PhoneEditResult =
  | { readonly threadId: string; readonly messageId?: string }
  | { readonly errorReason: DesktopHandoffErrorReason; readonly errorDetail: string };

const REQUEST_CACHE_KEY = "agent-native:phone-edit-requests:v1";
const REQUEST_CACHE_MAX = 64;

interface CachedRequest {
  readonly appId: string;
  readonly version: string;
  readonly threadId: string;
  readonly messageId?: string;
}

// Persisted locator only (conveys no authority): resolves duplicate sends after a dropped connection.
const completedRequests = new Map<string, CachedRequest>();
const inFlightRequests = new Map<string, Promise<PhoneEditResult>>();
// Serialize edits per app checkout so separate apps edit concurrently without blocking each other.
const appQueues = new Map<string, Promise<unknown>>();
let loadedCache = false;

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
        typeof entry.threadId === "string"
      ) {
        completedRequests.set(id, entry);
      }
    }
  } catch {
    // Ignore unreadable cache; in-memory dedup still works for this session.
  }
}

function saveRequestCache(requestId: string, entry: CachedRequest) {
  completedRequests.set(requestId, entry);
  while (completedRequests.size > REQUEST_CACHE_MAX) {
    const oldest = completedRequests.keys().next().value;
    if (!oldest) break;
    completedRequests.delete(oldest);
  }
  try {
    globalThis.localStorage?.setItem(
      REQUEST_CACHE_KEY,
      JSON.stringify(Object.fromEntries(completedRequests)),
    );
  } catch {
    // Ignore storage quota errors.
  }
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
    | { readonly selection: NonNullable<ReturnType<typeof preferredAppChoice>>["selection"] }
    | undefined;
  readonly createThread: typeof modJobGateway.createThread;
  readonly sendTurn: typeof modJobGateway.sendTurn;
  readonly registerBackground: typeof registerBackgroundSourceThread;
  readonly buildAppViewContext: typeof appViewContextForSend;
  readonly createMessageId: typeof newMessageId;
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
    const available = choices(config, "app", shell?.projectId ?? null);
    return (
      preferredAppChoice(config, {
        ...(shell?.modelSelection.instanceId
          ? { instanceId: shell.modelSelection.instanceId }
          : {}),
        projectId: shell?.projectId ?? null,
      }) ??
      preferredAppChoice(config) ??
      available[0]
    );
  },
  createThread: (title, origin, install) => modJobGateway.createThread(title, origin, install),
  sendTurn: (thread, text, context, install) =>
    modJobGateway.sendTurn(thread, text, context, install),
  registerBackground: registerBackgroundSourceThread,
  buildAppViewContext: appViewContextForSend,
  createMessageId: newMessageId,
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

  // Idempotency: a dropped connection retrying with the same requestId resolves to the same chat.
  if (input.requestId) {
    const existing = completedRequests.get(input.requestId);
    if (existing && existing.appId === input.id && existing.version === input.version) {
      return {
        threadId: existing.threadId,
        ...(existing.messageId ? { messageId: existing.messageId } : {}),
      };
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

    let ref = findReusableAppThread(deps, environmentId, editor.id, input.threadId);
    const existingShell = ref ? deps.readShell(ref) : null;
    const selectedChoice = config ? deps.resolveModelChoice(config, existingShell) : undefined;
    if (deps.isExploringWithoutAI() || !selectedChoice) {
      return {
        errorReason: "unavailable",
        errorDetail: "Sign in to an AI provider on your Mac to edit apps.",
      };
    }

    if (!ref) {
      const created = await deps
        .createThread(editor.name, null, {
          editor: editor.id,
          background: true,
          environmentId,
          modelSelection: selectedChoice.selection,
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
    if (deps.isEditorBusy(editor.id, ref)) {
      return {
        errorReason: "busy",
        errorDetail: `Another change to ${editor.name} is already in progress on this Mac.`,
      };
    }

    const key = scopedThreadKey(ref);
    deps.rememberLaunch(key, { editor: editor.id });
    deps.registerBackground(key, {
      appId: editor.id,
      expectedVersion: input.version,
      ...(input.viewport ? { viewport: input.viewport } : {}),
    });

    const view = deps.buildAppViewContext(input.prompt, null, key, new Set(), {
      editor: { id: editor.id, name: editor.name, source: false, canPrepareSource: true },
      ...(input.viewport ? { phoneViewport: input.viewport } : {}),
    });
    if (!view) {
      return {
        errorReason: "failed",
        errorDetail: `Could not attach ${editor.name} to this request. Try again.`,
      };
    }

    const messageId = deps.createMessageId();
    try {
      await deps.sendTurn(
        { environmentId, threadId: ref.threadId },
        input.prompt + "\n\n" + view.reference,
        {
          version: 1,
          records: [view.record],
          appChat: true,
        },
        { messageId, modelSelection: selectedChoice.selection },
      );
    } catch (error) {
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
        threadId: ref.threadId,
        messageId,
      });
    }
    return { threadId: ref.threadId, messageId };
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
