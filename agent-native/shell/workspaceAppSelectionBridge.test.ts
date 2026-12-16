import { expect, it, vi } from "vite-plus/test";
import {
  currentAppSelection,
  publishAppSelection,
  publishHighlightedText,
  type SelectedItem,
} from "./appSelection";
import { attachWorkspaceAppChatBridge } from "./workspaceAppChat";
import { attachLivePaneView, type LivePaneSnapshot } from "./workspaceAppLiveView";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeMutationObserver {
  private readonly callback: () => void;
  active = false;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  observe() {
    this.active = true;
  }
  disconnect() {
    this.active = false;
  }
  trigger() {
    if (this.active) this.callback();
  }
}

interface FakeGuest {
  readonly key: string;
  readonly appId: string;
  readonly appName: string;
  readonly baseUrl: string;
  readonly element: EventTarget & {
    getURL(): string;
    executeJavaScript(code: string): Promise<unknown>;
  };
  setHighlight(text: string, dispatch?: boolean): void;
  setScreen(text: string): void;
  setUrl(url: string): void;
  triggerMutation(): void;
  postPaneMessage(data: unknown): void;
  dispatchScreenSettled(detail: Record<string, unknown>): void;
  postObjectSelection(data: unknown): void;
  holdNextLiveTake(): { started: Promise<void>; release: () => void };
  holdNextLiveDispose(): { started: Promise<void>; release: () => void };
  holdNextChatTake(): { started: Promise<void>; release: () => void };
  getSelectionRequestCount(): number;
  getConsoleMessages(): readonly string[];
}

function createDeterministicGuest(options: {
  key: string;
  appId: string;
  appName: string;
  baseUrl: string;
  initialUrl: string;
  title: string;
  initialScreen: string;
}): FakeGuest {
  const guest = new EventTarget();
  const location = new URL(options.initialUrl);
  let highlight = "";
  let screenText = options.initialScreen;
  let password = false;
  let selectionRequests = 0;
  const consoleMessages: string[] = [];
  const observers = new Set<FakeMutationObserver>();
  const attrs = new Map<string, string>();
  const storage = new Map<string, string>();

  let nextLiveTakeHold: { started: Deferred<void>; release: Deferred<void> } | null = null;
  let nextLiveDisposeHold: { started: Deferred<void>; release: Deferred<void> } | null = null;
  let nextChatTakeHold: { started: Deferred<void>; release: Deferred<void> } | null = null;

  class GuestMutationObserver extends FakeMutationObserver {
    constructor(callback: () => void) {
      super(callback);
      observers.add(this);
    }
    override disconnect() {
      super.disconnect();
      observers.delete(this);
    }
  }

  const page = Object.assign(new EventTarget(), {
    getSelection: () => ({ toString: () => highlight }),
    document: {
      title: options.title,
      documentElement: {
        setAttribute: (name: string, value: string) => attrs.set(name, value),
      },
      activeElement: {
        matches: (selector: string) => selector === 'input[type="password"]' && password,
      },
    },
    location,
    URL,
    TextEncoder,
    setTimeout,
    clearTimeout,
    console: {
      info: (message: string) => {
        consoleMessages.push(message);
        guest.dispatchEvent(Object.assign(new Event("console-message"), { message }));
      },
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
    },
    __screenText: () => screenText,
  });
  Object.assign(page, { top: page });
  page.addEventListener("agentNative.selectionRequest", () => {
    selectionRequests++;
  });

  const evaluate = (code: string): unknown =>
    new Function(
      "window",
      "document",
      "location",
      "console",
      "sessionStorage",
      "MutationObserver",
      "setTimeout",
      "clearTimeout",
      code.trimStart().startsWith("if ") ? code : `return ${code}`,
    )(
      page,
      page.document,
      page.location,
      page.console,
      page.sessionStorage,
      GuestMutationObserver,
      setTimeout,
      clearTimeout,
    );

  const element = Object.assign(guest, {
    getURL: () => page.location.href,
    executeJavaScript: async (code: string) => {
      if (code.includes("__agentNativeLivePane.take()") && nextLiveTakeHold) {
        const hold = nextLiveTakeHold;
        nextLiveTakeHold = null;
        const result = evaluate(code);
        hold.started.resolve();
        await hold.release.promise;
        return result;
      }
      if (code.includes("__agentNativeLivePane.dispose()") && nextLiveDisposeHold) {
        const hold = nextLiveDisposeHold;
        nextLiveDisposeHold = null;
        hold.started.resolve();
        await hold.release.promise;
        return evaluate(code);
      }
      if (code.includes("bridge.take()") && nextChatTakeHold) {
        const hold = nextChatTakeHold;
        nextChatTakeHold = null;
        const result = evaluate(code);
        hold.started.resolve();
        await hold.release.promise;
        return result;
      }
      return evaluate(code);
    },
  });

  return {
    key: options.key,
    appId: options.appId,
    appName: options.appName,
    baseUrl: options.baseUrl,
    element,
    setHighlight(text: string, dispatch = true) {
      highlight = text;
      if (dispatch) page.dispatchEvent(new Event("selectionchange"));
    },
    setScreen(text: string) {
      screenText = text;
    },
    setUrl(url: string) {
      page.location.href = url;
    },
    triggerMutation() {
      for (const observer of Array.from(observers)) observer.trigger();
    },
    postPaneMessage(data: unknown) {
      const event = Object.assign(new Event("message"), {
        source: page,
        origin: page.location.origin,
        data,
      });
      page.dispatchEvent(event);
    },
    dispatchScreenSettled(detail: Record<string, unknown>) {
      page.dispatchEvent(new CustomEvent("agent-native:screen-settled", { detail }));
    },
    postObjectSelection(data: unknown) {
      const event = Object.assign(new Event("message"), {
        source: page,
        origin: page.location.origin,
        data: { type: "agentNative.selection", data },
      });
      page.dispatchEvent(event);
    },
    holdNextLiveTake() {
      const started = deferred<void>();
      const release = deferred<void>();
      nextLiveTakeHold = { started, release };
      return { started: started.promise, release: release.resolve };
    },
    holdNextLiveDispose() {
      const started = deferred<void>();
      const release = deferred<void>();
      nextLiveDisposeHold = { started, release };
      return { started: started.promise, release: release.resolve };
    },
    holdNextChatTake() {
      const started = deferred<void>();
      const release = deferred<void>();
      nextChatTakeHold = { started, release };
      return { started: started.promise, release: release.resolve };
    },
    getSelectionRequestCount: () => selectionRequests,
    getConsoleMessages: () => consoleMessages,
  };
}

