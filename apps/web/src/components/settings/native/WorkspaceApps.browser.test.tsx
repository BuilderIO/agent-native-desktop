import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  applyDispatchCatalog,
  parseDispatchCatalog,
  WorkspaceAppHost,
  WorkspaceAppSurface,
  WorkspaceAppLayout,
  SidebarApps,
  groupWorkspaceApps,
  type SidebarAppsLabels,
  shellAppKey,
  useWorkspaceApp,
  currentWorkspaceAppMode,
  currentAppSelection,
  peekWorkspaceAppView,
  openWorkspaceApp,
  reloadWorkspaceApp,
  rememberWorkspaceAppPage,
  showWorkspaceAppBesideChat,
  openWorkspaceAppSettings,
  workspaceAppSettingsRequestFor,
  closeWorkspaceApp as closeSelectedWorkspaceApp,
  forgetWorkspaceAppGuest,
  selectedWorkspaceAppKey,
  resolveWorkspaceApps,
  coldStartUrl,
  setPinnedApps,
  setOpenAppChatHandler,
  setWorkspaceAppMode,
  toggleWorkspaceAppChat,
} from "@agent-native/shell";
import { LAYOUT_PREFERENCES_KEY, layoutStorage } from "@agent-native/shell/layoutPreferences";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { setWorkspaceInstalled } from "../../launcher/library";
import { userEvent } from "vite-plus/test/browser";

import { resolveReopenAppChat } from "~/lib/appChat.logic";
import { PanelLayoutControls } from "~/components/chat/PanelLayoutControls";
import { AppPanePicker } from "~/components/launcher/AppPanePicker";
import { DraftId } from "~/composerDraftStore";
import { act, fakeTimers, render, stubGlobal } from "../../../../test/render";

import "~/index.css";

// Component fixture, not Electron acceptance: a real webview guest never mounts
// in this browser, so the DOM element is an inert custom tag and the per-guest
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
// The unsaved-changes probe is the one script that must not read as "true".
Object.defineProperty(HTMLElement.prototype, "executeJavaScript", {
  configurable: true,
  value: async (script?: string) => !script?.includes("beforeunload"),
});

// Let the buffered paint probe's microtask chain settle while inside act().
async function flushFirstPaint() {
  await act(async () => {
    await Promise.resolve();
  });
}

function installBuilderCatalog(): Disposable {
  applyDispatchCatalog(builderCatalogInput);
  return {
    [Symbol.dispose]() {
      applyDispatchCatalog(null);
    },
  };
}

function installBridge() {
  // Saved layout choices outlive a test; each test starts from a fresh record.
  window.localStorage.removeItem(LAYOUT_PREFERENCES_KEY);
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
}

// Captures the host's guest-destroyed listener so a test can drive the native
// broadcast the way the Electron main process does during teardown.
let closedListener: ((guestId: number) => void) | null = null;
function installObservableBridge() {
  closedListener = null;
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      native: {
        closeWorkspaceApps,
        closeWorkspaceApp,
        onWorkspaceAppClosed: (listener: (guestId: number) => void) => {
          closedListener = listener;
          return () => {
            if (closedListener === listener) closedListener = null;
          };
        },
        onAppMemoryPressure: () => () => {},
      },
    },
  });
}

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

function dispatchFail(guest: Element, isMainFrame: boolean, errorCode: number) {
  const event = new Event("did-fail-load");
  Object.assign(event, { isMainFrame, errorCode });
  guest.dispatchEvent(event);
}

function dispatchNavigation(guest: Element, url: string, httpResponseCode?: number) {
  const event = new Event("did-navigate");
  Object.assign(event, httpResponseCode === undefined ? { url } : { url, httpResponseCode });
  guest.dispatchEvent(event);
}

function dispatchStartNavigation(
  guest: Element,
  options: { url: string; isMainFrame: boolean; isInPlace: boolean },
) {
  const event = new Event("did-start-navigation");
  Object.assign(event, options);
  guest.dispatchEvent(event);
}

function dispatchStopLoading(guest: Element) {
  guest.dispatchEvent(new Event("did-stop-loading"));
}

function guestIdOf(guest: Element): number {
  return (guest as unknown as { getWebContentsId: () => number }).getWebContentsId();
}

function dispatchBlockedNavigation(guest: Element, kind: "blocked" | "preparation" | "timeout") {
  window.dispatchEvent(
    new CustomEvent("agent-native-app-navigation-error", {
      detail: { guestId: guestIdOf(guest), kind },
    }),
  );
}

function dispatchCloseBlocked(guest: Element) {
  window.dispatchEvent(
    new CustomEvent("agent-native-app-close-blocked", {
      detail: { guestId: guestIdOf(guest) },
    }),
  );
}

// The pending overlay must stay high-but-not-opaque so the native guest is not
// fully occluded while it paints. Parse the alpha out of whichever color form
// Chromium serializes the compiled opacity utility as: rgba(), oklab/oklch with
// a slash alpha, color(srgb ... / a), or the `transparent` keyword.
function computedBackgroundAlpha(color: string): number {
  const value = color.trim().toLowerCase();
  if (value === "transparent") return 0;
  const match =
    value.match(/\/\s*([0-9]*\.?[0-9]+)\s*(%?)\s*\)$/) ??
    value.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9]*\.?[0-9]+)\s*(%?)\s*\)$/);
  if (!match) return 1;
  const alpha = Number(match[1]);
  return match[2] === "%" ? alpha / 100 : alpha;
}

it("pre-mounts pinned guests hidden and reveals the same painted guests without a loading state", async () => {
  installBridge();
  using _timers = fakeTimers();
  const idle = vi.fn<(callback: IdleRequestCallback) => number>(() => 1);
  using _idle = stubGlobal("requestIdleCallback", idle);
  const [mail, calendar] = [entries[0]!, entries[1]!];
  const warmedGuestIds: number[] = [];
  setPinnedApps([calendar, mail]);
  try {
    await using screen = await render(
      <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
      { router: false },
    );
    const focusedBeforePreload = document.activeElement;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1499);
    });
    expect(screen.container.querySelector("webview")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      idle.mock.calls[0]![0]({ didTimeout: false, timeRemaining: () => 50 });
    });
    expect(shownSurfaceKey(screen.container)).toBeUndefined();
    expect(document.activeElement).toBe(focusedBeforePreload);
    const guests = [mail, calendar].map((entry) => {
      const surface = appSurface(screen.container, entry);
      expect(surface.inert).toBe(true);
      expect(getComputedStyle(surface.parentElement!).opacity).toBe("0");
      const guest = loadedGuest(screen.container, entry);
      expect(guest.getAttribute("partition")).toContain("agent-native-app");
      warmedGuestIds.push(guestIdOf(guest));
      return guest;
    });
    await act(async () => {
      for (const guest of guests) guest.dispatchEvent(new Event("dom-ready"));
    });
    await flushFirstPaint();

    for (const [index, entry] of [mail, calendar, mail].entries()) {
      const request = openWorkspaceApp(entry);
      expect(selectedWorkspaceAppKey()).toBe(shellAppKey(entry));
      await act(async () => {
        await request;
      });
      expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(entry));
      expect(loadedGuest(screen.container, entry)).toBe(guests[index % 2]);
      expect(visibleLoadingTakeover(screen.container)).toBeUndefined();
      expect(screen.container.querySelector('[role="progressbar"]')).toBeNull();
    }
  } finally {
    for (const id of warmedGuestIds) forgetWorkspaceAppGuest(id);
    setPinnedApps([]);
    layoutStorage.removeItem("agent-native:recent-workspace-apps:v1");
  }
});

it("keeps Mail mounted while switching Mail to Calendar and back", async () => {
  installBridge();
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );

  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  const mail = screen.container.querySelector("webview");
  expect(mail).not.toBeNull();
  const mailSrc = mail!.getAttribute("src");

  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  expect(screen.container.querySelectorAll("webview")).toHaveLength(2);

  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- this browser fixture measures the synchronous retained switch the design promises under 100ms.
  const started = performance.now();
  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- same measurement.
  expect(performance.now() - started).toBeLessThan(100);

  const active = [...screen.container.querySelectorAll("webview")].find(
    (element) => element.getAttribute("src") === mailSrc,
  );
  expect(active?.isSameNode(mail)).toBe(true);
  expect(active?.closest("[aria-hidden='true']")).toBeNull();
  expect(
    [...screen.container.querySelectorAll("webview")].filter(
      (element) => element.getAttribute("src") === mailSrc,
    ),
  ).toHaveLength(1);
  expect(closeWorkspaceApps).not.toHaveBeenCalled();
  expect(closeWorkspaceApp).not.toHaveBeenCalled();
});

it("keeps an existing guest wrapper in place when a warm switch reorders the retained cache", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const mailWrapper = appSurface(screen.container, mail).parentElement!;
  const host = mailWrapper.parentElement!;
  const mailGuest = loadedGuest(screen.container, mail);

  // A moved host wrapper detaches an Electron <webview> guest even though the DOM
  // node identity survives, so observe the host's own child list. Opening Calendar
  // inserts its wrapper before Mail in intrinsic key order; the warm switches then
  // churn the least-recently-used cache without any visible reorder.
  const detached: Node[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) detached.push(...record.removedNodes);
  });
  observer.observe(host, { childList: true });

  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  for (const record of observer.takeRecords()) detached.push(...record.removedNodes);
  observer.disconnect();

  expect(detached.filter((node) => node === mailWrapper)).toHaveLength(0);
  expect(detached).toHaveLength(0);
  expect(appSurface(screen.container, mail).querySelector("webview")?.isSameNode(mailGuest)).toBe(
    true,
  );
  expect(closeWorkspaceApps).not.toHaveBeenCalled();
  expect(closeWorkspaceApp).not.toHaveBeenCalled();
});

const SIDEBAR_APPS_LABELS: SidebarAppsLabels = {
  apps: "Apps",
  pinned: "Pinned",
  pinnedHint: "Apps you pinned, from any workspace",
  pin: (entry) => `Pin ${entry.displayName}`,
  unpin: (entry) => `Unpin ${entry.displayName}`,
  pinTooltip: "Pin",
  unpinTooltip: "Unpin",
  manage: (workspace) => `Manage ${workspace}`,
  manageTooltip: "Manage workspace",
  noApps: "No apps in this workspace yet",
};

function SelectedCatalog() {
  const selected = useWorkspaceApp();
  return (
    <SidebarApps
      groups={groupWorkspaceApps(entries, [], [])}
      labels={SIDEBAR_APPS_LABELS}
      isPinned={() => false}
      onTogglePin={() => undefined}
      onManageWorkspace={() => undefined}
      renderTooltip={(_label, control) => control}
      onOpen={(entry) => void openWorkspaceApp(entry, "fullPage")}
      selectedKey={selected ? shellAppKey(selected) : null}
    />
  );
}

