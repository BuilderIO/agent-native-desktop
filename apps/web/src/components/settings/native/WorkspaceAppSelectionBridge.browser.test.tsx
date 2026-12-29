import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  WorkspaceAppHost,
  applyDispatchCatalog,
  closeWorkspaceApp as closeSelectedWorkspaceApp,
  currentAppSelection,
  openWorkspaceApp,
  parseDispatchCatalog,
  peekWorkspaceAppView,
  publishAppSelection,
  publishHighlightedText,
  resolveWorkspaceApps,
  shellAppKey,
  useWorkspaceApp,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppSelectionChip } from "~/components/chat/AppSelectionChip";
import { TooltipProvider } from "~/components/ui/tooltip";
import { appViewContextForSend } from "~/lib/appViewContext";
import { selectedItemForSend } from "~/lib/selectedItem";
import { act, render } from "../../../../test/render";
import "~/index.css";

const closeWorkspaceApps = vi.fn(async () => true);
const closeWorkspaceApp = vi.fn(async () => true);
const builderCatalogInput = {
  builder: true,
  apps: [
    ...DESKTOP_WORKSPACES[0]!.apps.map((app) => ({ path: app.startPath, name: app.displayName })),
    { path: "/meeting-notes-2", name: "Meetings" },
    { path: "/voice-2", name: "Dictation" },
  ],
};
const builderCatalog = parseDispatchCatalog(builderCatalogInput, true)!;
const entries = resolveWorkspaceApps([builderCatalog], DESKTOP_ORIGIN_ALLOWLIST).entries;

const guestIds = new WeakMap<Element, number>();
let nextGuestId = 1;
Object.defineProperty(HTMLElement.prototype, "getWebContentsId", {
  configurable: true,
  value(this: Element) {
    const existing = guestIds.get(this);
    if (existing !== undefined) return existing;
    const id = nextGuestId++;
    guestIds.set(this, id);
    return id;
  },
});
Object.defineProperty(HTMLElement.prototype, "getURL", {
  configurable: true,
  value(this: Element) {
    return this.getAttribute("src") ?? "";
  },
});
Object.defineProperty(HTMLElement.prototype, "executeJavaScript", {
  configurable: true,
  value: async () => true,
});

const getConfig = async (_environmentId: EnvironmentId, profileId: string) => ({
  partition: `persist:t3code-preview-agent-native-app-${profileId}`,
});

function appSurface(container: HTMLElement, entry: (typeof entries)[number]): HTMLElement {
  const key = shellAppKey(entry);
  const surface = [...container.querySelectorAll<HTMLElement>("[data-workspace-app]")].find(
    (element) => element.dataset.workspaceApp === key,
  );
  if (!surface) throw new Error(`Missing workspace app surface for ${entry.appId}`);
  return surface;
}