/** Mirrors WorkspaceApps.tsx:3195-3269 attachment for two retained tabs (Docs and Clips). */
function createShellHost(guests: readonly FakeGuest[]) {
  const liveViews = new Map<string, Omit<LivePaneSnapshot, "highlight">>();
  let activeKey: string | null = null;
  let visible = true;
  const detachLive = new Map<string, () => void>();
  const detachChat = new Map<string, () => void>();

  const reconcile = () => {
    for (const guest of guests) {
      const isShown = visible && activeKey === guest.key;
      const hadLive = detachLive.has(guest.key);
      if (isShown && !hadLive) {
        const stopLive = attachLivePaneView(
          guest.element,
          guest.baseUrl,
          "() => ({ screen: window.__screenText() })",
          '() => ""',
          ({ highlight, ...view }) => {
            liveViews.set(guest.key, view);
            publishHighlightedText(guest.key, guest.appId, guest.appName, highlight);
          },
          (reason) => {
            liveViews.delete(guest.key);
            publishHighlightedText(
              guest.key,
              guest.appId,
              guest.appName,
              "",
              reason === "attach" || reason === "detach" ? { suspend: true } : undefined,
            );
          },
        );
        detachLive.set(guest.key, stopLive);
      } else if (!isShown && hadLive) {
        detachLive.get(guest.key)?.();
        detachLive.delete(guest.key);
      }

      // WorkspaceApps.tsx re-attaches the chat bridge whenever active/visible changes.
      detachChat.get(guest.key)?.();
      const stopChat = attachWorkspaceAppChatBridge(guest.element, {
        baseUrl: guest.baseUrl,
        selection: (value) => {
          if (isShown) publishAppSelection(guest.key, guest.appId, guest.appName, value);
        },
        deliver: async () => isShown,
      });
      detachChat.set(guest.key, stopChat);
    }
  };

  return {
    activate(key: string | null) {
      activeKey = key;
      reconcile();
    },
    setVisible(next: boolean) {
      visible = next;
      reconcile();
    },
    peekLiveView(key: string) {
      return liveViews.get(key) ?? null;
    },
    dispose() {
      for (const stop of detachLive.values()) stop();
      for (const stop of detachChat.values()) stop();
      detachLive.clear();
      detachChat.clear();
    },
  };
}