it("opens sidebar apps full-page and highlights clicks and host selection changes", async () => {
  installBridge();
  await openWorkspaceApp(entries[0]!, "panel");
  await using screen = await render(<SelectedCatalog />, { router: false });
  const mail = screen.getByRole("button", { name: "Agent-Native Mail", exact: true });
  await mail.click();
  expect(currentWorkspaceAppMode()).toBe("fullPage");
  await expect.element(mail).toHaveAttribute("aria-current", "page");
  await expect.element(mail).toHaveClass("bg-sidebar-row-active");
  const calendar = screen.getByRole("button", { name: "Agent-Native Calendar", exact: true });
  await calendar.click();
  expect(currentWorkspaceAppMode()).toBe("fullPage");
  await expect.element(calendar).toHaveAttribute("aria-current", "page");
  await expect.element(mail).not.toHaveAttribute("aria-current");
  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  await expect.element(mail).toHaveAttribute("aria-current", "page");
  await expect.element(calendar).not.toHaveAttribute("aria-current");
});

it("renders an app with an older bridge without per-guest cache support", async () => {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { native: { closeWorkspaceApps: async () => true } },
  });
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  const guest = screen.container.querySelector("webview");
  expect(guest?.getAttribute("src")).toBe(entries[1]!.url);
});

it("starts partition setup while hosted workspace sync is still in flight", async () => {
  let resolveSync!: () => void;
  const sync = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveSync = resolve;
      }),
  );
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      native: { closeWorkspaceApps, closeWorkspaceApp },
      hostedWorkspaces: { sync },
    },
  });
  const config = vi.fn(getConfig);
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={config} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[0]!);
    await Promise.resolve();
  });
  expect(sync).toHaveBeenCalled();
  expect(config).toHaveBeenCalled();
  await act(async () => {
    resolveSync();
    await Promise.resolve();
  });
  expect(loadedGuest(screen.container, entries[0]!).getAttribute("partition")).toContain(
    "agent-native-app",
  );
});

it("keeps the loading status through DOM readiness and hides it only after first paint", async () => {
  installBridge();
  const entry = entries[0]!;
  let resolvePaint!: (value: boolean) => void;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: (code: string) =>
      code.includes("PerformanceObserver")
        ? new Promise<boolean>((resolve) => {
            resolvePaint = resolve;
          })
        : Promise.resolve(true),
  });
  // The native guest keeps its real source; readiness never comes from the attribute alone.
  expect(guest.getAttribute("src")).toBe(coldStartUrl(entry));
  expect(
    appSurface(screen.container, entry).querySelector('[role="status"]')?.textContent,
  ).toContain(`Loading ${entry.displayName}`);

  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  // DOM readiness alone is not readiness: the overlay stays until a paint lands.
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).not.toBeNull();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();

  await act(async () => {
    resolvePaint(true);
    await Promise.resolve();
  });
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
});

it("completes readiness on did-finish-load when dom-ready never arrives", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).not.toBeNull();
  await act(async () => {
    guest.dispatchEvent(new Event("did-finish-load"));
    await Promise.resolve();
  });
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it("shows an honest Retry instead of a blank pane when the guest cannot confirm paint", async () => {
  installBridge();
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "executeJavaScript")!;
  using _execute = {
    [Symbol.dispose]() {
      Object.defineProperty(HTMLElement.prototype, "executeJavaScript", descriptor);
    },
  };
  Object.defineProperty(HTMLElement.prototype, "executeJavaScript", {
    configurable: true,
    value: undefined,
  });
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  const alert = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(`Unable to confirm ${entry.displayName}`);
  expect(alert?.querySelector("button")?.textContent).toBe("Retry");
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it("reports a visible Retry when a guest that reported readiness never paints", async () => {
  using _timers = fakeTimers();
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: () => new Promise<boolean>(() => {}),
  });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).not.toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  const alert = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(entry.displayName);
  expect(alert?.querySelector("button")?.textContent).toBe("Retry");
});