function loadedGuest(container: HTMLElement, entry: (typeof entries)[number]): Element {
  const guest = appSurface(container, entry).querySelector("webview");
  if (!guest) throw new Error(`Missing workspace app guest for ${entry.appId}`);
  return guest;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class GuestMutationObserver {
  private readonly callback: () => void;
  private active = false;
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

interface GuestSandbox {
  setHighlight(text: string, dispatch?: boolean): void;
  setScreen(text: string): void;
  triggerMutation(): void;
  postPaneMessage(data: unknown): void;
  dispatchScreenSettled(detail: Record<string, unknown>): void;
  postObjectSelection(data: unknown): void;
  holdNextLiveTake(): { started: Promise<void>; release: () => void };
  holdNextLiveDispose(): { started: Promise<void>; release: () => void };
  holdNextChatTake(): { started: Promise<void>; release: () => void };
}

/** Runs the real serialized live-pane and chat selection bridge scripts in an isolated guest sandbox. */
function attachRealBridgeSandbox(
  guest: Element,
  options: { url: string; title: string; screen: string },
): GuestSandbox {
  const location = new URL(options.url);
  let highlight = "";
  let screenText = options.screen;
  const observers = new Set<GuestMutationObserver>();
  const storage = new Map<string, string>();

  let nextLiveTakeHold: {
    started: ReturnType<typeof deferred<void>>;
    release: ReturnType<typeof deferred<void>>;
  } | null = null;
  let nextLiveDisposeHold: {
    started: ReturnType<typeof deferred<void>>;
    release: ReturnType<typeof deferred<void>>;
  } | null = null;
  let nextChatTakeHold: {
    started: ReturnType<typeof deferred<void>>;
    release: ReturnType<typeof deferred<void>>;
  } | null = null;

  class TrackedObserver extends GuestMutationObserver {
    constructor(callback: () => void) {
      super(callback);
      observers.add(this);
    }
    override disconnect() {
      super.disconnect();
      observers.delete(this);
    }
  }

  const guestDoc = document.implementation.createHTMLDocument(options.title);
  const paragraph = guestDoc.createElement("p");
  paragraph.textContent = screenText;
  Object.defineProperty(paragraph, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 10, left: 10, bottom: 40, right: 400, width: 390, height: 30 }),
  });
  Object.defineProperty(guestDoc.body, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ top: 0, left: 0, bottom: 800, right: 1200, width: 1200, height: 800 }),
  });
  guestDoc.body.append(paragraph);

  const guestWindow = Object.assign(new EventTarget(), {
    innerWidth: 1200,
    innerHeight: 800,
    getSelection: () => ({ toString: () => highlight }),
    document: guestDoc,
    location,
    URL,
    TextEncoder,
    TextDecoder,
    console: {
      info: (message: string) => {
        guest.dispatchEvent(Object.assign(new Event("console-message"), { message }));
      },
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
    },
  });
  Object.assign(guestWindow, { top: guestWindow });

  const evaluate = (code: string): unknown => {
    paragraph.textContent = screenText;
    return new Function(
      "window",
      "document",
      "location",
      "console",
      "sessionStorage",
      "MutationObserver",
      "getComputedStyle",
      "innerWidth",
      "innerHeight",
      code.trimStart().startsWith("if ") ? code : `return ${code}`,
    )(
      guestWindow,
      guestDoc,
      guestWindow.location,
      guestWindow.console,
      guestWindow.sessionStorage,
      TrackedObserver,
      () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        overflowX: "visible",
        overflowY: "visible",
      }),
      1200,
      800,
    );
  };

  Object.defineProperty(guest, "getURL", {
    configurable: true,
    value: () => guestWindow.location.href,
  });
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: async (code: string) => {
      if (!code.includes("__agentNativeLivePane") && !code.includes("__t3WorkspaceAppChat")) {
        return true;
      }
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
    setHighlight(text: string, dispatch = true) {
      highlight = text;
      if (dispatch) guestWindow.dispatchEvent(new Event("selectionchange"));
    },
    setScreen(text: string) {
      screenText = text;
      paragraph.textContent = text;
    },
    triggerMutation() {
      for (const observer of Array.from(observers)) observer.trigger();
    },
    postPaneMessage(data: unknown) {
      guestWindow.dispatchEvent(
        Object.assign(new Event("message"), {
          source: guestWindow,
          origin: guestWindow.location.origin,
          data,
        }),
      );
    },
    dispatchScreenSettled(detail: Record<string, unknown>) {
      guestWindow.dispatchEvent(new CustomEvent("agent-native:screen-settled", { detail }));
    },
    postObjectSelection(data: unknown) {
      guestWindow.dispatchEvent(
        Object.assign(new Event("message"), {
          source: guestWindow,
          origin: guestWindow.location.origin,
          data: { type: "agentNative.selection", data },
        }),
      );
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
  };
}