it("rejects late nonempty selection and hidden-tab stale events across Docs and Clips through the real bridge", async () => {
  const docs = createDeterministicGuest({
    key: "labs:content-2",
    appId: "content-2",
    appName: "Docs",
    baseUrl: "https://labs.agent-native.com/content-2",
    initialUrl: "https://labs.agent-native.com/content-2/doc/q4-plan",
    title: "Q4 Launch Plan",
    initialScreen: "Q4 Launch Plan body",
  });
  const clips = createDeterministicGuest({
    key: "labs:clips",
    appId: "clips",
    appName: "Clips",
    baseUrl: "https://labs.agent-native.com/clips",
    initialUrl: "https://labs.agent-native.com/clips/rec/demo-1",
    title: "Demo Recording",
    initialScreen: "00:12 Walk through checkout",
  });

  const host = createShellHost([docs, clips]);
  try {
    // 1. Docs active with initial highlight through real installLivePaneBridge.
    docs.setHighlight("Initial Docs passage", false);
    host.activate(docs.key);
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Initial Docs passage"),
    );
    expect(host.peekLiveView(docs.key)?.selection).toBe("");

    // 2. Start a delayed nonempty live-pane read on Docs, then switch to Clips before it resolves.
    const lateTake = docs.holdNextLiveTake();
    const lateDispose = docs.holdNextLiveDispose();
    docs.setHighlight("Late nonempty Docs highlight");
    await lateTake.started;

    host.activate(clips.key);
    await lateDispose.started;
    expect(currentAppSelection(docs.key)).toBeNull();
    expect(host.peekLiveView(docs.key)).toBeNull();

    // Resolve the late nonempty Docs read while Docs is hidden and Clips is active.
    lateTake.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(currentAppSelection(docs.key)).toBeNull();
    expect(currentAppSelection(clips.key)).toBeNull();
    expect(host.peekLiveView(docs.key)).toBeNull();

    // 3. Fire hidden-tab stale events on Docs BEFORE dispose completes, then after dispose completes.
    const messagesBeforeHiddenEvents = docs.getConsoleMessages().length;
    docs.setHighlight("Hidden Docs selectionchange before dispose");
    docs.setScreen("Hidden Docs mutated screen");
    docs.triggerMutation();
    docs.postPaneMessage({
      type: "agent-native:selection-changed",
      selection: "Hidden pushed selection",
    });
    docs.dispatchScreenSettled({ selection: "Hidden settled selection" });
    docs.postObjectSelection({
      id: "hidden-block",
      documentId: "doc-q4",
      kind: "block",
      title: "Hidden block",
    });
    // Wait until the still-undisposed hidden bridge actually emits its debounced console wake-up.
    await vi.waitFor(() =>
      expect(docs.getConsoleMessages().length).toBeGreaterThan(messagesBeforeHiddenEvents),
    );
    expect(currentAppSelection(docs.key)).toBeNull();
    expect(currentAppSelection(clips.key)).toBeNull();
    expect(host.peekLiveView(docs.key)).toBeNull();

    lateDispose.release();
    await Promise.resolve();

    // 4. Clips captures its own highlight cleanly while Docs remains hidden.
    clips.setHighlight("Clips transcript line 42");
    await vi.waitFor(() =>
      expect(currentAppSelection(clips.key)?.metadata.text).toBe("Clips transcript line 42"),
    );
    expect(currentAppSelection(docs.key)).toBeNull();

    // 5. Pending late nonempty Clips read and late chat object read are dropped on return to Docs.
    const clipsLateTake = clips.holdNextLiveTake();
    const clipsLateChatTake = clips.holdNextChatTake();
    clips.setHighlight("Late nonempty Clips highlight");
    clips.postObjectSelection({
      id: "late-clip-marker",
      documentId: "rec-1",
      kind: "marker",
      title: "Late marker",
    });
    await Promise.all([clipsLateTake.started, clipsLateChatTake.started]);

    // Clear Docs highlight before returning so return starts clean, then capture fresh Docs text.
    docs.setHighlight("", false);
    host.activate(docs.key);
    expect(currentAppSelection(clips.key)).toBeNull();

    clipsLateTake.release();
    clipsLateChatTake.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(currentAppSelection(clips.key)).toBeNull();
    expect(currentAppSelection(docs.key)).toBeNull();

    docs.setHighlight("Fresh Docs highlight after return");
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe(
        "Fresh Docs highlight after return",
      ),
    );
    expect(currentAppSelection(clips.key)).toBeNull();
  } finally {
    host.dispose();
    publishHighlightedText(docs.key, docs.appId, docs.appName, "");
    publishHighlightedText(clips.key, clips.appId, clips.appName, "");
    publishAppSelection(docs.key, docs.appId, docs.appName, null);
    publishAppSelection(clips.key, clips.appId, clips.appName, null);
  }
});