it("keeps a preloaded surface hidden without probing paint until its first reveal", async () => {
  installBridge();
  const entry = entries[0]!;
  // This fixture drives a standalone surface, without navigation.
  await using screen = await render(
    <WorkspaceAppSurface
      entry={entry}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      active={false}
      visible={false}
    />,
    { router: false },
  );
  using _timers = fakeTimers();
  const guest = loadedGuest(screen.container, entry);
  const execute = vi.fn(async (_code: string) => true);
  Object.defineProperty(guest, "executeJavaScript", { configurable: true, value: execute });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(execute.mock.calls.some(([code]) => code.includes("PerformanceObserver"))).toBe(false);
  expect(execute.mock.calls.some(([code]) => code.includes("const next = true"))).toBe(true);
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
  await screen.rerender(
    <WorkspaceAppSurface
      entry={entry}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      active
      visible
    />,
  );
  await flushFirstPaint();
  expect(execute.mock.calls.some(([code]) => code.includes("PerformanceObserver"))).toBe(true);
  expect(execute.mock.calls.some(([code]) => code.includes("const next = false"))).toBe(true);
  expect(loadedGuest(screen.container, entry)).toBe(guest);
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it.each(["Clips", "Docs"])(
  "keeps New tab and Retry usable after %s fails to load",
  async (name) => {
    installBridge();
    using _catalog = installBuilderCatalog();
    const app = entries.find((entry) => entry.displayName === name)!;
    for (const entry of entries) {
      if (!["clips", "design", "content-2"].includes(entry.catalogId ?? "")) continue;
      setWorkspaceInstalled(entry, true);
      onTestFinished(() => {
        setWorkspaceInstalled(entry, false);
      });
    }
    const dismiss = vi.fn();
    const pane = (picker: boolean) => (
      <div className="relative h-96 w-full">
        {picker ? (
          <div className="absolute inset-0 z-10 bg-background">
            <GTProvider translations={{ en: {} }} locale="en">
              <AppPanePicker onDismiss={dismiss} />
            </GTProvider>
          </div>
        ) : null}
        <WorkspaceAppHost
          showHeader={false}
          environmentId={"env-1" as EnvironmentId}
          getConfig={getConfig}
          visible={!picker}
        />
      </div>
    );
    await using screen = await render(pane(false));
    await act(async () => {
      await openWorkspaceApp(app);
    });
    const guest = loadedGuest(screen.container, app);
    // A real Electron guest can keep receiving keys behind the error overlay.
    const focusableGuest = guest as HTMLElement;
    focusableGuest.tabIndex = 0;
    focusableGuest.focus();
    expect(document.activeElement).toBe(guest);
    const reload = vi.fn();
    Object.assign(guest, { reload });
    await act(async () => {
      dispatchFail(guest, true, -106);
    });
    const retry = appSurface(screen.container, app).querySelector<HTMLButtonElement>(
      '[role="alert"] button',
    )!;
    expect(retry.textContent).toBe("Retry");
    expect(document.activeElement).not.toBe(guest);
    for (let attempt = 0; attempt < 2; attempt++) {
      await screen.rerender(pane(true));
      for (const name of ["Agent-Native Clips", "Agent-Native Design", "Agent-Native Docs"]) {
        const tile = screen.getByRole("button", { name }).element();
        const { x, y, width, height } = tile.getBoundingClientRect();
        expect(tile.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
      }
      await userEvent.keyboard("{Escape}");
      expect(dismiss).toHaveBeenCalledTimes(attempt + 1);
      expect(retry.closest("[inert]")).not.toBeNull();
      await screen.rerender(pane(false));
      expect(loadedGuest(screen.container, app)).toBe(guest);
      focusableGuest.focus();
      expect(document.activeElement).not.toBe(guest);
      expect(retry.closest("[inert]")).toBeNull();
      const bounds = retry.getBoundingClientRect();
      expect(
        retry.contains(
          document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
        ),
      ).toBe(true);
    }
    await userEvent.click(retry);
    expect(reload).toHaveBeenCalledOnce();
    expect(focusableGuest.inert).toBe(false);
    await act(async () => {
      await closeSelectedWorkspaceApp();
    });
  },
);

it.each(["reload", "switch", "back", "aborted"] as const)(
  "drops the previous screen on %s even at the same address",
  async (change) => {
    installBridge();
    using _catalog = installBuilderCatalog();
    const design = entries.find((e) => e.catalogId === "design")!;
    const clips = entries.find((e) => e.catalogId === "clips")!;
    await using screen = await render(
      <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
      { router: false },
    );
    await act(async () => {
      await openWorkspaceApp(design, "panel");
    });
    const guest = loadedGuest(screen.container, design);
    const url = guest.getAttribute("src")!;
    let token = "";
    let snapshot: unknown;
    Object.defineProperty(guest, "executeJavaScript", {
      value: async (code: string) => {
        if (code.includes("__agentNativeLivePane.take()")) return snapshot;
        const next = code.match(/"(agent-native:live-pane:[a-f0-9-]+)"/)?.[1];
        if (next && code.startsWith("(")) token = next;
        return true;
      },
    });
    const publish = async (value: unknown) => {
      snapshot = value;
      await act(async () => {
        guest.dispatchEvent(Object.assign(new Event("console-message"), { message: token }));
      });
    };
    const view = (text: string) => ({
      url,
      title: text,
      selection: "",
      highlight: text,
      liveState: text,
      tabId: text,
    });
    await act(async () => {
      guest.dispatchEvent(new Event("dom-ready"));
    });
    await publish(view("old-design"));
    expect(peekWorkspaceAppView()?.liveState).toContain("old-design");
    expect(currentAppSelection(shellAppKey(design))?.title).toBe("old-design");
    const held = Promise.withResolvers<unknown>();
    await publish(held.promise);
    if (change === "switch") {
      await act(async () => {
        await openWorkspaceApp(clips, "panel");
      });
      await act(async () => {
        loadedGuest(screen.container, clips).dispatchEvent(new Event("dom-ready"));
      });
      expect(peekWorkspaceAppView()?.appId).toBe("clips");
      await act(async () => {
        await openWorkspaceApp(design, "panel");
      });
    } else if (change === "reload" || change === "aborted") {
      await act(async () => {
        dispatchStartNavigation(guest, { url, isMainFrame: true, isInPlace: false });
        if (change === "aborted") dispatchStopLoading(guest);
        else dispatchNavigation(guest, url, 200);
      });
    } else {
      await act(async () => {
        for (const dest of [url + "/other", url]) {
          guest.setAttribute("src", dest);
          guest.dispatchEvent(
            Object.assign(new Event("did-navigate-in-page"), { url: dest, isMainFrame: true }),
          );
        }
      });
    }
    expect(peekWorkspaceAppView()?.liveState).toBeUndefined();
    expect(peekWorkspaceAppView()?.tabId).toBeUndefined();
    expect(currentAppSelection(shellAppKey(design))).toBeNull();
    if (change === "reload")
      await act(async () => {
        guest.dispatchEvent(new Event("dom-ready"));
      });
    await publish(view("new-design"));
    expect(peekWorkspaceAppView()?.liveState).toContain("new-design");
    await act(async () => {
      held.resolve(view("late-design"));
    });
    expect(peekWorkspaceAppView()?.liveState).toBe("new-design");
    expect(currentAppSelection(shellAppKey(design))?.title).toBe("new-design");
    await act(async () => {
      await closeSelectedWorkspaceApp();
    });
  },
);

it("keeps a ready guest mounted without replaying loading on an away/back switch", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const mailGuest = loadedGuest(screen.container, mail);
  const reload = vi.fn();
  (mailGuest as unknown as { reload: () => void }).reload = reload;
  await act(async () => {
    mailGuest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, mail).querySelector('[role="status"]')).toBeNull();

  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await act(async () => {
    loadedGuest(screen.container, calendar).dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  await act(async () => {
    await openWorkspaceApp(mail);
  });

  expect(appSurface(screen.container, mail).querySelector("webview")?.isSameNode(mailGuest)).toBe(
    true,
  );
  expect(appSurface(screen.container, mail).querySelector('[role="status"]')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

function crashGuest(guest: Element) {
  guest.dispatchEvent(new Event("render-process-gone"));
}

async function readyGuest(container: HTMLElement, entry: (typeof entries)[number]) {
  await act(async () => {
    loadedGuest(container, entry).dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
}

it("reloads a guest whose renderer crashed in front without waiting on its script", async () => {
  installBridge();
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  const reload = vi.fn();
  let dead = false;
  const execute = vi.fn(() => (dead ? new Promise<never>(() => {}) : Promise.resolve(true)));
  Object.assign(guest, { reload });
  Object.defineProperty(guest, "executeJavaScript", { configurable: true, value: execute });
  await readyGuest(screen.container, mail);
  expect(appSurface(screen.container, mail).querySelector('[role="status"]')).toBeNull();
  const scripts = execute.mock.calls.length;

  dead = true;
  await act(async () => {
    crashGuest(guest);
  });
  expect(reload).toHaveBeenCalledOnce();
  expect(execute.mock.calls.length).toBe(scripts);
  // The dead page is covered by the loading state, never left as a blank pane.
  expect(appSurface(screen.container, mail).querySelector('[role="status"]')).not.toBeNull();
});

it("reloads a guest whose renderer crashed behind another app", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const mailGuest = loadedGuest(screen.container, mail);
  const reload = vi.fn();
  Object.assign(mailGuest, { reload });
  await readyGuest(screen.container, mail);
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await readyGuest(screen.container, calendar);

  await act(async () => {
    crashGuest(mailGuest);
  });
  expect(reload).toHaveBeenCalledOnce();
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  expect(loadedGuest(screen.container, mail)).toBe(mailGuest);
  // The reloaded page is not revealed until it paints, so the dead pane is never shown.
  expect(shownSurfaceKey(screen.container)).not.toBe(shellAppKey(mail));
  await readyGuest(screen.container, mail);
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));
  expect(appSurface(screen.container, mail).querySelector('[role="status"]')).toBeNull();
});

it("offers Retry for a crash loop and reloads the dead pane when the app is opened again", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  const reload = vi.fn();
  Object.assign(guest, { reload });
  await readyGuest(screen.container, mail);
  await act(async () => {
    crashGuest(guest);
    crashGuest(guest);
  });
  // The first crash reloads on its own; a second one right after only offers Retry.
  expect(reload).toHaveBeenCalledOnce();
  const alert = appSurface(screen.container, mail).querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("stopped unexpectedly");
  expect(alert?.querySelector("button")?.textContent).toBe("Retry");

  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  expect(reload).toHaveBeenCalledTimes(2);
  expect(appSurface(screen.container, mail).querySelector('[role="alert"]')).toBeNull();
});

it("moves keyboard focus onto Retry when the active pane's guest keeps crashing", async () => {
  installBridge();
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  Object.assign(guest, { reload: vi.fn() });
  await readyGuest(screen.container, mail);
  const sidebar = document.createElement("button");
  document.body.append(sidebar);
  sidebar.focus();
  try {
    await act(async () => {
      crashGuest(guest);
      crashGuest(guest);
    });
    const retry = appSurface(screen.container, mail).querySelector<HTMLButtonElement>(
      '[role="alert"] button',
    )!;
    expect(retry.textContent).toBe("Retry");
    expect(document.activeElement).toBe(retry);
  } finally {
    sidebar.remove();
  }
});

it.each([
  [
    "the chat composer",
    () => {
      const editor = document.createElement("div");
      editor.setAttribute("data-testid", "composer-editor");
      editor.setAttribute("contenteditable", "true");
      editor.tabIndex = 0;
      return editor;
    },
  ],
  [
    "an open dialog",
    () => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const field = document.createElement("button");
      dialog.append(field);
      return dialog;
    },
  ],
])("leaves keyboard focus in %s when the guest keeps crashing", async (_name, build) => {
  installBridge();
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  Object.assign(guest, { reload: vi.fn() });
  await readyGuest(screen.container, mail);
  const owner = build();
  document.body.append(owner);
  const target = owner.getAttribute("role") === "dialog" ? owner.querySelector("button")! : owner;
  target.focus();
  expect(document.activeElement).toBe(target);
  try {
    await act(async () => {
      crashGuest(guest);
      crashGuest(guest);
    });
    expect(
      appSurface(screen.container, mail).querySelector('[role="alert"] button')?.textContent,
    ).toBe("Retry");
    expect(document.activeElement).toBe(target);
  } finally {
    owner.remove();
  }
});

it("does not take focus for a crashed pane that is behind another app", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const mailGuest = loadedGuest(screen.container, mail);
  Object.assign(mailGuest, { reload: vi.fn() });
  await readyGuest(screen.container, mail);
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  await readyGuest(screen.container, calendar);
  const sidebar = document.createElement("button");
  document.body.append(sidebar);
  sidebar.focus();
  try {
    await act(async () => {
      crashGuest(mailGuest);
      crashGuest(mailGuest);
    });
    const retry = appSurface(screen.container, mail).querySelector<HTMLButtonElement>(
      '[role="alert"] button',
    )!;
    expect(retry.textContent).toBe("Retry");
    expect(document.activeElement).toBe(sidebar);
  } finally {
    sidebar.remove();
  }
});

it("keeps a painted page visible behind a progress bar across cross-document navigations and ignores stale paints", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const status = () => appSurface(screen.container, entry).querySelector('[role="progressbar"]');
  const overlay = () => appSurface(screen.container, entry).querySelector('[role="status"]');

  // The first document paints and the loader clears.
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(status()).toBeNull();

  // Same-document and subframe navigations leave the painted document up.
  await act(async () => {
    dispatchStartNavigation(guest, {
      url: `${entry.url}#step`,
      isMainFrame: true,
      isInPlace: true,
    });
    dispatchStartNavigation(guest, {
      url: "https://subframe.example/",
      isMainFrame: false,
      isInPlace: false,
    });
  });
  expect(status()).toBeNull();

  const paints: Array<(value: boolean) => void> = [];
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: (code: string) =>
      code.includes("PerformanceObserver")
        ? new Promise<boolean>((resolve) => paints.push(resolve))
        : Promise.resolve(true),
  });

  // The app redirects to sign-in: the painted page stays up with a thin progress
  // bar, never the blocking loader, until the new document paints.
  await act(async () => {
    dispatchStartNavigation(guest, {
      url: "https://sign-in.example/",
      isMainFrame: true,
      isInPlace: false,
    });
  });
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();

  // The sign-in document reports DOM ready and starts a deferred probe.
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(paints).toHaveLength(1);

  // A second redirect starts before that probe resolves.
  await act(async () => {
    dispatchStartNavigation(guest, {
      url: "https://sign-in.example/step-2",
      isMainFrame: true,
      isInPlace: false,
    });
  });
  // The stale sign-in probe cannot clear the loader.
  await act(async () => {
    paints[0]!(true);
    await Promise.resolve();
  });
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();

  // The final document paints and hides the loader.
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(paints).toHaveLength(2);
  await act(async () => {
    paints[1]!(true);
  });
  await flushFirstPaint();
  expect(status()).toBeNull();
});

it("restores a painted document when an aborted cross-document navigation stops loading", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const status = () => appSurface(screen.container, entry).querySelector('[role="progressbar"]');
  const overlay = () => appSurface(screen.container, entry).querySelector('[role="status"]');

  // The first document paints and the loader clears.
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(status()).toBeNull();

  // A cross-document navigation shows the progress bar, then aborts (window.stop()
  // or a download) without committing, leaving the painted document on screen.
  await act(async () => {
    dispatchStartNavigation(guest, {
      url: "https://sign-in.example/",
      isMainFrame: true,
      isInPlace: false,
    });
  });
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();
  await act(async () => {
    dispatchFail(guest, true, -3);
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();

  // The settled current document is probed again and restores the painted view.
  await act(async () => {
    dispatchStopLoading(guest);
  });
  await flushFirstPaint();
  expect(status()).toBeNull();
});

it("fences a late probe from a superseded aborted navigation", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const status = () => appSurface(screen.container, entry).querySelector('[role="progressbar"]');
  const overlay = () => appSurface(screen.container, entry).querySelector('[role="status"]');
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(status()).toBeNull();

  const paints: Array<(value: boolean) => void> = [];
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: (code: string) =>
      code.includes("PerformanceObserver")
        ? new Promise<boolean>((resolve) => paints.push(resolve))
        : Promise.resolve(true),
  });

  await act(async () => {
    dispatchStartNavigation(guest, {
      url: "https://sign-in.example/",
      isMainFrame: true,
      isInPlace: false,
    });
  });
  // The abort's stopped-loading starts a probe of the current document.
  await act(async () => {
    dispatchStopLoading(guest);
  });
  await flushFirstPaint();
  expect(paints).toHaveLength(1);
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();

  // A superseding navigation fences that probe, so its late paint is ignored.
  await act(async () => {
    dispatchStartNavigation(guest, {
      url: "https://sign-in.example/step-2",
      isMainFrame: true,
      isInPlace: false,
    });
  });
  await act(async () => {
    paints[0]!(true);
    await Promise.resolve();
  });
  await flushFirstPaint();
  expect(status()).not.toBeNull();
  expect(overlay()).toBeNull();

  // The superseding navigation settles and its own probe paints.
  await act(async () => {
    dispatchStopLoading(guest);
  });
  await flushFirstPaint();
  expect(paints).toHaveLength(2);
  await act(async () => {
    paints[1]!(true);
  });
  await flushFirstPaint();
  expect(status()).toBeNull();
});

