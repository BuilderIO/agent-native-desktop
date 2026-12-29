import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export interface WorkspaceAppChatRequest {
  readonly prompt: string;
  readonly submit: boolean;
  readonly reveal: boolean;
}

export type WorkspaceAppAssistantMention = ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
  readonly bindCanvas?: (threadId: string) => boolean;
  readonly response?: {
    signal: AbortSignal;
    stopRequested?: AbortSignal;
    send: (text: string) => void;
  };
  readonly prompt: string;
  readonly editorProvider?: ProviderInstanceId;
};

type AssistantAddress = {
  readonly handle: string;
  readonly name: string;
};

interface AssistantMentionTarget {
  readonly environmentId: EnvironmentId;
  readonly editorsOnly?: boolean;
  readonly assistants: readonly AssistantAddress[];
  readonly canvasProviders?: ReadonlySet<string>;
  readonly canvasApps?: ReadonlySet<string>;
  readonly editorRecipients?: readonly (AssistantAddress & {
    readonly editorProvider: ProviderInstanceId;
  })[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: WorkspaceAppAssistantMention,
  ) => Promise<boolean>;
}

let assistantMentionTarget: AssistantMentionTarget | null = null;
const assistantMentionListeners = new Set<() => void>();

export function registerWorkspaceAppAssistantMentions(target: AssistantMentionTarget): () => void {
  assistantMentionTarget = target;
  for (const listener of assistantMentionListeners) listener();
  return () => {
    if (assistantMentionTarget !== target) return;
    assistantMentionTarget = null;
    for (const listener of assistantMentionListeners) listener();
  };
}

export function workspaceAppAssistantMentions(environmentId: EnvironmentId | null, editor = false) {
  if (assistantMentionTarget?.editorsOnly && !editor) return null;
  return assistantMentionTarget?.environmentId === environmentId ? assistantMentionTarget : null;
}

export function subscribeWorkspaceAppAssistantMentions(listener: () => void): () => void {
  assistantMentionListeners.add(listener);
  return () => assistantMentionListeners.delete(listener);
}

interface ChatTarget {
  readonly environmentId: EnvironmentId;
  readonly deliver: (request: WorkspaceAppChatRequest) => Promise<boolean>;
  readonly subscribeRunning: (listener: (running: boolean) => void) => () => void;
}

let chatTarget: ChatTarget | null = null;

export function registerWorkspaceAppChatTarget(target: ChatTarget): () => void {
  chatTarget = target;
  return () => {
    if (chatTarget === target) chatTarget = null;
  };
}

export function workspaceAppChatTarget(environmentId: EnvironmentId | null) {
  return chatTarget?.environmentId === environmentId ? chatTarget : null;
}

interface ChatGuest extends EventTarget {
  getURL(): string;
  executeJavaScript(code: string): Promise<unknown>;
}

const SLOT = "__t3WorkspaceAppChat";
const MAX_BYTES = 256 * 1024;

