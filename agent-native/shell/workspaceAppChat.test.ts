import { expect, it } from "vite-plus/test";
import {
  attachWorkspaceAppChatBridge,
  type WorkspaceAppAssistantMention,
} from "./workspaceAppChat";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("relays only the pane's own submitChat to the composer and confirms delivery", async () => {
  const origin = "https://apps.example.com";
  const events: Array<{ type: string; detail: unknown }> = [];
  const handlers = new Map<string, (event: unknown) => void>();
  const deliveries: Array<{ prompt: string; submit: boolean; reveal: boolean }> = [];
  let delivered: (() => void) | undefined;
  let accepted = true;
  let roster: Array<{ handle: string; name: string }> = [{ handle: "claude", name: "Claude" }];
  let publishRoster: (() => void) | undefined;
  const mentions: WorkspaceAppAssistantMention[] = [];
  let runningListener: ((running: boolean) => void) | undefined;
  const guest = new EventTarget();
  const marks = new Map<string, string>();
  const context = {
    document: {
      documentElement: { setAttribute: (name: string, value: string) => marks.set(name, value) },
    },
    location: new URL("/tasks", origin),
    URL,
    TextEncoder,
    console: {
      info: (message: string) => {
        guest.dispatchEvent(Object.assign(new Event("console-message"), { message }));
      },
    },
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    removeEventListener: (type: string) => handlers.delete(type),
    dispatchEvent: (event: { type: string; detail: unknown }) => {
      events.push(event);
      if (event.type === "agentNative.chatSubmitResult") delivered?.();
    },
  };
  Object.assign(context, { top: context });
  const evaluate = (code: string): unknown =>
    new Function("window", "location", "console", `return ${code}`)(
      context,
      context.location,
      context.console,
    );
  const pane = Object.assign(guest, {
    getURL: () => context.location.href,
    executeJavaScript: async (code: string) => evaluate(code),
  });
  let selection: unknown;
  const stop = attachWorkspaceAppChatBridge(pane, {
    baseUrl: origin + "/tasks",
    selection: (value) => {
      selection = value;
    },
    assistantMentions: {
      roster: () => roster,
      subscribe: (listener) => {
        publishRoster = listener;
        return () => {
          publishRoster = undefined;
        };
      },
      deliver: async (mention) => {
        mentions.push(mention);
        return true;
      },
    },
    subscribeRunning: (listener) => {
      runningListener = listener;
      return () => {
        runningListener = undefined;
      };
    },
    deliver: async (request) => {
      deliveries.push(request);
      return accepted;
    },
  });
  guest.dispatchEvent(new Event("dom-ready"));
  expect(handlers.has("message")).toBe(true);
  expect(marks.get("data-agent-native-host-chat")).toBe("desktop");
  expect(events.some(({ type }) => type === "agentNative.hostChatChange")).toBe(true);
  const post = (data: object, foreign = false) => {
    const event = {
      data: { type: "agentNative.submitChat", data },
      source: foreign ? {} : context,
      origin: foreign ? "https://other.example.com" : origin,
    };
    handlers.get("message")?.(event);
  };
  const confirm = async (data: object) => {
    const done = new Promise<void>((resolve) => {
      delivered = resolve;
    });
    post(data);
    await done;
  };
  try {
    post({ message: "foreign", submitMessageId: "foreign" }, true);
    const foreignPayload = { type: "agentNative.submitChat", data: { message: "foreign" } };
    handlers.get("message")?.({ data: foreignPayload, source: {}, origin });
    handlers.get("message")?.({
      data: foreignPayload,
      source: context,
      origin: "https://other.example.com",
    });
    expect(deliveries).toEqual([]);
    await confirm({ message: "draft", submit: false, submitMessageId: "draft" });
    await confirm({
      message: "send",
      submit: true,
      context: "the issue",
      contextLabel: "Issue",
      submitMessageId: "send",
      tabId: "tab",
      background: true,
    });
    expect(deliveries).toEqual([
      { prompt: "draft", submit: false, reveal: true },
      {
        prompt:
          'send\n\n<context data-agentkit-context-encoding="entities-v1">\nIssue\nthe issue\n</context>',
        submit: true,
        reveal: false,
      },
    ]);
    expect(events.map(({ type, detail }) => ({ type, detail }))).toContainEqual({
      type: "agentNative.chatSubmitResult",
      detail: { submitMessageId: "send", delivered: true },
    });
    expect(events.map(({ type, detail }) => ({ type, detail }))).toContainEqual({
      type: "agentNative.chatRunning",
      detail: { isRunning: true, tabId: "tab" },
    });
    runningListener?.(false);
    expect(events.map(({ type, detail }) => ({ type, detail }))).toContainEqual({
      type: "agentNative.chatRunning",
      detail: { isRunning: false, tabId: "tab" },
    });
    post({ message: "duplicate", submitMessageId: "send" });
    expect(deliveries).toHaveLength(2);
    accepted = false;
    await confirm({ message: "declined", submitMessageId: "declined", tabId: "denied" });
    await confirm({
      message: "code",
      chatTarget: "code",
      submitMessageId: "code",
      submit: false,
      tabId: "draft",
    });
    await confirm({ message: "x".repeat(262_145), submitMessageId: "large", tabId: "large" });
    expect(
      events
        .filter(({ type }) => type === "agentNative.chatRunning")
        .slice(-3)
        .map(({ detail }) => detail),
    ).toEqual([
      { isRunning: false, tabId: "denied", reason: "start_failed" },
      { isRunning: false, tabId: "draft" },
      { isRunning: false, tabId: "large", reason: "start_failed" },
    ]);
    expect(
      events
        .filter(({ type }) => type === "agentNative.chatSubmitResult")
        .slice(-3)
        .map(({ detail }) => detail),
    ).toEqual([
      { submitMessageId: "declined", delivered: false, reason: "composer-unavailable" },
      { submitMessageId: "code", delivered: false, reason: "unsupported-target" },
      { submitMessageId: "large", delivered: false, reason: "payload-too-large" },
    ]);
    expect(deliveries).toHaveLength(3);
    accepted = true;
    await confirm({ message: "retry", submitMessageId: "retry", tabId: "denied" });
    expect(events.at(-2)?.detail).toEqual({ isRunning: true, tabId: "denied" });
    runningListener?.(false);
    expect(events.at(-1)?.detail).toEqual({ isRunning: false, tabId: "denied" });
    expect(deliveries).toHaveLength(4);
    const source = { conversationId: "repo:pull:2", label: "Pull request 2" };
    const assistantMention = { handle: "claude", source, deliveryId: "saved-comment-1" };
    expect(marks.get("data-agent-native-assistants")).toBe(JSON.stringify(roster));
    await confirm({
      message: "Explain this change",
      submitMessageId: "known-assistant",
      assistantMention,
    });
    expect(mentions).toEqual([{ ...assistantMention, prompt: "Explain this change" }]);
    expect(deliveries).toHaveLength(4);
    roster = [];
    publishRoster?.();
    await confirm({
      message: "Explain again",
      submitMessageId: "opted-out",
      assistantMention,
    });
    expect(marks.get("data-agent-native-assistants")).toBe("[]");
    expect(mentions).toHaveLength(1);
    expect(events.at(-2)?.detail).toEqual({ isRunning: false });

    const select = (id: string) =>
      handlers.get("message")?.({
        source: context,
        origin,
        data: { type: "agentNative.selection", data: { id } },
      });
    const navigate = (path: string) => {
      context.location.href = new URL(path, origin).href;
      guest.dispatchEvent(Object.assign(new Event("did-navigate-in-page"), { isMainFrame: true }));
    };
    select("first");
    await confirm({ message: "one", submitMessageId: "one", submit: false });
    navigate("/tasks?zoom=2");
    expect(selection).toEqual({ id: "first" });
    navigate("/tasks?account=alpha&dashboard=quiet");
    expect(selection).toBeNull();
    select("chart");
    await confirm({ message: "chart", submitMessageId: "chart", submit: false });
    navigate("/tasks?dashboard=quiet&account=alpha&zoom=3");
    expect(selection).toEqual({ id: "chart" });
    navigate("/tasks?dashboard=dense&account=alpha");
    expect(selection).toBeNull();
    select("dense-chart");
    await confirm({ message: "dense", submitMessageId: "dense", submit: false });
    const started = deferred();
    const resume = deferred();
    pane.executeJavaScript = async (code) => {
      const result = evaluate(code);
      if (code.includes("bridge.take()")) {
        started.resolve();
        await resume.promise;
      }
      return result;
    };
    select("late");
    await started.promise;
    select("queued");
    navigate("/tasks?dashboard=dense&account=beta");
    expect(selection).toBeNull();
    navigate("/tasks?dashboard=dense&account=alpha");
    resume.resolve();
    await confirm({ message: "two", submitMessageId: "two", submit: false });
    expect(selection).toBeNull();
    select("second");
    await confirm({ message: "three", submitMessageId: "three", submit: false });
    expect(selection).toEqual({ id: "second" });
    navigate("/tasks/other");
    expect(selection).toBeNull();
    select("third");
    await confirm({ message: "four", submitMessageId: "four", submit: false });
    expect(selection).toEqual({ id: "third" });
    navigate("/tasks-other");
    expect(selection).toBeNull();
  } finally {
    stop();
  }
});