// Run the actual guest code against an isolated document. A replacement commits like Electron.
async function mountDesignDocument(guest: Element, saved: string) {
  const page = document.implementation.createHTMLDocument();
  const navigation = new EventTarget();
  const replace = vi.fn((url: string) => {
    guest.setAttribute("src", url);
    dispatchNavigation(guest, url, 200);
  });
  Object.defineProperty(guest, "executeJavaScript", {
    value: async (script: string) => {
      if (!script.includes("data-access-state")) return true;
      return new Function("document", "location", "window", `return ${script}`)(
        page,
        { href: saved, replace },
        {
          navigation,
          setTimeout: window.setTimeout.bind(window),
          clearTimeout: window.clearTimeout.bind(window),
        },
      );
    },
  });
  await act(async () => {
    dispatchNavigation(guest, saved, 200);
    guest.dispatchEvent(new Event("dom-ready"));
    guest.dispatchEvent(new Event("did-finish-load"));
  });
  return { page, replace, navigation };
}

it.each(["design", "visual-edit"])(
  "recovers a missing restored Design %s editor when switching from Clips",
  async (route) => {
    installBridge();
    using _catalog = installBuilderCatalog();
    const design = entries.find((entry) => entry.catalogId === "design")!;
    const clips = entries.find((entry) => entry.catalogId === "clips")!;
    const other = { ...design, workspaceId: "other-workspace" };
    const base = design.url.replace(/\/$/, "");
    const saved = base + "/" + route + "/deleted?screen=one#canvas";
    const valid = base + "/design/kept";
    const home = base + "/home";
    rememberWorkspaceAppPage(design, saved);
    rememberWorkspaceAppPage(other, valid);
    rememberWorkspaceAppPage(clips, clips.url + "/record");
    await using screen = await render(
      <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
      { router: false },
    );
    await act(async () => {
      await openWorkspaceApp(clips);
    });
    await act(async () => {
      loadedGuest(screen.container, clips).dispatchEvent(new Event("dom-ready"));
      await openWorkspaceApp(design);
    });
    const guest = loadedGuest(screen.container, design);
    expect(guest.getAttribute("src")).toBe(saved);
    const { page, replace, navigation } = await mountDesignDocument(guest, saved);
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), {
        navigationType: "replace",
        destination: { url: saved },
      }),
    );
    expect(replace).not.toHaveBeenCalled();
    await act(async () => {
      page.body.appendChild(page.createElement("main")).dataset.accessState = "missing";
    });
    expect(replace.mock.calls).toEqual([[home]]);
    expect(coldStartUrl(design)).toBe(home);
    expect(coldStartUrl(other)).toBe(valid);
    expect(coldStartUrl(clips)).toBe(clips.url + "/record");
    await act(async () => {
      await closeSelectedWorkspaceApp();
    });

    await screen.rerender(
      <WorkspaceAppSurface
        entry={design}
        environmentId={"env-1" as EnvironmentId}
        getConfig={getConfig}
      />,
    );
    expect(loadedGuest(screen.container, design).getAttribute("src")).toBe(home);
  },
);

it.each([
  "editor",
  "denied",
  "signed-out",
  "navigation",
  "navigation before readiness",
  "setup",
  "explicit link",
] as const)("leaves a saved Design page alone after %s", async (state) => {
  installBridge();
  using _catalog = installBuilderCatalog();
  const design = entries.find((app) => app.catalogId === "design")!;
  const entry = state === "explicit link" ? design : { ...design, workspaceId: "other-workspace" };
  const path = "/design/kept";
  const saved = entry.url + path;
  rememberWorkspaceAppPage(entry, saved);
  if (state === "explicit link") {
    await closeSelectedWorkspaceApp();
    expect(await showWorkspaceAppBesideChat(entry, saved)).toBe(true);
  }
  await using screen = await render(
    <WorkspaceAppSurface
      entry={entry}
      setupPath={state === "setup" ? path : undefined}
      environmentId={"env-2" as EnvironmentId}
      getConfig={getConfig}
    />,
    { router: false },
  );
  const guest = loadedGuest(screen.container, entry);
  expect(guest.getAttribute("src")).toBe(saved);
  const newer = entry.url + "/design/newer";
  if (state === "navigation before readiness") {
    // A newer navigation wins even if the user then returns to the exact same URL.
    await act(async () => dispatchNavigation(guest, newer, 200));
  }
  const { page, replace, navigation } = await mountDesignDocument(guest, saved);
  await act(async () => {
    if (state === "navigation") {
      navigation.dispatchEvent(new Event("navigate"));
      guest.setAttribute("src", newer);
      guest.dispatchEvent(
        Object.assign(new Event("did-navigate-in-page"), { url: newer, isMainFrame: true }),
      );
    } else if (state === "editor" || state === "denied" || state === "signed-out") {
      const root = page.body.appendChild(page.createElement("main"));
      if (state === "editor") root.dataset.designEditor = "";
      else root.dataset.accessState = state;
    }
  });
  // A later missing marker cannot take over an already settled or superseded page.
  await act(async () => {
    page.body.replaceChildren();
    page.body.appendChild(page.createElement("main")).dataset.accessState = "missing";
  });
  expect(replace).not.toHaveBeenCalled();
  expect(coldStartUrl(entry)).toBe(state === "navigation" ? newer : saved);
  if (state === "explicit link")
    await act(async () => {
      await closeSelectedWorkspaceApp();
    });
});

it("clears the Meetings loader after reopening a note and after App Reload", async () => {
  installBridge();
  using _catalog = installBuilderCatalog();
  const meetings = entries.find((entry) => entry.catalogId === "meeting-notes-2")!;
  const noteUrl = new URL("meeting/qa-note", meetings.url.replace(/\/$/, "") + "/").href;
  const surface = (entry: typeof meetings) => (
    <WorkspaceAppSurface
      entry={entry}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
    />
  );
  // Drive the shell surface directly so a catalog refresh can replace its entry mid-probe.
  await using screen = await render(surface(meetings), { router: false });
  await act(async () => {
    await openWorkspaceApp(meetings);
    rememberWorkspaceAppPage(meetings, noteUrl);
    await closeSelectedWorkspaceApp();
  });
  await screen.rerender(<div />);
  await act(async () => {
    // The native Nub selects Meetings and targets the active note.
    await openWorkspaceApp(meetings);
  });
  await screen.rerender(surface(meetings));
  const guest = loadedGuest(screen.container, meetings);
  expect(guest.getAttribute("src")).toBe(noteUrl);
  const loader = () => appSurface(screen.container, meetings).querySelector('[role="status"]');
  const initialPaint = deferPaint(guest);
  await act(async () => {
    dispatchNavigation(guest, noteUrl, 200);
    guest.dispatchEvent(new Event("dom-ready"));
    guest.dispatchEvent(new Event("did-finish-load"));
    dispatchStopLoading(guest);
  });
  expect(loader()?.textContent).toContain("Loading Meetings");
  await screen.rerender(surface({ ...meetings }));
  await act(async () => initialPaint(true));
  expect(loader()).toBeNull();

  const reloadPaint = deferPaint(guest);
  Object.defineProperty(guest, "reload", {
    value: () => {
      dispatchStartNavigation(guest, { url: noteUrl, isMainFrame: true, isInPlace: false });
      dispatchNavigation(guest, noteUrl, 200);
      guest.dispatchEvent(new Event("dom-ready"));
      dispatchStopLoading(guest);
    },
  });
  await act(async () => {
    expect(reloadWorkspaceApp()).toBe(true);
  });
  await vi.waitFor(() => expect(loader()?.textContent).toContain("Loading Meetings"));
  await screen.rerender(surface({ ...meetings }));
  await act(async () => reloadPaint(true));
  expect(loader()).toBeNull();
  expect(loadedGuest(screen.container, meetings)).toBe(guest);
  await act(async () => {
    await closeSelectedWorkspaceApp();
  });
});

it("uncovers a painted Meetings note whose document never finishes loading", async () => {
  installBridge();
  const paints = new Map<number, (painted: boolean) => void>();
  const bridge = window.desktopBridge!.native as unknown as Record<string, unknown>;
  bridge.awaitWorkspaceAppFirstPaint = (guestId: number) =>
    new Promise<boolean>((resolve) => paints.set(guestId, resolve));
  const meetings = entries.find((entry) => entry.catalogId === "meeting-notes-2")!;
  await using screen = await render(
    <WorkspaceAppSurface
      entry={meetings}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
    />,
    { router: false },
  );
  const guest = loadedGuest(screen.container, meetings);
  // <webview>.executeJavaScript does not resolve while the guest is still loading.
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: () => new Promise(() => {}),
  });
  const loader = () => appSurface(screen.container, meetings).querySelector('[role="status"]');

  // The document commits and paints, but dom-ready and did-stop-loading never arrive.
  await act(async () => {
    dispatchNavigation(guest, guest.getAttribute("src")!, 200);
  });
  expect(loader()?.textContent).toContain("Loading Meetings");
  await act(async () => paints.get(guestIdOf(guest))?.(true));
  await flushFirstPaint();
  expect(loader()).toBeNull();
});

it("clears a transient paint error when Meeting Notes navigates within its document", async () => {
  installBridge();
  const meetings = entries.find((entry) => entry.catalogId === "meeting-notes-2")!;
  await using screen = await render(
    <WorkspaceAppSurface
      entry={meetings}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
    />,
    { router: false },
  );
  const guest = loadedGuest(screen.container, meetings);
  let attempts = 0;
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: async (code: string) => {
      if (code.includes("PerformanceObserver") && ++attempts === 1)
        throw new Error("Guest execution context changed");
      return true;
    },
  });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(screen.container.querySelector('[role="alert"]')?.textContent).toContain(
    `Unable to load ${meetings.displayName}.`,
  );

  const event = new Event("did-navigate-in-page");
  Object.assign(event, {
    url: new URL("meeting/qa-note", meetings.url + "/").href,
    isMainFrame: true,
  });
  await act(async () => {
    guest.dispatchEvent(event);
  });
  await flushFirstPaint();
  expect(attempts).toBe(2);
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("reports a named main-frame load failure but ignores subframes and aborts", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    dispatchFail(guest, false, -2);
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
  await act(async () => {
    dispatchFail(guest, true, -3);
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
  await act(async () => {
    dispatchFail(guest, true, -2);
  });
  expect(
    appSurface(screen.container, entry).querySelector('[role="alert"]')?.textContent,
  ).toContain(entry.displayName);
});

it("reloads the open launcher iframe app and asks first when it has unsaved changes", async () => {
  const frame = document.createElement("iframe");
  frame.title = "FigCraft";
  frame.setAttribute("data-launcher-app-frame", "");
  frame.src = "about:blank";
  document.body.append(frame);
  await vi.waitFor(() => expect(frame.contentWindow?.document.readyState).toBe("complete"));
  const mark = () => {
    const win = frame.contentWindow as Window & { loaded?: boolean };
    win.loaded = true;
    return win;
  };
  const loaded = () => (frame.contentWindow as Window & { loaded?: boolean }).loaded === true;
  const confirm = vi.spyOn(window, "confirm");
  try {
    mark().addEventListener("beforeunload", (event) => event.preventDefault());
    confirm.mockReturnValue(false);
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        "Reload FigCraft? You have unsaved changes that will be lost.",
      ),
    );
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(loaded()).toBe(true);

    confirm.mockReturnValue(true);
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(loaded()).toBe(false));

    mark();
    confirm.mockClear();
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(loaded()).toBe(false));
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    confirm.mockRestore();
    frame.remove();
  }
});