function SelectionHarness({ visible }: { visible: boolean }) {
  const workspaceApp = useWorkspaceApp();
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <div className="flex h-screen flex-col">
          <AppSelectionChip
            scope="row7-thread"
            launcher={false}
            workspaceKey={workspaceApp ? shellAppKey(workspaceApp) : null}
          />
          <div className="relative min-h-0 flex-1">
            <WorkspaceAppHost
              environmentId={"env-1" as EnvironmentId}
              getConfig={getConfig}
              visible={visible}
            />
          </div>
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

it("proves Docs/Clips late nonempty selection rejection, hidden-tab stale isolation, and manual dismissal across hide/return through the real selection bridge", async () => {
  // Isolate Storage writes from sibling same-origin browser test iframes.
  const memory = new Map<string, string>();
  const storageSpies = [
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((k) => memory.get(k) ?? null),
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k, v) => void memory.set(k, v)),
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((k) => void memory.delete(k)),
    vi.spyOn(Storage.prototype, "clear").mockImplementation(() => memory.clear()),
  ];
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      native: {
        closeWorkspaceApps,
        closeWorkspaceApp,
        onAppMemoryPressure: () => () => {},
      },
    },
  });
  applyDispatchCatalog(builderCatalogInput);

  const docs = entries.find((e) => e.displayName === "Docs")!;
  const clips = entries.find((e) => e.displayName === "Clips")!;
  const docsKey = shellAppKey(docs);
  const clipsKey = shellAppKey(clips);
  const chip = () => document.querySelector<HTMLElement>("[data-app-selection]");

  try {
    await using screen = await render(<SelectionHarness visible />, { router: false });

    // 1. Mount Docs guest with real selection bridge and capture initial highlight.
    await act(async () => {
      await openWorkspaceApp(docs, "panel");
    });
    const docsGuest = loadedGuest(screen.container, docs);
    const docsSandbox = attachRealBridgeSandbox(docsGuest, {
      url: docs.url,
      title: "Q4 Launch Plan",
      screen: "Q4 Launch Plan v1",
    });
    docsSandbox.setHighlight("Follow up on pricing\nbefore Friday", false);
    await act(async () => {
      docsGuest.dispatchEvent(new Event("dom-ready"));
    });

    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(selectedItemForSend("row7-thread")?.metadata.text).toBe(
      "Follow up on pricing\nbefore Friday",
    );
    const activeSend = appViewContextForSend("Tighten this", null, "row7-thread", new Set(), {
      selectedItem: selectedItemForSend("row7-thread"),
    });
    expect(activeSend?.record.payload).toMatchObject({
      appId: "content",
      selection: expect.stringContaining("Follow up on pricing\\nbefore Friday"),
    });

    // 2. Manual dismissal removes chip and omits highlighted text from outgoing context.
    await page.getByRole("button", { name: "Remove Selected text from context" }).click();
    expect(chip()).toBeNull();
    expect(selectedItemForSend("row7-thread")).toBeNull();
    const dismissedSend = appViewContextForSend("Summarize doc", null, "row7-thread", new Set(), {
      selectedItem: selectedItemForSend("row7-thread"),
    });
    expect(dismissedSend?.record.payload).toMatchObject({
      appId: "content",
      selection: "",
    });

    // Repeated live-pane snapshot with a DOM change must not revive the dismissed chip.
    docsSandbox.setScreen("Q4 Launch Plan v2");
    docsSandbox.triggerMutation();
    await vi.waitFor(() =>
      expect(peekWorkspaceAppView()?.liveState).toContain("Q4 Launch Plan v2"),
    );
    expect(chip()).toBeNull();
    expect(selectedItemForSend("row7-thread")).toBeNull();

    // Opening New tab (visible=false) and pressing Escape (visible=true) keeps chip dismissed.
    await screen.rerender(<SelectionHarness visible={false} />);
    expect(currentAppSelection(docsKey)).toBeNull();
    expect(chip()).toBeNull();
    await screen.rerender(<SelectionHarness visible />);
    await vi.waitFor(() =>
      expect(currentAppSelection(docsKey)?.metadata.text).toBe(
        "Follow up on pricing\nbefore Friday",
      ),
    );
    expect(chip()).toBeNull();
    expect(selectedItemForSend("row7-thread")).toBeNull();

    // 3. Delayed nonempty Docs capture must be dropped when switching to Clips.
    const lateDocsTake = docsSandbox.holdNextLiveTake();
    const lateDocsDispose = docsSandbox.holdNextLiveDispose();
    docsSandbox.setHighlight("Late nonempty Docs passage");
    await lateDocsTake.started;

    await act(async () => {
      await openWorkspaceApp(clips, "panel");
    });
    const clipsGuest = loadedGuest(screen.container, clips);
    const clipsSandbox = attachRealBridgeSandbox(clipsGuest, {
      url: clips.url,
      title: "Checkout Demo",
      screen: "00:12 Walk through checkout",
    });
    await act(async () => {
      clipsGuest.dispatchEvent(new Event("dom-ready"));
      await Promise.resolve();
    });
    await lateDocsDispose.started;
    expect(currentAppSelection(docsKey)).toBeNull();
    expect(chip()).toBeNull();

    // Resolve the delayed nonempty Docs read while Docs is hidden behind Clips.
    await act(async () => {
      lateDocsTake.release();
      await Promise.resolve();
    });
    expect(currentAppSelection(docsKey)).toBeNull();
    expect(currentAppSelection(clipsKey)).toBeNull();
    expect(chip()).toBeNull();

    // Hidden-tab stale events on Docs before and after dispose must not leak into Clips.
    docsSandbox.setHighlight("Hidden Docs stale highlight");
    docsSandbox.triggerMutation();
    docsSandbox.postPaneMessage({
      type: "agent-native:selection-changed",
      selection: "Hidden Docs pushed selection",
    });
    docsSandbox.dispatchScreenSettled({ selection: "Hidden Docs settled selection" });
    docsSandbox.postObjectSelection({
      id: "hidden-block",
      documentId: "doc-1",
      kind: "block",
      title: "Hidden Docs block",
    });
    await act(async () => {
      lateDocsDispose.release();
      await Promise.resolve();
    });
    expect(currentAppSelection(docsKey)).toBeNull();
    expect(currentAppSelection(clipsKey)).toBeNull();
    expect(chip()).toBeNull();

    // 4. Clips captures and manually dismisses its own highlight without forgetting Docs' dismissal.
    clipsSandbox.setHighlight("Clips transcript excerpt");
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(selectedItemForSend("row7-thread")).toMatchObject({
      appId: "clips",
      appName: "Clips",
      metadata: { text: "Clips transcript excerpt" },
    });
    await page.getByRole("button", { name: "Remove Selected text from context" }).click();
    expect(chip()).toBeNull();
    expect(selectedItemForSend("row7-thread")).toBeNull();

    // 5. Pending nonempty Clips reads are dropped on return to Docs, and fresh Docs selection works.
    const lateClipsTake = clipsSandbox.holdNextLiveTake();
    const lateClipsChatTake = clipsSandbox.holdNextChatTake();
    clipsSandbox.setHighlight("Late nonempty Clips passage");
    clipsSandbox.postObjectSelection({
      id: "late-marker",
      documentId: "rec-1",
      kind: "marker",
      title: "Late clip marker",
    });
    await Promise.all([lateClipsTake.started, lateClipsChatTake.started]);

    // Return to Docs with its selection reset to the previously dismissed text first, then cleared/fresh.
    docsSandbox.setHighlight("Follow up on pricing\nbefore Friday", false);
    await act(async () => {
      await openWorkspaceApp(docs, "panel");
    });
    expect(currentAppSelection(clipsKey)).toBeNull();

    await act(async () => {
      lateClipsTake.release();
      lateClipsChatTake.release();
      await Promise.resolve();
    });
    expect(currentAppSelection(clipsKey)).toBeNull();
    await vi.waitFor(() =>
      expect(currentAppSelection(docsKey)?.metadata.text).toBe(
        "Follow up on pricing\nbefore Friday",
      ),
    );
    expect(chip()).toBeNull();
    expect(selectedItemForSend("row7-thread")).toBeNull();

    // Fresh Docs highlight after return attaches cleanly with full text.
    docsSandbox.setHighlight("Fresh Docs passage after return");
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(selectedItemForSend("row7-thread")).toMatchObject({
      appId: "content",
      appName: "Docs",
      metadata: { text: "Fresh Docs passage after return" },
    });
  } finally {
    await act(async () => {
      await closeSelectedWorkspaceApp();
    });
    publishHighlightedText(docsKey, "content", "Docs", "");
    publishHighlightedText(clipsKey, "clips", "Clips", "");
    publishAppSelection(docsKey, "content", "Docs", null);
    publishAppSelection(clipsKey, "clips", "Clips", null);
    applyDispatchCatalog(null);
    delete (window as { desktopBridge?: unknown }).desktopBridge;
    for (const spy of storageSpies) spy.mockRestore();
  }
});