// Serialized into the top-level guest. Console carries only a wake-up, never message contents.
function installGuestChatBridge(origin: string, token: string, slot: string, maxBytes: number) {
  if (window !== window.top || location.origin !== origin) return;
  const host = window as unknown as Record<
    string,
    | {
        token: string;
        dispose: () => void;
        setAssistantRoster: (roster: readonly AssistantAddress[]) => void;
        take: () => string[];
        reply: (result: object, running: object | null) => void;
      }
    | undefined
  >;
  if (host[slot]?.token === token) return;
  host[slot]?.dispose();
  const queue: string[] = [];
  let selection: string | null = null;
  let selectionPath: string | undefined;
  const seen = new Set<string>();
  const reply = (result: object, running: object | null) => {
    if (running)
      window.dispatchEvent(new CustomEvent("agentNative.chatRunning", { detail: running }));
    if ("submitMessageId" in result)
      window.dispatchEvent(new CustomEvent("agentNative.chatSubmitResult", { detail: result }));
  };
  const receive = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== origin || location.origin !== origin) return;
    if (event.data?.type === "agentNative.selection") {
      let json = "null";
      try {
        json = JSON.stringify(event.data.data ?? null) ?? "null";
      } catch {
        json = "null";
      }
      const wake = selection === null;
      selectionPath = location.pathname;
      selection = "selection:" + (json.length <= 8192 ? json : "null");
      if (wake) console.info(token);
      return;
    }
    if (event.data?.type !== "agentNative.submitChat") return;
    const data = event.data.data;
    const id =
      typeof data?.submitMessageId === "string" && data.submitMessageId.length <= 256
        ? data.submitMessageId
        : undefined;
    if (id && seen.has(id)) return;
    const tabId = typeof data?.tabId === "string" ? data.tabId : undefined;
    const fail = (reason: string) =>
      reply(id ? { submitMessageId: id, delivered: false, reason } : {}, {
        isRunning: false,
        ...(tabId ? { tabId } : {}),
        ...(tabId && data.submit !== false ? { reason: "start_failed" } : {}),
      });
    let json: string;
    try {
      json = JSON.stringify(data);
    } catch {
      fail("invalid-payload");
      return;
    }
    if (typeof json !== "string") {
      fail("invalid-payload");
      return;
    }
    if (json.length > maxBytes || new TextEncoder().encode(json).length > maxBytes) {
      fail("payload-too-large");
      return;
    }
    if (queue.length >= 16) {
      fail("bridge-busy");
      return;
    }
    if (id) {
      seen.add(id);
      if (seen.size > 100) seen.delete(seen.values().next().value!);
    }
    queue.push(json);
    console.info(token);
  };
  host[slot] = {
    token,
    take: () => {
      const batch = queue.splice(0);
      if (selection !== null && selectionPath === location.pathname) batch.unshift(selection);
      selection = null;
      return batch;
    },
    reply,
    setAssistantRoster: (roster) =>
      window.document.documentElement.setAttribute(
        "data-agent-native-assistants",
        JSON.stringify(roster),
      ),
    dispose: () => {
      host[slot]?.setAssistantRoster([]);
      window.removeEventListener("message", receive);
      delete host[slot];
    },
  };
  window.addEventListener("message", receive);
  // Tells the app's shared chat UI that this pane's chat is the desktop's, so it renders none of its own.
  window.document.documentElement.setAttribute("data-agent-native-host-chat", "desktop");
  window.dispatchEvent(new Event("agentNative.hostChatChange"));
  window.dispatchEvent(new Event("agentNative.selectionRequest"));
}

// Desktop has typed context chips, but no arbitrary app-context chip; use the web panel's encoding.
export function scopedPrompt(message: string, label: string, context: string): string {
  const escape = (text: string) =>
    text.replaceAll("&", "&amp;").replace(/<(?=\/?context\b)/gi, "&lt;");
  const body = context.trim();
  if (!body) return message;
  const heading = label.trim();
  return `${escape(message)}\n\n<context data-agentkit-context-encoding="entities-v1">\n${escape(heading ? `${heading}\n${body}` : body)}\n</context>`;
}

function readRequest(raw: Record<string, unknown>): WorkspaceAppChatRequest {
  if (
    raw.chatTarget === "code" ||
    raw.chatTarget === "builder" ||
    raw.type === "code" ||
    raw.requiresCode === true
  ) {
    throw new Error("unsupported-target");
  }
  if (
    typeof raw.message !== "string" ||
    !raw.message.trim() ||
    (raw.context !== undefined && typeof raw.context !== "string") ||
    (raw.contextLabel !== undefined && typeof raw.contextLabel !== "string")
  ) {
    throw new Error("invalid-payload");
  }
  const context = typeof raw.context === "string" ? raw.context.trim() : "";
  const label = typeof raw.contextLabel === "string" ? raw.contextLabel.trim() : "";
  const prompt = scopedPrompt(raw.message, label, context);
  // Desktop routes to the adjacent thread: newTab/tabId/targetTabId do not change selection.
  return {
    prompt,
    submit: raw.submit !== false,
    reveal: raw.openSidebar !== false && raw.background !== true,
  };
}