async function launcherFrame(title: string, editorId: string) {
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.dataset.editorId = editorId;
  frame.setAttribute("data-launcher-app-frame", "");
  frame.src = "about:blank";
  document.body.append(frame);
  await vi.waitFor(() => expect(frame.contentWindow?.document.readyState).toBe("complete"));
  (frame.contentWindow as Window & { loaded?: boolean }).loaded = true;
  return {
    frame,
    loaded: () => (frame.contentWindow as Window & { loaded?: boolean }).loaded === true,
  };
}

function answerFlush(answer: (pending: Promise<boolean>[]) => void) {
  const listener = (event: Event) =>
    answer((event as CustomEvent<{ pending: Promise<boolean>[] }>).detail.pending);
  window.addEventListener("agent-native:flush-editors", listener);
  return listener;
}

it("asks before reloading a launcher editor that reports unsaved changes", async () => {
  const { frame, loaded } = await launcherFrame("PhotoCraft", "photocraft");
  const listener = answerFlush((pending) => {
    frame.dataset.unsavedChanges = "true";
    pending.push(Promise.resolve(true));
  });
  const confirm = vi.spyOn(window, "confirm");
  try {
    confirm.mockReturnValue(false);
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        "Reload PhotoCraft? You have unsaved changes that will be lost.",
      ),
    );
    expect(loaded()).toBe(true);

    confirm.mockReturnValue(true);
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(loaded()).toBe(false));
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    confirm.mockRestore();
    window.removeEventListener("agent-native:flush-editors", listener);
    frame.remove();
  }
});

it("reloads a clean launcher editor without asking", async () => {
  const { frame, loaded } = await launcherFrame("PhotoCraft", "photocraft");
  const listener = answerFlush((pending) => {
    frame.dataset.unsavedChanges = "false";
    pending.push(Promise.resolve(true));
  });
  const confirm = vi.spyOn(window, "confirm");
  try {
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(loaded()).toBe(false));
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    confirm.mockRestore();
    window.removeEventListener("agent-native:flush-editors", listener);
    frame.remove();
  }
});

it("asks before reloading a launcher editor whose unsaved flag is missing or stale", async () => {
  const { frame, loaded } = await launcherFrame("FigCraft", "figcraft");
  let reply = true;
  const listener = answerFlush((pending) => pending.push(Promise.resolve(reply)));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        "Reload FigCraft? It may have unsaved changes that will be lost.",
      ),
    );

    frame.dataset.unsavedChanges = "false";
    reply = false;
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenLastCalledWith(
      "Reload FigCraft? It may have unsaved changes that will be lost.",
    );
    expect(loaded()).toBe(true);
  } finally {
    confirm.mockRestore();
    window.removeEventListener("agent-native:flush-editors", listener);
    frame.remove();
  }
});

it("reloads nothing when another launcher app opens while the editor is still answering", async () => {
  const first = await launcherFrame("PhotoCraft", "photocraft");
  first.frame.dataset.unsavedChanges = "true";
  let answer: (synced: boolean) => void = () => {};
  const answering = new Promise<boolean>((resolve) => (answer = resolve));
  const flush = vi.fn((pending: Promise<boolean>[]) =>
    pending.push(flush.mock.calls.length === 1 ? answering : Promise.resolve(true)),
  );
  const listener = answerFlush(flush);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const second = await launcherFrame("FigCraft", "figcraft");
  second.frame.remove();
  try {
    expect(reloadWorkspaceApp()).toBe(true);
    expect(reloadWorkspaceApp()).toBe(true);
    expect(flush).toHaveBeenCalledTimes(1);

    first.frame.inert = true;
    document.body.append(second.frame);
    await vi.waitFor(() =>
      expect(second.frame.contentWindow?.document.readyState).toBe("complete"),
    );
    second.frame.dataset.unsavedChanges = "false";
    (second.frame.contentWindow as Window & { loaded?: boolean }).loaded = true;
    answer(true);
    // The late answer settles before this press's own answer, so its reload marks the first press done.
    expect(reloadWorkspaceApp()).toBe(true);
    await vi.waitFor(() => expect(second.loaded()).toBe(false));
    expect(flush).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
    expect(first.loaded()).toBe(true);
  } finally {
    confirm.mockRestore();
    window.removeEventListener("agent-native:flush-editors", listener);
    first.frame.remove();
    second.frame.remove();
  }
});

it("asks before App Reload discards unsaved changes in the active app", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const reload = vi.fn();
  let dirty = true;
  Object.defineProperty(guest, "reload", { configurable: true, value: reload });
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: vi.fn(async () => dirty),
  });
  const confirm = vi.spyOn(window, "confirm");

  confirm.mockReturnValue(false);
  await act(async () => {
    expect(reloadWorkspaceApp()).toBe(true);
  });
  await vi.waitFor(() =>
    expect(confirm).toHaveBeenCalledWith(
      `Reload ${entry.displayName}? You have unsaved changes that will be lost.`,
    ),
  );
  expect(reload).not.toHaveBeenCalled();

  confirm.mockReturnValue(true);
  await act(async () => {
    reloadWorkspaceApp();
  });
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

  dirty = false;
  confirm.mockClear();
  await act(async () => {
    reloadWorkspaceApp();
  });
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("reloads the failed attached guest in place when Retry is pressed", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const reload = vi.fn();
  (guest as unknown as { reload: () => void }).reload = reload;
  await act(async () => {
    dispatchFail(guest, true, -2);
  });
  const alert = appSurface(screen.container, entry).querySelector('[role="alert"]');
  const retry = alert?.querySelector("button");
  expect(retry).not.toBeNull();
  await act(async () => {
    (retry as HTMLButtonElement).click();
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(appSurface(screen.container, entry).querySelector("webview")?.isSameNode(guest)).toBe(
    true,
  );
  expect(
    appSurface(screen.container, entry).querySelector('[role="status"]')?.textContent,
  ).toContain(`Loading ${entry.displayName}`);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it("ignores a blank dom-ready and keeps the honest status until real readiness", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  Object.defineProperty(guest, "getURL", { configurable: true, value: () => "about:blank" });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).not.toBeNull();
  Object.defineProperty(guest, "getURL", { configurable: true, value: () => entry.url });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it("offers a header back button during external sign-in without rendering a sign-in bar", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const surface = appSurface(screen.container, entry);
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  expect(surface.querySelector(`button[aria-label="Back to ${entry.displayName}"]`)).toBeNull();

  // A provider takes the guest off the app's origin; the pane header offers a
  // back button to return to the app without rendering a sign-in notice bar.
  const provider = "https://accounts.google.com/v3/signin/identifier";
  Object.defineProperty(guest, "getURL", { configurable: true, value: () => provider });
  await act(async () => {
    dispatchNavigation(guest, provider);
  });
  expect(loadedGuest(screen.container, entry)).toBe(guest);
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  expect(surface.textContent).not.toContain("Signing in with");
  expect(surface.textContent).not.toContain("Back returns to");
  expect(surface.textContent).not.toContain("change your account");
  const back = surface.querySelector<HTMLButtonElement>(
    `button[aria-label="Back to ${entry.displayName}"]`,
  );
  expect(back).not.toBeNull();

  const setAttribute = vi.spyOn(guest, "setAttribute");
  await act(async () => {
    back!.click();
  });
  expect(setAttribute).toHaveBeenCalledWith("src", entry.url);
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  expect(surface.querySelector(`button[aria-label="Back to ${entry.displayName}"]`)).toBeNull();
  setAttribute.mockRestore();

  // The webview's own loadURL is preferred when it exists: setting src to the value
  // it already holds does not have to navigate.
  const loadURL = vi.fn();
  Object.defineProperty(guest, "loadURL", { configurable: true, value: loadURL });
  await act(async () => {
    dispatchNavigation(guest, provider);
  });
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  await act(async () => {
    surface
      .querySelector<HTMLButtonElement>(`button[aria-label="Back to ${entry.displayName}"]`)!
      .click();
  });
  expect(loadURL).toHaveBeenCalledWith(entry.url);
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  expect(surface.querySelector(`button[aria-label="Back to ${entry.displayName}"]`)).toBeNull();
});

it("keeps the app's own navigation free of the external sign-in notice", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const inApp = new URL(entry.url);
  inApp.pathname = `${inApp.pathname.replace(/\/$/, "")}/home`;
  Object.defineProperty(guest, "getURL", { configurable: true, value: () => inApp.toString() });
  await act(async () => {
    dispatchNavigation(guest, inApp.toString());
  });
  const surface = appSurface(screen.container, entry);
  expect(surface.querySelector("[data-workspace-app-foreign-signin]")).toBeNull();
  expect(surface.querySelector(`button[aria-label="Back to ${entry.displayName}"]`)).toBeNull();
});

it("reruns partition setup on Retry after getConfig fails", async () => {
  installBridge();
  const entry = entries[0]!;
  const attemptsByProfile = new Map<string, number>();
  const failing = vi.fn(async (_environmentId: EnvironmentId, profileId: string) => {
    const attempts = (attemptsByProfile.get(profileId) ?? 0) + 1;
    attemptsByProfile.set(profileId, attempts);
    if (profileId === entry.profileId && attempts === 1) {
      throw new Error("partition unavailable");
    }
    return { partition: `persist:t3code-preview-agent-native-app-${profileId}` };
  });
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={failing} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  expect(attemptsByProfile.get(entry.profileId)).toBe(1);
  const alert = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(entry.displayName);
  expect(appSurface(screen.container, entry).querySelector("webview")).toBeNull();
  const retry = alert?.querySelector("button");
  expect(retry).not.toBeNull();

  await act(async () => {
    (retry as HTMLButtonElement).click();
  });
  expect(attemptsByProfile.get(entry.profileId)).toBe(2);
  expect(appSurface(screen.container, entry).querySelector("webview")).not.toBeNull();
});

it("renders a spinner beside the named loading status while the guest is pending", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const status = appSurface(screen.container, entry).querySelector('[role="status"]');
  expect(status?.textContent).toContain(`Loading ${entry.displayName}`);
  const spinner = status?.querySelector("svg");
  expect(spinner).not.toBeNull();
  expect(spinner?.getAttribute("class") ?? "").toContain("animate-spin");
});

it("covers the native guest with an opaque loading overlay so a stale pane never shows through", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const status = appSurface(screen.container, entry).querySelector<HTMLElement>('[role="status"]');
  if (!status) throw new Error("Missing pending loading overlay");
  // Keep the named loading indicator visible while checking the backdrop.
  expect(status.textContent).toContain(`Loading ${entry.displayName}`);
  expect(status.querySelector("svg")).not.toBeNull();
  // Assert the compiled utility, not the class name: while an app navigates, the previous pane must not show through.
  const background = getComputedStyle(status).backgroundColor;
  const alpha = computedBackgroundAlpha(background);
  const detail = `pending loading overlay backdrop must be opaque, computed background was "${background}" (alpha ${alpha})`;
  expect(alpha, detail).toBe(1);
});