it("keeps a manually dismissed highlight dismissed across New tab/Escape and Clips switch/return until cleared and reselected", async () => {
  const docs = createDeterministicGuest({
    key: "labs:content-2",
    appId: "content-2",
    appName: "Docs",
    baseUrl: "https://labs.agent-native.com/content-2",
    initialUrl: "https://labs.agent-native.com/content-2/doc/q4-plan",
    title: "Q4 Launch Plan",
    initialScreen: "Q4 Launch Plan v1",
  });
  const clips = createDeterministicGuest({
    key: "labs:clips",
    appId: "clips",
    appName: "Clips",
    baseUrl: "https://labs.agent-native.com/clips",
    initialUrl: "https://labs.agent-native.com/clips/rec/demo-1",
    title: "Demo Recording",
    initialScreen: "00:12 Walk through checkout",
  });

  const host = createShellHost([docs, clips]);
  try {
    docs.setHighlight("Pricing paragraph", false);
    host.activate(docs.key);
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    const dismissedItem: SelectedItem = currentAppSelection(docs.key)!;

    // Repeated live-pane snapshots with DOM mutations keep the same SelectedItem identity.
    docs.setScreen("Q4 Launch Plan v2");
    docs.triggerMutation();
    await vi.waitFor(() =>
      expect(host.peekLiveView(docs.key)?.liveState).toContain("Q4 Launch Plan v2"),
    );
    expect(currentAppSelection(docs.key)).toBe(dismissedItem);

    // Opening New tab (visible=false) hides the selection; pressing Escape (visible=true)
    // must restore the same identity so AppSelectionChip's manual dismissal still holds.
    host.setVisible(false);
    expect(currentAppSelection(docs.key)).toBeNull();
    host.setVisible(true);
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    expect(currentAppSelection(docs.key)).toBe(dismissedItem);

    // Switching to Clips and returning to Docs without changing Docs' highlight also keeps identity.
    host.activate(clips.key);
    expect(currentAppSelection(docs.key)).toBeNull();
    host.activate(docs.key);
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    expect(currentAppSelection(docs.key)).toBe(dismissedItem);

    // Navigating in-page wipes suspended identity so a highlight on the new page gets a fresh chip.
    docs.setUrl("https://labs.agent-native.com/content-2/doc/q4-plan-v2");
    docs.element.dispatchEvent(
      Object.assign(new Event("did-navigate-in-page"), { isMainFrame: true }),
    );
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    const postNavItem = currentAppSelection(docs.key)!;
    expect(postNavItem).not.toBe(dismissedItem);

    // Clearing the highlight in Docs while hidden wipes suspended identity on return.
    host.activate(clips.key);
    expect(currentAppSelection(docs.key)).toBeNull();
    docs.setHighlight("", false);
    host.activate(docs.key);
    await vi.waitFor(() => expect(host.peekLiveView(docs.key)?.url).toContain("q4-plan-v2"));
    expect(currentAppSelection(docs.key)).toBeNull();
    docs.setHighlight("Pricing paragraph");
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    expect(currentAppSelection(docs.key)).not.toBe(postNavItem);
    const reselectedItem = currentAppSelection(docs.key)!;

    // Clearing the highlight in Docs on the same tab and re-highlighting creates a fresh identity.
    docs.setHighlight("");
    await vi.waitFor(() => expect(currentAppSelection(docs.key)).toBeNull());
    docs.setHighlight("Pricing paragraph");
    await vi.waitFor(() =>
      expect(currentAppSelection(docs.key)?.metadata.text).toBe("Pricing paragraph"),
    );
    expect(currentAppSelection(docs.key)).not.toBe(reselectedItem);
  } finally {
    host.dispose();
    publishHighlightedText(docs.key, docs.appId, docs.appName, "");
    publishHighlightedText(clips.key, clips.appId, clips.appName, "");
  }
});
