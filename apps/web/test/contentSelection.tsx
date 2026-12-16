import { waitForProject } from "~/state/entities";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, vi } from "vite-plus/test";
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
} from "./fakeEnvironment";
import { act, render } from "./render";
import { enableLauncherPreview } from "~/lib/appLauncher";
import "~/index.css";

import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  applyDispatchCatalog,
  parseDispatchCatalog,
  shellAppKey,
  openWorkspaceApp,
  resolveWorkspaceApps,
} from "@agent-native/shell";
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

export async function renderContentChat(prepare?: () => Promise<void>) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], { acceptCommands: true }));
  // Browser test files share one origin, and subscribeLocalStorageKey reacts to storage events from
  // other frames, so writes from this fixture would reshape launcher tabs in a file running beside it.
  const memory = new Map<string, string>();
  const spies = [
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((k) => memory.get(k) ?? null),
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((k, v) => void memory.set(k, v)),
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((k) => void memory.delete(k)),
    vi.spyOn(Storage.prototype, "clear").mockImplementation(() => memory.clear()),
  ];
  stack.defer(() => {
    for (const spy of spies) spy.mockRestore();
  });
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
  // AppRoot owns the memory router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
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
  stack.defer(() => {
    delete (window as { desktopBridge?: unknown }).desktopBridge;
  });
  await act(() => applyDispatchCatalog(builderCatalogInput));
  if (prepare) await act(prepare);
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

  const chip = () => document.querySelector<HTMLElement>("[data-app-selection]");
  const resources = stack.move();
  return {
    editor,
    router,
    ids,
    store,
    chip,
    entry,
    entries,
    key,
    publish,
    view,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}
export function expectNoMessages() {
  expect(
    dispatchedCommands().filter((c) =>
      ["message.dispatch", "turn.start", "thread.turn.start"].includes(c.type),
    ),
  ).toHaveLength(0);
}