it("latches a main-frame load failure across an error document and recovers on Retry", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const reload = vi.fn();
  (guest as unknown as { reload: () => void }).reload = reload;
  await act(async () => {
    dispatchFail(guest, true, -2);
  });
  expect(
    appSurface(screen.container, entry).querySelector('[role="alert"]')?.textContent,
  ).toContain(entry.displayName);

  // The failed attempt's error document emits dom-ready; that must not clear the alert.
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  const alert = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(alert).not.toBeNull();
  const retry = alert?.querySelector("button");
  expect(retry).not.toBeNull();

  await act(async () => {
    (retry as HTMLButtonElement).click();
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(appSurface(screen.container, entry).querySelector("webview")?.isSameNode(guest)).toBe(
    true,
  );
  expect(
    appSurface(screen.container, entry).querySelector('[role="status"]')?.textContent,
  ).toContain(`Loading ${entry.displayName}`);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
});

it("only clears a latched failure on a verified successful navigation", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    dispatchFail(guest, true, -2);
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).not.toBeNull();

  // An HTTP error page from the app itself is not proof of a successful recovery.
  await act(async () => {
    dispatchNavigation(guest, entry.url, 500);
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => {
    dispatchNavigation(guest, entry.url, 200);
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
});

it("latches an error alert on an initial HTTP 502 navigation and clears it on HTTP 200 recovery", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    dispatchNavigation(guest, `${entry.url}/library`, 502);
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => {
    dispatchNavigation(guest, `${entry.url}/r/WvlBJt3weZpz?t=0&panel=transcript`, 200);
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
});

it("rejects a chrome-error DOM readiness instead of claiming the page loaded", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  Object.defineProperty(guest, "getURL", {
    configurable: true,
    value: () => "chrome-error://chromewebdata/",
  });
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).not.toBeNull();
});

it("shows a dismissible non-blocking warning for a close veto and keeps it on readiness", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    dispatchCloseBlocked(guest);
  });
  const warning = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(warning?.textContent).toContain("The app could not be closed, so it remains open.");
  expect(warning?.textContent?.toLowerCase()).not.toContain("save");
  // The guest stays interactive: the warning is a banner, not a full overlay.
  expect(warning?.getAttribute("class") ?? "").not.toContain("inset-0");
  const dismiss = warning?.querySelector('button[aria-label="Dismiss"]');
  expect(dismiss).not.toBeNull();
  expect(warning?.textContent).not.toContain("Retry");

  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => {
    (dismiss as HTMLButtonElement).click();
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
});

it("dismisses a blocked navigation warning on a ready guest without reloading", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  const reload = vi.fn();
  (guest as unknown as { reload: () => void }).reload = reload;
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  await act(async () => {
    dispatchBlockedNavigation(guest, "blocked");
  });
  const warning = appSurface(screen.container, entry).querySelector('[role="alert"]');
  expect(warning?.textContent).toContain("navigation blocked");
  const dismiss = warning?.querySelector('button[aria-label="Dismiss"]');
  expect(dismiss).not.toBeNull();
  await act(async () => {
    (dismiss as HTMLButtonElement).click();
  });
  expect(appSurface(screen.container, entry).querySelector('[role="alert"]')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  expect(appSurface(screen.container, entry).querySelector("webview")?.isSameNode(guest)).toBe(
    true,
  );
});

it("shows an honest error instead of hanging when the failed guest cannot reload", async () => {
  installBridge();
  const entry = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry);
  });
  const guest = loadedGuest(screen.container, entry);
  await act(async () => {
    dispatchFail(guest, true, -2);
  });
  const retry = appSurface(screen.container, entry)
    .querySelector('[role="alert"]')
    ?.querySelector("button");
  expect(retry).not.toBeNull();
  await act(async () => {
    (retry as HTMLButtonElement).click();
  });
  expect(
    appSurface(screen.container, entry).querySelector('[role="alert"]')?.textContent,
  ).toContain("Unable to reload");
  expect(appSurface(screen.container, entry).querySelector('[role="status"]')).toBeNull();
});

it("fills the main column beside the sidebar when the retained guests are absolutely positioned", async () => {
  await using screen = await render(
    <div style={{ display: "flex", width: 1000 }}>
      <aside style={{ width: 240, flexShrink: 0 }} />
      <WorkspaceAppLayout>
        <div className="absolute inset-0" data-testid="retained-pane" />
      </WorkspaceAppLayout>
    </div>,
    { router: false },
  );
  const pane = screen.container.querySelector('[data-testid="retained-pane"]')!;
  expect(pane.getBoundingClientRect().width).toBe(760);
});

it("keeps chat on the left when switching between launcher and classic widths", async () => {
  const key = `agent-native.chat-width:${window.name || "main"}`;
  const previous = layoutStorage.getItem(key);
  layoutStorage.removeItem(key);
  try {
    function split(compact: boolean, width = 970) {
      return (
        <div style={{ display: "flex", width, height: 520 }}>
          <WorkspaceAppLayout compactChat={compact}>
            <div data-app-split-chat="true" data-testid="chat-pane" />
            <div data-testid="app-pane" />
          </WorkspaceAppLayout>
        </div>
      );
    }
    await using screen = await render(split(true), { router: false });
    const chat = screen.container.querySelector<HTMLElement>('[data-testid="chat-pane"]')!;
    const app = screen.container.querySelector<HTMLElement>('[data-testid="app-pane"]')!;
    const resizer = screen.container.querySelector<HTMLElement>('[role="separator"]')!;
    const bounds = () => chat.getBoundingClientRect();
    expect(bounds().width).toBe(320);
    expect(bounds().right).toBe(app.getBoundingClientRect().left);
    expect(Math.abs(resizer.getBoundingClientRect().left + 4 - bounds().right)).toBeLessThan(2);
    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(bounds().width).toBe(330);
    resizer.setPointerCapture = () => {};
    resizer.releasePointerCapture = () => {};
    await act(async () => {
      for (const [type, x] of [
        ["pointerdown", 330],
        ["pointermove", 380],
        ["pointerup", 380],
      ] as const)
        resizer.dispatchEvent(
          new PointerEvent(type, { bubbles: true, button: 0, clientX: x, pointerId: 1 }),
        );
    });
    expect(bounds().width).toBe(380);
    await screen.rerender(split(true, 640));
    await vi.waitFor(() => expect(bounds().width).toBe(320));
    expect(app.getBoundingClientRect().width).toBe(320);
    expect(bounds().right).toBe(app.getBoundingClientRect().left);
    await screen.rerender(split(false));
    await vi.waitFor(() => expect(bounds().width).toBe(380));
    expect(chat.getBoundingClientRect().right).toBe(app.getBoundingClientRect().left);
    expect(app.isConnected).toBe(true);
  } finally {
    if (previous === null) layoutStorage.removeItem(key);
    else layoutStorage.setItem(key, previous);
  }
});

it("keeps the split chat pane above 320px and makes the resizer visible and draggable with data-app-split-chat", async () => {
  const widthKey = `agent-native.chat-width:${window.name || "main"}`;
  layoutStorage.removeItem(widthKey);
  try {
    await using screen = await render(
      <div style={{ display: "flex", width: 900, height: 600 }}>
        <WorkspaceAppLayout>
          <div
            data-app-split-chat="true"
            className="w-[31%] min-w-0 shrink"
            data-testid="split-chat"
          />
          <div
            className="relative h-full min-w-[770px] flex-1 border-l border-border"
            data-testid="split-app"
          />
        </WorkspaceAppLayout>
      </div>,
      { router: false },
    );

    const layout = screen.container.querySelector<HTMLElement>(".workspace-app-layout")!;
    const chat = screen.container.querySelector<HTMLElement>('[data-testid="split-chat"]')!;
    const app = screen.container.querySelector<HTMLElement>('[data-testid="split-app"]')!;
    const resizer = screen.container.querySelector<HTMLElement>('[role="separator"]')!;

    expect(getComputedStyle(resizer).display).toBe("block");
    expect(layout.style.getPropertyValue("--workspace-chat-width")).toBe("400px");
    expect(chat.getBoundingClientRect().width).toBe(400);
    expect(app.getBoundingClientRect().width).toBe(500);

    // Stub pointer capture for synthetic PointerEvents in browser tests.
    resizer.setPointerCapture = () => {};
    resizer.releasePointerCapture = () => {};

    await act(async () => {
      resizer.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 400, pointerId: 1 }),
      );
      resizer.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, button: 0, clientX: 460, pointerId: 1 }),
      );
      resizer.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 460, pointerId: 1 }),
      );
    });
    expect(layout.style.getPropertyValue("--workspace-chat-width")).toBe("460px");
    expect(chat.getBoundingClientRect().width).toBe(460);

    // Dragging far left clamps at the 320px minimum width.
    await act(async () => {
      resizer.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 460, pointerId: 2 }),
      );
      resizer.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, button: 0, clientX: 100, pointerId: 2 }),
      );
      resizer.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 100, pointerId: 2 }),
      );
    });
    expect(layout.style.getPropertyValue("--workspace-chat-width")).toBe("320px");
    expect(chat.getBoundingClientRect().width).toBe(320);
  } finally {
    layoutStorage.removeItem(widthKey);
  }
});

it("ignores late config Retry results after switching the reused surface to another app", async () => {
  const mail = entries[0]!;
  const calendar = entries[1]!;
  let finishRetry!: (config: { partition: string }) => void;
  let mailCalls = 0;
  const config = async (_env: EnvironmentId, profile: string) => {
    if (profile !== mail.profileId)
      return { partition: `persist:t3code-preview-agent-native-app-${profile}` };
    if (++mailCalls === 1) throw new Error("first preparation failed");
    return new Promise<{ partition: string }>((resolve) => {
      finishRetry = resolve;
    });
  };
  const environmentId = "env-retry-race" as EnvironmentId;
  await using screen = await render(
    <WorkspaceAppSurface entry={mail} environmentId={environmentId} getConfig={config} />,
    { router: false },
  );
  const retry = screen.container.querySelector<HTMLButtonElement>('[role="alert"] button');
  expect(retry).not.toBeNull();
  await act(async () => {
    retry!.click();
  });
  await screen.rerender(
    <WorkspaceAppSurface entry={calendar} environmentId={environmentId} getConfig={config} />,
  );
  const calendarGuest = screen.container.querySelector("webview");
  expect(calendarGuest?.getAttribute("src")).toBe(calendar.url);
  await act(async () => {
    finishRetry({ partition: `persist:t3code-preview-agent-native-app-${mail.profileId}` });
  });
  expect(screen.container.querySelector("webview")).toBe(calendarGuest);
  expect(calendarGuest?.getAttribute("src")).toBe(calendar.url);
});