export function attachWorkspaceAppChatBridge(
  guest: ChatGuest,
  options: {
    readonly baseUrl: string;
    readonly selection?: (value: unknown) => void;
    readonly deliver: (request: WorkspaceAppChatRequest) => Promise<boolean>;
    readonly subscribeRunning?: (listener: (running: boolean) => void) => () => void;
    readonly assistantMentions?:
      | {
          readonly roster: () => readonly AssistantAddress[];
          readonly subscribe: (listener: () => void) => () => void;
          readonly deliver: (mention: WorkspaceAppAssistantMention) => Promise<boolean>;
        }
      | undefined;
  },
): () => void {
  const base = new URL(options.baseUrl);
  const { origin } = base;
  const mount = base.pathname.replace(/\/$/, "");
  const currentPath = () => {
    try {
      const url = new URL(guest.getURL());
      if (
        url.origin === origin &&
        (url.pathname === mount || url.pathname.startsWith(mount + "/"))
      ) {
        url.searchParams.delete("zoom");
        url.searchParams.delete("agentSidebar");
        url.searchParams.sort();
        return url.href;
      }
    } catch {
      // Electron has no address while the webview is attaching.
    }
    return undefined;
  };
  let selectionPath: string | undefined;
  let selectionRevision = 0;
  let token = "";
  let disposed = false;
  let pending = Promise.resolve();
  const runningSubscriptions = new Map<string, () => void>();
  const stopRunning = () => {
    for (const stop of runningSubscriptions.values()) stop();
    runningSubscriptions.clear();
  };
  const current = (expected: string) =>
    !disposed && token === expected && currentPath() !== undefined;
  const execute = (expected: string, expression: string) => {
    if (!current(expected)) return Promise.resolve(undefined);
    return guest.executeJavaScript(`(() => {
      if (location.origin !== ${JSON.stringify(origin)}) return;
      const bridge = window[${JSON.stringify(SLOT)}];
      if (bridge?.token !== ${JSON.stringify(expected)}) return;
      return ${expression};
    })()`);
  };
  const reply = (expected: string, result: object, running: object | null) =>
    execute(expected, `bridge.reply(${JSON.stringify(result)}, ${JSON.stringify(running)})`);
  const publishAssistantRoster = () => {
    if (!options.assistantMentions) return;
    void execute(
      token,
      `bridge.setAssistantRoster(${JSON.stringify(options.assistantMentions.roster())})`,
    ).catch(() => {});
  };
  const stopAssistantRoster = options.assistantMentions?.subscribe(publishAssistantRoster);
  const ready = () => {
    selectionPath = currentPath();
    options.selection?.(null);
    stopRunning();
    pending = Promise.resolve();
    if (!selectionPath) {
      token = "";
      return;
    }
    token = `agentNative.chatBridge:${crypto.randomUUID()}`;
    void guest
      .executeJavaScript(
        `(${installGuestChatBridge.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(token)}, ${JSON.stringify(SLOT)}, ${MAX_BYTES})`,
      )
      .then(publishAssistantRoster)
      .catch(() => {});
  };
  const receive = (event: Event) => {
    const expected = token;
    if (
      !expected ||
      (event as Event & { message?: string }).message !== expected ||
      !current(expected)
    )
      return;
    // Pull only from this guest's top frame; a subframe's console cannot supply a payload.
    // Start the read on the page that woke us. A previous delivery may still
    // be pending when the user navigates away and back to the same address.
    const revision = selectionRevision;
    const read = execute(expected, "bridge.take()").catch(() => undefined);
    pending = pending
      .then(async () => {
        const batch = await read;
        if (!Array.isArray(batch)) return;
        for (const json of batch) {
          if (
            !current(expected) ||
            typeof json !== "string" ||
            new TextEncoder().encode(json).length > MAX_BYTES
          )
            continue;
          if (json.startsWith("selection:")) {
            if (revision === selectionRevision && currentPath() === selectionPath)
              options.selection?.(JSON.parse(json.slice(10)));
            continue;
          }
          const raw: unknown = JSON.parse(json);
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const data = raw as Record<string, unknown>;
          const id = typeof data.submitMessageId === "string" ? data.submitMessageId : undefined;
          const tabId = typeof data.tabId === "string" ? data.tabId : undefined;
          const running = (isRunning: boolean) => ({ isRunning, ...(tabId ? { tabId } : {}) });
          let accepted = false;
          try {
            const request = readRequest(data);
            if (data.assistantMention !== undefined) {
              const mention = decodeAlwaysOnDiscussionMention(data.assistantMention);
              const target = options.assistantMentions;
              if (
                !request.submit ||
                !target?.roster().some((assistant) => assistant.handle === mention.handle) ||
                !(await target.deliver({ ...mention, prompt: request.prompt }))
              ) {
                throw new Error("assistant-unavailable");
              }
              accepted = true;
              await reply(
                expected,
                id ? { submitMessageId: id, delivered: true } : {},
                running(false),
              );
              continue;
            }
            if (!(await options.deliver(request))) throw new Error("composer-unavailable");
            accepted = true;
            if (!current(expected)) return;
            await reply(
              expected,
              id ? { submitMessageId: id, delivered: true } : {},
              running(request.submit),
            );
            if (request.submit) {
              const key = tabId ?? "";
              runningSubscriptions.get(key)?.();
              const stop = options.subscribeRunning?.((value) => {
                void reply(expected, {}, running(value)).catch(() => {});
                if (!value) {
                  runningSubscriptions.get(key)?.();
                  runningSubscriptions.delete(key);
                }
              });
              if (stop) runningSubscriptions.set(key, stop);
            }
          } catch (error) {
            await reply(
              expected,
              id
                ? {
                    submitMessageId: id,
                    delivered: false,
                    reason: error instanceof Error ? error.message : "send-failed",
                  }
                : {},
              !accepted && tabId && data.submit !== false
                ? { ...running(false), reason: "start_failed" }
                : running(false),
            );
          }
        }
      })
      .catch(() => {});
  };
  const navigate = (event: Event) => {
    const details = event as Event & { isMainFrame?: boolean; isInPlace?: boolean };
    if (!details.isMainFrame || details.isInPlace) return;
    options.selection?.(null);
    token = "";
    stopRunning();
  };
  const stopped = () => {
    if (!token && currentPath()) ready();
  };
  // An in-place editor switch has no dom-ready. Retire the old selection without
  // interrupting chat receipts or clearing the object on zoom-only changes.
  const changedPage = (event: Event) => {
    if ((event as Event & { isMainFrame?: boolean }).isMainFrame === false) return;
    const path = currentPath();
    if (path === selectionPath) return;
    selectionPath = path;
    selectionRevision++;
    options.selection?.(null);
    if (!path) {
      token = "";
      stopRunning();
    } else if (!token) ready();
  };
  guest.addEventListener("did-navigate-in-page", changedPage);
  guest.addEventListener("did-stop-loading", stopped);
  guest.addEventListener("dom-ready", ready);
  guest.addEventListener("console-message", receive);
  guest.addEventListener("did-start-navigation", navigate);
  ready();
  return () => {
    void execute(token, "bridge.dispose()").catch(() => {});
    options.selection?.(null);
    disposed = true;
    stopAssistantRoster?.();
    stopRunning();
    guest.removeEventListener("did-navigate-in-page", changedPage);
    guest.removeEventListener("did-stop-loading", stopped);
    guest.removeEventListener("dom-ready", ready);
    guest.removeEventListener("console-message", receive);
    guest.removeEventListener("did-start-navigation", navigate);
  };
}
