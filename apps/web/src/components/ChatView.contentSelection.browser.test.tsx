import { waitForProject, waitForThreadShell } from "~/state/entities";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  launchFakeThread,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { enableLauncherPreview } from "~/lib/appLauncher";
import { acquire, closeEditor, t3App, removeEditor } from "./launcher/library";
import "~/index.css";

vi.mock("./launcher/sourceClient", async (original) => ({
  ...(await original<typeof import("./launcher/sourceClient")>()),
  hasT3: true,
  source: async () => ({ version: "test" }),
}));
vi.mock("./launcher/T3Editor", () => ({ T3Editor: () => <div>Offline T3 fixture</div> }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{
      readonly ConnectionDriver: import("effect/Context").Key<
        unknown,
        import("../../test/fakeEnvironment").FakeDriver
      >;
    }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  applyDispatchCatalog,
  parseDispatchCatalog,
  shellAppKey,
  currentAppSelection,
  peekWorkspaceAppView,
  openWorkspaceApp,
  selectedWorkspaceAppKey,
  resolveWorkspaceApps,
} from "@agent-native/shell";
// id is faked.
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

// The fake guest reports the src it was given so readiness checks can reject the
// about:blank placeholder Electron emits before the real source loads.
Object.defineProperty(HTMLElement.prototype, "getURL", {
  configurable: true,
  value(this: Element) {
    return this.getAttribute("src") ?? "";
  },
});

// The first-paint probe runs in the guest. A browser fixture cannot paint an
// Electron document, so the default resolves the injected script as painted;
// tests that need to defer, reject, or hide the bridge override it per guest.
Object.defineProperty(HTMLElement.prototype, "executeJavaScript", {
  configurable: true,
  value: async () => true,
});

const getConfig = async (_environmentId: string, profileId: string) => ({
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

import { userEvent } from "vite-plus/test/browser";
import { rememberThreadLayout } from "~/appChatStore";
import { appViewContextForSend } from "~/lib/appViewContext";
import { hasSelectionChip, selectedItemForSend } from "~/lib/selectedItem";
it("keeps Content's attached text across a delayed switch, draft restore and an intentional clear", async () => {
  using _environment = installFakeEnvironment([], { acceptCommands: true });
  // Browser test files share one origin, and subscribeLocalStorageKey reacts to storage events from
  // other frames, so writes from this fixture would reshape launcher tabs in a file running beside it.
  const memory = new Map<string, string>();
  const spies = [
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((k) => memory.get(k) ?? null),
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k, v) => void memory.set(k, v)),
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((k) => void memory.delete(k)),
    vi.spyOn(Storage.prototype, "clear").mockImplementation(() => memory.clear()),
  ];
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const store = useComposerDraftStore.getState();
  const ref = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const ids = ["docs", "other"].map((v) => DraftId.make("content-" + v));
  for (const id of ids)
    store.setLogicalProjectDraftThreadId(id, ref, id, { threadId: ThreadId.make("thread-" + id) });
  enableLauncherPreview();
  await page.viewport(1460, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/draft/" + ids[0]] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(ref);
  const native = {
    onOpenApp: () => () => {},
    onOpenAppSettings: () => () => {},
    onOpenNativeSettings: () => () => {},
    closeWorkspaceApp,
    closeWorkspaceApps,
    onAppMemoryPressure: () => () => {},
  };
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      getClientPlatform: () => "darwin",
      onMenuAction: () => () => {},
      onThemeChanged: () => () => {},
      onOpenUrl: () => () => {},
      onWorkspaceChange: () => () => {},
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getLocalEnvironmentBootstrap: async () => null,
      getWindowZoomFactor: () => 1,
      onWindowZoomFactorChanged: () => () => {},
      native,
      preview: {
        getPreviewConfig: getConfig,
        setForwardedShortcuts: async () => {},
        setAnnotationTheme: async () => {},
        onPointerEvent: () => () => {},
        onStateChange: () => () => {},
        onOpenLink: () => () => {},
        onTunnelAccessRequest: () => () => {},
      },
      appShortcuts: { onOpen: () => () => {}, reportSelection: async () => {} },
    },
  });
  await act(() => applyDispatchCatalog(builderCatalogInput));
  const marker = (...args: unknown[]) => console.log("PROBE", JSON.stringify(args));
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const pick = page.getByTestId("app-pane-picker");
  const draft = (id: string) => store.getComposerDraft(id as never)?.prompt ?? "";
  const chip = () => document.querySelector<HTMLElement>("[data-app-selection]");
  const goto = async (id: string) => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId: id } });
    await expect.element(editor).toBeVisible();
  };
  const first = "Follow up with the design team about the pricing table\nbefore Friday's review.";
  const second = "Rewrite the intro so it names the launch date.";
  const stale = "Late text from the page the user already left";
  try {
    await act(async () => {
      await acquire(t3App, "open");
      closeEditor("t3");
    });
    const entry = entries.find((e) => e.displayName === "Docs")!;
    const key = shellAppKey(entry);
    await act(async () => {
      await openWorkspaceApp(entry, "panel");
    });
    await vi.waitFor(() => expect(loadedGuest(screen.container, entry)).toBeTruthy());
    const guest = loadedGuest(screen.container, entry);
    const url = guest.getAttribute("src");
    let snapshot: unknown;
    let token = "";
    Object.defineProperty(guest, "executeJavaScript", {
      configurable: true,
      value: async (code: string) => {
        if (code.includes("__agentNativeLivePane.take()")) return snapshot;
        const next = code.match(/"(agent-native:live-pane:[a-f0-9-]+)"/)?.[1];
        if (next && code.startsWith("(")) token = next;
        return true;
      },
    });
    const view = (highlight: string) => ({
      url,
      title: "Doc",
      selection: "",
      highlight,
      liveState: "Doc",
      tabId: "doc",
    });
    const publish = async (value: unknown) => {
      snapshot = value;
      await act(() => {
        guest.dispatchEvent(Object.assign(new Event("console-message"), { message: token }));
      });
    };
    await act(() => {
      guest.dispatchEvent(new Event("dom-ready"));
    });

    // 1. Generic label, full text attached.
    await publish(view(first));
    const attached = currentAppSelection(key);
    expect(attached?.metadata.text).toBe(first);
    expect(attached && hasSelectionChip(attached)).toBe(true);
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(chip()?.textContent).not.toContain("pricing");
    marker("generic chip", chip()?.textContent, attached?.metadata.text === first);
    await userEvent.click(editor);
    await userEvent.keyboard("Docs private draft");
    expect(draft(ids[0]!)).toBe("Docs private draft");

    // 2. A capture still pending when the user leaves for T3 must not come back.
    const held = Promise.withResolvers();
    await publish(held.promise);
    await btn("New tab").click();
    await expect.element(pick).toBeVisible();
    await pick.getByRole("button", { name: "T3", exact: true }).click();
    await expect.element(page.getByText("Offline T3 fixture")).toBeVisible();
    expect(attached && hasSelectionChip(attached)).toBe(false);
    expect(chip()).toBeNull();
    await act(async () => {
      held.resolve(view(stale));
      await Promise.resolve();
    });
    expect(currentAppSelection(key)).toBeNull();
    expect(peekWorkspaceAppView()).toBeNull();
    expect(chip()).toBeNull();
    marker("after late T3 resolve", currentAppSelection(key), chip());

    // 3. Back in Docs only fresh text counts, and the conversation's draft is intact.
    await page
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name: "Agent Native Docs", exact: true })
      .click();
    expect(currentAppSelection(key)).toBeNull();
    await expect.element(editor).toHaveTextContent("Docs private draft");
    await publish(view(second));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(second);
    marker("fresh after return", currentAppSelection(key)?.metadata.text);

    // 4. Another conversation retires the selection and restoring the route keeps only the draft.
    await goto(ids[1]!);
    expect(chip()).toBeNull();
    await goto(ids[0]!);
    await expect.element(editor).toHaveTextContent("Docs private draft");
    marker(
      "restored",
      selectedWorkspaceAppKey(),
      chip()?.textContent,
      currentAppSelection(key)?.metadata.text,
      draft(ids[0]!),
    );
    expect(chip()).toBeNull();
    expect(currentAppSelection(key)).toBeNull();
    await page
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name: "Agent Native Docs", exact: true })
      .click();
    await publish(view(second));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(second);

    // 5. Intentional clear stays cleared while the pane repeats the same snapshot.
    await vi.waitFor(() => expect(chip()).not.toBeNull());
    await page.getByRole("button", { name: "Remove Selected text from context" }).click();
    expect(chip()).toBeNull();
    const dismissed = currentAppSelection(key);
    expect(dismissed && hasSelectionChip(dismissed)).toBe(false);
    await publish(view(second));
    expect(chip()).toBeNull();
    const repeated = currentAppSelection(key);
    expect(repeated && hasSelectionChip(repeated)).toBe(false);
    marker("after clear + repeat", chip(), repeated && hasSelectionChip(repeated));
    marker("clear holds on same page", chip());

    // 6. A new selection after the page cleared its own brings the chip back with new text.
    await publish(view(""));
    await publish(view(first));
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Selected text"));
    expect(currentAppSelection(key)?.metadata.text).toBe(first);
    await expect.element(editor).toHaveTextContent("Docs private draft");
    expect(draft(ids[1]!)).toBe("");
    // Recent remounts the composer while the guest keeps its native selection.
    const mail = entries.find((e) => e.displayName === "Mail")!;
    const savedChat = async (name: string, app: typeof entry, prompt: string) => {
      const thread = threadWithHistory(name, 1);
      const threadRef = { environmentId: ENVIRONMENT_ID, threadId: thread.id };
      const scope = scopedThreadKey(threadRef);
      const tab = `workspace:${shellAppKey(app)}` as const;
      await act(() => {
        rememberThreadLayout(scope, { tabs: [tab], active: tab, chat: true });
        launchFakeThread(thread);
        store.setPrompt(threadRef, prompt);
      });
      expect(await waitForThreadShell(threadRef)).toBe(true);
      return {
        scope,
        async open() {
          await page.getByRole("button", { name: new RegExp("^Thread " + name + "\\b") }).click();
          await expect.element(editor).toHaveTextContent(prompt);
          await vi.waitFor(() => expect(selectedWorkspaceAppKey()).toBe(shellAppKey(app)));
        },
      };
    };
    const docsChat = await savedChat("saved-docs", entry, "Draft for Docs");
    const mailChat = await savedChat("saved-mail", mail, "Draft for Mail");
    await docsChat.open();
    await publish(view(second));
    const docsPayload = () =>
      appViewContextForSend("Summarize", null, docsChat.scope, new Set(), {
        selectedItem: selectedItemForSend(docsChat.scope),
      })?.record.payload;
    const selection = selectedItemForSend(docsChat.scope);
    expect(selection?.metadata.text).toBe(second);
    await btn("Remove Selected text from context").click();
    expect(selectedItemForSend(docsChat.scope)).toBeNull();
    for (let visit = 0; visit < 2; visit++) {
      await mailChat.open();
      expect(chip()).toBeNull();
      expect(selectedItemForSend(mailChat.scope)).toBeNull();
      await docsChat.open();
      await publish(view(second));
      expect(currentAppSelection(key)).toBe(selection);
      expect(chip()).toBeNull();
      expect(selectedItemForSend(docsChat.scope)).toBeNull();
      expect(docsPayload()).toMatchObject({ appId: "content", selection: "" });
    }
    await publish(view(""));
    await publish(view(second));
    expect(docsPayload()).toMatchObject({
      appId: "content",
      selection: expect.stringContaining(second),
    });
    expect(chip()?.textContent?.trim()).toBe("Selected text");
    expect(
      dispatchedCommands().filter((c) =>
        ["message.dispatch", "turn.start", "thread.turn.start"].includes(c.type),
      ),
    ).toHaveLength(0);
  } finally {
    delete (window as { desktopBridge?: unknown }).desktopBridge;
    closeEditor("t3");
    await removeEditor(t3App);
    for (const spy of spies) spy.mockRestore();
  }
});