it("starts a new paint probe when a reused surface changes app and environment", async () => {
  installBridge();
  let finishOld!: (value: boolean) => void;
  await using screen = await render(
    <WorkspaceAppSurface
      entry={entries[0]!}
      environmentId={"env-old" as EnvironmentId}
      getConfig={getConfig}
    />,
    { router: false },
  );
  const oldGuest = screen.container.querySelector("webview")!;
  Object.defineProperty(oldGuest, "executeJavaScript", {
    configurable: true,
    value: () =>
      new Promise<boolean>((resolve) => {
        finishOld = resolve;
      }),
  });
  await act(async () => {
    oldGuest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(screen.container.querySelector('[role="status"]')).not.toBeNull();
  await screen.rerender(
    <WorkspaceAppSurface
      entry={entries[1]!}
      environmentId={"env-new" as EnvironmentId}
      getConfig={getConfig}
    />,
  );
  const newGuest = screen.container.querySelector("webview")!;
  await act(async () => {
    newGuest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  await act(async () => {
    finishOld(false);
  });
  await flushFirstPaint();
  expect(screen.container.querySelector('[role="status"]')).toBeNull();
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("keeps the saved selection when the native host destroys the selected guest", async () => {
  installObservableBridge();
  layoutStorage.removeItem("agent-native.workspace-app");
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  // Seed module state to a different app first so opening Mail is a real
  // transition that writes the saved key even when a prior test left Mail live.
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBe(shellAppKey(mail));
  expect(closedListener).not.toBeNull();

  // The native host broadcasts guest destruction during teardown. The shell must
  // drop the dead guest but keep the last-selected intent for the next launch.
  await act(async () => {
    closedListener!(guestIdOf(guest));
  });
  expect(selectedWorkspaceAppKey()).toBeNull();
  expect(
    [...screen.container.querySelectorAll<HTMLElement>("[data-workspace-app]")].some(
      (element) => element.dataset.workspaceApp === shellAppKey(mail),
    ),
  ).toBe(false);
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBe(shellAppKey(mail));
});

it("clears the saved selection on explicit close even when the native callback fires first", async () => {
  installObservableBridge();
  layoutStorage.removeItem("agent-native.workspace-app");
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBe(shellAppKey(mail));

  // The native destroyed broadcast reaches the shell before the close promise
  // resolves, clearing the live selection while the close is still in flight.
  closeWorkspaceApp.mockImplementationOnce(async () => {
    forgetWorkspaceAppGuest(guestIdOf(guest));
    return true;
  });
  await act(async () => {
    await closeSelectedWorkspaceApp();
  });
  expect(selectedWorkspaceAppKey()).toBeNull();
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBeNull();
});

it("deletes the saved selection when an explicit close follows an unexpected guest teardown", async () => {
  installObservableBridge();
  layoutStorage.removeItem("agent-native.workspace-app");
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));

  // An unexpected teardown drops the live selection but keeps the saved intent.
  await act(async () => {
    closedListener!(guestIdOf(guest));
  });
  expect(selectedWorkspaceAppKey()).toBeNull();
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBe(shellAppKey(mail));

  // An explicit close/chat after that teardown must still delete the saved key,
  // otherwise the next launch reopens an app the user asked to leave.
  await act(async () => {
    await closeSelectedWorkspaceApp();
  });
  expect(selectedWorkspaceAppKey()).toBeNull();
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBeNull();
  expect(
    [...screen.container.querySelectorAll<HTMLElement>("[data-workspace-app]")].some(
      (element) => element.dataset.workspaceApp === shellAppKey(mail),
    ),
  ).toBe(false);
});

it("invalidates an in-flight open when an explicit close has no live selection", async () => {
  installBridge();
  layoutStorage.removeItem("agent-native.workspace-app");
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  // Start from no live selection so the pending open is the only user intent.
  await act(async () => {
    await closeSelectedWorkspaceApp();
  });
  expect(selectedWorkspaceAppKey()).toBeNull();

  const target = entries[2]!;
  // openWorkspaceApp now returns a committed receipt; the expectation below is unchanged.
  let pending: Promise<unknown> | undefined;
  await act(async () => {
    pending = openWorkspaceApp(target);
    // The open is parked on its first async yield, before it selects.
    await closeSelectedWorkspaceApp();
  });
  await act(async () => {
    await pending;
  });
  expect(selectedWorkspaceAppKey()).toBeNull();
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBeNull();
  expect(
    [...screen.container.querySelectorAll<HTMLElement>("[data-workspace-app]")].some(
      (element) => element.dataset.workspaceApp === shellAppKey(target),
    ),
  ).toBe(false);
});

it("keeps the selected guest and shows a reason-neutral warning when native close vetoes", async () => {
  installBridge();
  layoutStorage.removeItem("agent-native.workspace-app");
  const mail = entries[0]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  const guest = loadedGuest(screen.container, mail);
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  await flushFirstPaint();
  expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));

  closeWorkspaceApp.mockImplementationOnce(async () => {
    dispatchCloseBlocked(guest);
    return false;
  });
  await act(async () => {
    await closeSelectedWorkspaceApp();
  });
  expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));
  expect(layoutStorage.getItem("agent-native.workspace-app")).toBe(shellAppKey(mail));
  expect(loadedGuest(screen.container, mail).isSameNode(guest)).toBe(true);
  const warning = appSurface(screen.container, mail).querySelector('[role="alert"]');
  expect(warning?.textContent).toContain("The app could not be closed, so it remains open.");
  expect(warning?.textContent?.toLowerCase()).not.toContain("save");
});

it("renders an app's own settings inside its pane when the host supplies them", async () => {
  installBridge();
  const voice = entries.find((entry) => entry.appId === "voice")!;
  await using screen = await render(
    <WorkspaceAppSurface
      entry={voice}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      appSettings={() => <div data-testid="voice-settings">Voice app settings</div>}
    />,
    { router: false },
  );
  // Per-app settings placement: the control lives in the app's pane, hidden until opened.
  expect(screen.container.querySelector('button[aria-label="App settings"]')).not.toBeNull();
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
  await act(async () => {
    screen.container.querySelector<HTMLButtonElement>('button[aria-label="App settings"]')!.click();
  });
  expect(screen.container.querySelector("[data-workspace-app-settings]")?.textContent).toContain(
    "Voice app settings",
  );
});

it("opens an app's own settings when a native request targets that app", async () => {
  installBridge();
  using _catalog = installBuilderCatalog();
  const voice = entries.find((entry) => entry.appId === "voice")!;
  const surface = (extra: { active?: boolean; visible?: boolean } = {}) => (
    <WorkspaceAppSurface
      entry={voice}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      active={extra.active ?? true}
      visible={extra.visible ?? true}
      appSettings={() => <div data-testid="voice-settings">Voice app settings</div>}
    />
  );
  // The native Voice setup request opens the app's own settings without a gear click.
  await act(async () => {
    await openWorkspaceAppSettings(voice);
  });
  await using screen = await render(surface(), { router: false });
  expect(screen.container.querySelector("[data-workspace-app-settings]")?.textContent).toContain(
    "Voice app settings",
  );

  // Leaving the app ends what the request opened, and coming back does not revive it.
  await screen.rerender(surface({ active: false }));
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
  await screen.rerender(surface());
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
});

it("ignores a settings request aimed at another app", async () => {
  installBridge();
  const clips = entries.find((entry) => entry.appId === "clips")!;
  const voice = entries.find((entry) => entry.appId === "voice")!;
  await act(async () => {
    await openWorkspaceAppSettings(clips);
  });
  await using screen = await render(
    <WorkspaceAppSurface
      entry={voice}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      appSettings={() => <div>Voice app settings</div>}
    />,
    { router: false },
  );
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
});

it("expires a settings request when another app is opened first", async () => {
  installBridge();
  const voice = entries.find((entry) => entry.appId === "voice")!;
  const mail = entries.find((entry) => entry.appId === "mail")!;
  await act(async () => {
    await openWorkspaceAppSettings(voice);
  });
  // A later open supersedes the generation the request was armed at.
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  await using screen = await render(
    <WorkspaceAppSurface
      entry={voice}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      appSettings={() => <div>Voice app settings</div>}
    />,
    { router: false },
  );
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
});

it("refuses to relabel a superseded open with a newer selection generation", () => {
  // The receipt carries the generation its own open committed at. The pre-fix arming read the
  // module's current generation instead, so an open that a later selection had superseded could
  // be relabelled as fresh; this pins the rule the arming now follows.
  expect(workspaceAppSettingsRequestFor({ appId: "voice", generation: 1 }, 3)).toBeNull();
  expect(workspaceAppSettingsRequestFor({ appId: "voice", generation: 3 }, 3)).toEqual({
    appId: "voice",
    generation: 3,
  });
});

it("reports a settings request that cannot open its app instead of dropping it", async () => {
  installBridge();
  // The shell keys an app by [workspaceId, appId]; an id outside the catalog is rejected.
  const outsideCatalog = {
    ...entries.find((entry) => entry.appId === "voice")!,
    appId: "voice-not-in-catalog",
  } as unknown as (typeof entries)[number];
  let opened: boolean | null = null;
  await act(async () => {
    opened = await openWorkspaceAppSettings(outsideCatalog);
  });
  expect(opened).toBe(false);
});

it("shows no app-settings control for an app with no native settings", async () => {
  installBridge();
  const mail = entries.find((entry) => entry.appId === "mail")!;
  await using screen = await render(
    <WorkspaceAppSurface
      entry={mail}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
    />,
    { router: false },
  );
  expect(screen.container.querySelector('button[aria-label="App settings"]')).toBeNull();
});

it("drops an app's settings when the surface is hidden, keeping its guest webview", async () => {
  installBridge();
  const voice = entries.find((entry) => entry.appId === "voice")!;
  const surface = (extra: { active?: boolean; visible?: boolean }) => (
    <WorkspaceAppSurface
      entry={voice}
      environmentId={"env-1" as EnvironmentId}
      getConfig={getConfig}
      active={extra.active ?? true}
      visible={extra.visible ?? true}
      appSettings={() => <div>Voice app settings</div>}
    />
  );
  await using screen = await render(surface({}), { router: false });
  await act(async () => {
    screen.container.querySelector<HTMLButtonElement>('button[aria-label="App settings"]')!.click();
  });
  expect(screen.container.querySelector("[data-workspace-app-settings]")).not.toBeNull();

  // Hidden behind a modal route: the settings surface unmounts, the guest stays.
  await screen.rerender(surface({ visible: false }));
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
  expect(screen.container.querySelector("webview")).not.toBeNull();

  // Deactivated (another app selected, this one cached): still unmounted.
  await screen.rerender(surface({ active: false }));
  expect(screen.container.querySelector("[data-workspace-app-settings]")).toBeNull();
  expect(screen.container.querySelector("webview")).not.toBeNull();
});

function deferPaint(guest: Element): (painted: boolean) => void {
  let resolvePaint: (value: boolean) => void = () => {};
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: (code: string) =>
      code.includes("PerformanceObserver")
        ? new Promise<boolean>((resolve) => {
            resolvePaint = resolve;
          })
        : Promise.resolve(!code.includes("beforeunload")),
  });
  return (painted) => resolvePaint(painted);
}

function shownSurfaceKey(container: HTMLElement): string | undefined {
  return [...container.querySelectorAll<HTMLElement>("[data-workspace-app]")].find(
    (surface) => surface.closest("[aria-hidden='true']") === null,
  )?.dataset.workspaceApp;
}

function visibleLoadingTakeover(container: HTMLElement): Element | undefined {
  return [...container.querySelectorAll('[role="status"]')].find(
    (status) =>
      status.closest("[aria-hidden='true']") === null && status.textContent?.includes("Loading"),
  );
}

it("keeps the current app on screen while the next one loads behind it, then swaps it in", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  await act(async () => {
    loadedGuest(screen.container, mail).dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  await flushFirstPaint();
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));

  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- the switch feedback must land under 100ms.
  const started = performance.now();
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  const progress = screen.container.querySelector(
    `[role="progressbar"][aria-label="Loading ${calendar.displayName}"]`,
  );
  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- same measurement.
  expect(performance.now() - started).toBeLessThan(100);
  expect(progress).not.toBeNull();
  expect(visibleLoadingTakeover(screen.container)).toBeUndefined();
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));

  const calendarGuest = loadedGuest(screen.container, calendar);
  const paint = deferPaint(calendarGuest);
  await act(async () => {
    calendarGuest.dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  // Ready DOM is not a paint: Mail stays on screen and the takeover never appears.
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));
  expect(visibleLoadingTakeover(screen.container)).toBeUndefined();

  await act(async () => {
    paint(true);
    await Promise.resolve();
  });
  await flushFirstPaint();
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(calendar));
  expect(screen.container.querySelector('[role="progressbar"]')).toBeNull();
  expect(loadedGuest(screen.container, calendar)).toBe(calendarGuest);
});

it("swaps in the next app's error instead of hiding a failed background load", async () => {
  installBridge();
  const mail = entries[0]!;
  const calendar = entries[1]!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  await act(async () => {
    loadedGuest(screen.container, mail).dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  await flushFirstPaint();
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));
  await act(async () => {
    dispatchFail(loadedGuest(screen.container, calendar), true, -105);
    await Promise.resolve();
  });
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(calendar));
  expect(
    appSurface(screen.container, calendar).querySelector('[role="alert"]')?.textContent,
  ).toContain(calendar.displayName);
});

it("keeps the shown app when a background switch is superseded, and reveals only the latest", async () => {
  installBridge();
  const [mail, calendar, third] = [entries[0]!, entries[1]!, entries[2]!];
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(mail);
  });
  await act(async () => {
    loadedGuest(screen.container, mail).dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  await flushFirstPaint();
  await act(async () => {
    await openWorkspaceApp(calendar);
  });
  const calendarPaint = deferPaint(loadedGuest(screen.container, calendar));
  await act(async () => {
    loadedGuest(screen.container, calendar).dispatchEvent(new Event("dom-ready"));
    await openWorkspaceApp(third);
  });
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));
  expect(
    screen.container.querySelector(
      `[role="progressbar"][aria-label="Loading ${third.displayName}"]`,
    ),
  ).not.toBeNull();
  // The superseded app finishing late does not take the screen.
  await act(async () => {
    calendarPaint(true);
    await Promise.resolve();
  });
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(mail));
  await act(async () => {
    loadedGuest(screen.container, third).dispatchEvent(new Event("dom-ready"));
    await Promise.resolve();
  });
  await flushFirstPaint();
  expect(shownSurfaceKey(screen.container)).toBe(shellAppKey(third));
});

it("aligns New chat and Close chat sidebar flush to the top-right edge of the split chat header", async () => {
  const widthKey = `agent-native.chat-width:${window.name || "main"}`;
  layoutStorage.removeItem(widthKey);
  try {
    await using screen = await render(
      <div style={{ display: "flex", width: 960, height: 600 }}>
        <WorkspaceAppLayout>
          <div data-app-split-chat="true" className="w-[31%] min-w-0 shrink">
            <header
              data-chat-header
              className="flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-3 pr-2.5 sm:pl-5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 pr-2 sm:gap-3">
                <span className="truncate">Assistant</span>
              </div>
              <PanelLayoutControls
                showThreadPanelControl={false}
                showTerminalControl={false}
                showRightPanelControl={false}
                terminalAvailable={false}
                terminalOpen={false}
                terminalShortcutLabel={null}
                threadPanelOpen={false}
                threadPanelPresentation="inline"
                threadPanelShortcutLabel={null}
                rightPanelAvailable={false}
                rightPanelOpen={false}
                rightPanelShortcutLabel={null}
                onToggleTerminal={() => {}}
                onToggleThreadPanel={() => {}}
                onToggleRightPanel={() => {}}
                onNewChatBesideApp={() => {}}
                onCloseChatBesideApp={() => {}}
              />
            </header>
          </div>
          <div className="relative h-full min-w-0 flex-1 border-l border-border" />
        </WorkspaceAppLayout>
      </div>,
      { router: false },
    );

    const header = screen.container.querySelector<HTMLElement>("[data-chat-header]")!;
    const newChat = screen.container.querySelector<HTMLElement>('button[aria-label="New chat"]')!;
    const closeChat = screen.container.querySelector<HTMLElement>(
      'button[aria-label="Close chat sidebar"]',
    )!;
    const headerRect = header.getBoundingClientRect();
    const newChatRect = newChat.getBoundingClientRect();
    const closeRect = closeChat.getBoundingClientRect();

    // Must match pr-2.5 (10px), not the legacy 7.5rem (120px) inset for floating controls.
    expect(Number.parseFloat(getComputedStyle(header).paddingRight)).toBeLessThanOrEqual(12);
    expect(headerRect.right - closeRect.right).toBeLessThanOrEqual(12);
    expect(closeRect.left - newChatRect.right).toBeLessThanOrEqual(8);
  } finally {
    layoutStorage.removeItem(widthKey);
  }
});

it("restores the same chat instead of creating a new one when closing and reopening the chat sidebar", async () => {
  installBridge();
  const mail = entries[0]!;
  const docs = entries[1]!;
  const envId = EnvironmentId.make("env-1");
  const assistantThread = ThreadId.make(ALWAYS_ON_DEFAULT_THREAD_ID);
  const mailThread = ThreadId.make("mail-thread");
  const generalThread = ThreadId.make("general-thread");
  const draftId = DraftId.make("unsent-draft");
  const previousMode = currentWorkspaceAppMode();
  const handleNewThread = vi.fn();

  let currentChat: Parameters<typeof resolveReopenAppChat>[0]["current"] = {
    kind: "thread",
    environmentId: envId,
    threadId: assistantThread,
  };

  setOpenAppChatHandler((appKey) => {
    const choice = resolveReopenAppChat({
      appKey,
      current: currentChat,
      remembered: undefined,
      readDraft: (id) => (id === draftId ? { originApp: null, promotedTo: null } : null),
      readThread: (ref) => {
        if (ref.threadId === assistantThread) return { originApp: null, archivedAt: null };
        if (ref.threadId === mailThread) return { originApp: shellAppKey(mail), archivedAt: null };
        if (ref.threadId === generalThread) return { originApp: null, archivedAt: null };
        return null;
      },
    });
    if (choice.kind === "create") handleNewThread(appKey);
  });

  try {
    setWorkspaceAppMode("panel");
    await using screen = await render(
      <WorkspaceAppHost environmentId={envId} getConfig={getConfig} />,
      { router: false },
    );
    await act(async () => {
      await openWorkspaceApp(docs, "panel");
    });

    for (const nextChat of [
      { kind: "thread", environmentId: envId, threadId: assistantThread } as const,
      { kind: "thread", environmentId: envId, threadId: mailThread } as const,
      { kind: "thread", environmentId: envId, threadId: generalThread } as const,
      { kind: "draft", draftId } as const,
    ]) {
      currentChat = nextChat;
      await act(async () => {
        expect(toggleWorkspaceAppChat()).toBe("fullPage");
      });
      const openChat = screen.getByRole("button", { name: "Open chat", exact: true });
      await expect.element(openChat).toHaveAccessibleName("Open chat");
      await act(async () => {
        (openChat.element() as HTMLButtonElement).click();
      });
      expect(currentWorkspaceAppMode()).toBe("panel");

      // Also verify the keyboard toggle path (toggleWorkspaceAppChat from fullPage -> panel).
      await act(async () => {
        expect(toggleWorkspaceAppChat()).toBe("fullPage");
      });
      await act(async () => {
        expect(toggleWorkspaceAppChat()).toBe("panel");
      });
      expect(currentWorkspaceAppMode()).toBe("panel");
    }

    expect(handleNewThread).not.toHaveBeenCalled();
  } finally {
    setOpenAppChatHandler(null);
    setWorkspaceAppMode(previousMode);
    await closeSelectedWorkspaceApp();
  }
});

it("recovers an interrupted open in the original guest and waits for a usable page", async () => {
  installBridge();
  using _catalog = installBuilderCatalog();
  const entry = entries.find((app) => app.catalogId === "clips")!;
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entry, "panel");
  });
  const guest = loadedGuest(screen.container, entry);
  const frame = document.createElement("iframe");
  screen.container.append(frame);
  const page = frame.contentDocument!;
  const target = entry.url + "/recordings/recovered";
  const loadURL = vi.fn((url: string) => {
    guest.setAttribute("src", url);
    dispatchNavigation(guest, url, 200);
    page.body.innerHTML = "<main><h1>Team recording</h1><button>Open transcript</button></main>";
    page.querySelector("button")!.onclick = () => {
      page.querySelector("h1")!.textContent = "Transcript opened";
    };
  });
  Object.assign(guest, { loadURL });
  Object.defineProperty(guest, "executeJavaScript", {
    configurable: true,
    value: async (script: string) => {
      if (script.includes("history.pushState")) throw new Error("interrupted");
      if (!script.includes("beforeunload") && !script.includes("workspaceAppScreen")) return true;
      const realm = frame.contentWindow as Window & typeof globalThis;
      return new realm.Function("location", `return ${script}`)(
        new URL(guest.getAttribute("src")!),
      );
    },
  });
  await act(async () => {
    expect(await showWorkspaceAppBesideChat(entry, target)).toBe(true);
  });
  expect(loadURL).toHaveBeenCalledExactlyOnceWith(target);
  expect(loadedGuest(screen.container, entry)).toBe(guest);
  page.querySelector("button")!.click();
  expect(page.querySelector("h1")?.textContent).toBe("Transcript opened");
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});
