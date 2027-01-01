import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DesktopSnapShotId } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as NodeEvents from "node:events";
import * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("../electron/ElectronProtocol.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../electron/ElectronProtocol.ts")>()),
  launcherEnabled: true,
}));

const authPopups = vi.hoisted(() => ({
  created: [] as Array<{
    readonly destroy: ReturnType<typeof vi.fn>;
    readonly listeners: NodeEvents.EventEmitter;
    visible: boolean;
    focus: ReturnType<typeof vi.fn>;
    url: string;
  }>,
}));

vi.mock("electron", async (importOriginal) => {
  const { EventEmitter } = await import("node:events");
  return {
    ...(await importOriginal<typeof import("electron")>()),
    app: { once: vi.fn(), off: vi.fn() },
    webContents: { getAllWebContents: vi.fn(() => []) },
    BrowserWindow: vi.fn(function (options: { webPreferences?: { session?: unknown } }) {
      const listeners = new EventEmitter();
      const windowEvents = new EventEmitter();
      let destroyed = false;
      const popup = {
        destroy: vi.fn(() => {
          destroyed = true;
          windowEvents.emit("closed");
        }),
        listeners,
        visible: false,
        focus: vi.fn(),
        url: "about:blank",
      };
      authPopups.created.push(popup);
      return {
        destroy: popup.destroy,
        hide: vi.fn(),
        isVisible: () => popup.visible,
        focus: popup.focus,
        isDestroyed: () => destroyed,
        on: windowEvents.on.bind(windowEvents),
        once: windowEvents.once.bind(windowEvents),
        webContents: {
          id: 900 + authPopups.created.length,
          session: options.webPreferences?.session,
          getURL: () => popup.url,
          setWindowOpenHandler: vi.fn(),
          on: (name: string, listener: (...args: readonly unknown[]) => void) =>
            listeners.on(name, listener),
        },
      };
    }),
    systemPreferences: {
      subscribeNotification: vi.fn(),
      unsubscribeNotification: vi.fn(),
    },
    session: {
      fromPartition: vi.fn(() => ({
        getUserAgent: vi.fn(() => "Mozilla/5.0 Electron/41.5.0 t3code/1.2.3"),
        setPermissionRequestHandler: vi.fn(),
        setUserAgent: vi.fn(),
      })),
    },
    screen: {
      getAllDisplays: vi.fn(() => [
        {
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ]),
      getDisplayMatching: vi.fn(() => ({ workAreaSize: { width: 1024, height: 1040 } })),
    },
  };
});

const trayHost = vi.hoisted(() => ({ available: true }));
vi.mock("./LinuxTrayHost.ts", async () => {
  const { sync } = await import("effect/Effect");
  return { linuxTrayHostAvailable: sync(() => trayHost.available) };
});

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  QUIT_SHORTCUT_CHANNEL,
  SNAP_SHOT_EVENT_CHANNEL,
  WEB_LINK_OPEN_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { oauthCompleteReturnUrl } from "./DesktopWindow.ts";
import { QUIT_HOLD_DURATION_MS } from "./QuitHold.ts";
import {
  PASSKEY_BRIDGE_ARGUMENT,
  PRIMARY_PASTE_DISABLED_ARGUMENT,
} from "../preview/GuestProtocol.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import { setUnsavedEditorsDeps } from "./UnsavedEditors.ts";
import { notifyPopupExternalConsent, registerAppSession } from "@agent-native/shell/authPolicy";

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

function makeFakeBrowserWindow() {
  type WindowListener = (...args: readonly unknown[]) => void;
  const windowListenerRegistry = new Map<string, WindowListener[]>();
  const webContentsListeners = new Map<string, (...args: readonly unknown[]) => void>();

  const removeWindowListener = (eventName: string, listener: WindowListener) => {
    const listeners = windowListenerRegistry.get(eventName);
    if (!listeners) return;
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };

  const registerWindowListener = (eventName: string, listener: WindowListener, once: boolean) => {
    let entry: WindowListener;
    if (once) {
      entry = (...args) => {
        removeWindowListener(eventName, entry);
        listener(...args);
      };
    } else {
      entry = listener;
    }
    const listeners = windowListenerRegistry.get(eventName);
    if (listeners) listeners.push(entry);
    else windowListenerRegistry.set(eventName, [entry]);
  };

  const emitWindowEvent = (eventName: string, args: readonly unknown[]) => {
    // Snapshot so once listeners that remove themselves do not disturb dispatch.
    const snapshot = windowListenerRegistry.get(eventName)?.slice() ?? [];
    for (const listener of snapshot) {
      listener(...args);
    }
  };

  // Keep the historical `Map.get(name)` ergonomics: return a dispatcher that
  // invokes every listener registered for the event, in registration order.
  const windowListeners = {
    get: (eventName: string): WindowListener | undefined => {
      const listeners = windowListenerRegistry.get(eventName);
      if (!listeners || listeners.length === 0) return undefined;
      return (...args) => emitWindowEvent(eventName, args);
    },
  };
  let zoomLevel = 0;
  const webContents = {
    id: 1,
    session: {
      setPermissionRequestHandler: vi.fn(),
      availableSpellCheckerLanguages: ["en-GB", "en-US"],
      getSpellCheckerLanguages: vi.fn(() => ["en-US"]),
      setSpellCheckerLanguages: vi.fn(),
      webRequest: {
        onBeforeSendHeaders: vi.fn(),
      },
    },
    copyImageAt: vi.fn(),
    executeJavaScript: vi.fn<(script: string) => Promise<unknown>>(() =>
      Promise.resolve({ synced: true, frames: [] }),
    ),
    focus: vi.fn(),
    isDestroyed: vi.fn(() => false),
    getURL: vi.fn(() => "t3code-dev://app/"),
    getZoomLevel: vi.fn(() => zoomLevel),
    getZoomFactor: vi.fn(() => 1.2 ** zoomLevel),
    setZoomLevel: vi.fn((level: number) => {
      zoomLevel = level;
    }),
    isLoadingMainFrame: vi.fn(() => false),
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      webContentsListeners.set(eventName, listener);
    }),
    once: vi.fn<(eventName: string, listener: (...args: readonly unknown[]) => void) => void>(),
    mainFrame: { isDestroyed: () => false, visibilityState: "visible" },
    openDevTools: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    replaceMisspelling: vi.fn(),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    toggleDevTools: vi.fn(),
  };

  const window = {
    close: vi.fn(),
    focus: vi.fn(),
    getBackgroundColor: vi.fn(() => "#000000"),
    getBounds: vi.fn(() => ({ x: 0, y: 0, width: 1100, height: 780 })),
    getNormalBounds: vi.fn(() => ({ x: 0, y: 0, width: 1100, height: 780 })),
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    loadURL: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
    maximize: vi.fn(),
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      registerWindowListener(eventName, listener, false);
    }),
    once: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      registerWindowListener(eventName, listener, true);
    }),
    off: removeWindowListener,
    removeListener: removeWindowListener,
    restore: vi.fn(),
    setBackgroundColor: vi.fn(),
    setAutoHideCursor: vi.fn(),
    setBounds: vi.fn(),
    setFullScreen: vi.fn(),
    setOpacity: vi.fn(),
    setTitle: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    setWindowButtonPosition: vi.fn(),
    show: vi.fn(),
    unmaximize: vi.fn(),
    webContents,
  };

  return {
    window: window as unknown as Electron.BrowserWindow,
    getBounds: window.getBounds,
    getNormalBounds: window.getNormalBounds,
    close: window.close,
    hide: window.hide,
    isDestroyed: window.isDestroyed,
    isFullScreen: window.isFullScreen,
    isMaximized: window.isMaximized,
    isMinimized: window.isMinimized,
    loadURL: window.loadURL,
    maximize: window.maximize,
    focusContents: webContents.focus,
    setBounds: window.setBounds,
    unmaximize: window.unmaximize,
    openDevTools: webContents.openDevTools,
    reload: webContents.reload,
    reloadIgnoringCache: webContents.reloadIgnoringCache,
    toggleDevTools: webContents.toggleDevTools,
    setIgnoreMenuShortcuts: webContents.setIgnoreMenuShortcuts,
    send: webContents.send,
    setZoomLevel: webContents.setZoomLevel,
    setWindowButtonPosition: window.setWindowButtonPosition,
    setBackgroundThrottling: webContents.setBackgroundThrottling,
    setAutoHideCursor: window.setAutoHideCursor,
    setFullScreen: window.setFullScreen,
    setOpacity: window.setOpacity,
    allWindowListeners: windowListenerRegistry,
    webContentsListeners,
    webContentsOnce: webContents.once,
    executeJavaScript: webContents.executeJavaScript,
    windowListeners,
  };
}

const layerDesktopClientSettings = Layer.mock(DesktopClientSettings.DesktopClientSettings)({
  get: Effect.succeedNone,
});

const layerElectronApp = (wasOpenedAtLogin = false) =>
  Layer.mock(ElectronApp.ElectronApp)({
    quit: Effect.void,
    wasOpenedAtLogin: Effect.succeed(wasOpenedAtLogin),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
  });

const layerDesktopAssets = Layer.succeed(DesktopAssets.DesktopAssets, {
  iconPaths: Effect.succeed({
    ico: Option.none<string>(),
    icns: Option.none<string>(),
    png: Option.none<string>(),
  }),
  resolveResourcePath: () => Effect.succeed(Option.none<string>()),
} satisfies DesktopAssets.DesktopAssets["Service"]);

const layerDesktopServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 3773,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3773"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  disableRetiredTailscaleServe: Effect.void,
  getAdvertisedEndpoints: Effect.die("unexpected getAdvertisedEndpoints"),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
} satisfies ElectronTheme.ElectronTheme["Service"]);

const layerDesktopEnvironmentFor = (platform: NodeJS.Platform) =>
  DesktopEnvironment.layer({ ...environmentInput, platform }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          T3CODE_PORT: "3773",
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        }),
      ),
    ),
  );

const layerDesktopEnvironment = layerDesktopEnvironmentFor(environmentInput.platform);

const desktopWindowBoundsEquivalence = Schema.toEquivalence(
  DesktopAppSettings.DesktopWindowBoundsSchema,
);

function layerTest(input: {
  readonly window: Electron.BrowserWindow;
  readonly createCount: Ref.Ref<number>;
  readonly mainWindow: Ref.Ref<Option.Option<Electron.BrowserWindow>>;
  readonly createdWindowOptions?: Electron.BrowserWindowConstructorOptions[];
  readonly desktopSettings?: DesktopAppSettings.DesktopSettings;
  readonly mainWindowBoundsUpdates?: DesktopAppSettings.DesktopWindowBounds[];
  readonly mainWindowMaximizedUpdates?: boolean[];
  readonly beforeMainWindowBoundsUpdate?: (
    bounds: DesktopAppSettings.DesktopWindowBounds,
  ) => Effect.Effect<void>;
  readonly setPreviewMainWindow?: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  readonly destroyAll?: Effect.Effect<void>;
  readonly onWindowCreate?: Effect.Effect<void>;
  readonly openedExternalUrls?: unknown[];
  readonly onCopyText?: (text: string) => Effect.Effect<void>;
  readonly onPopupTemplate?: (input: ElectronMenu.ElectronMenuTemplateInput) => Effect.Effect<void>;
  readonly previewZoomReapplies?: number[];
  readonly onReveal?: (window: Electron.BrowserWindow) => void;
  readonly focusedWindow?: Electron.BrowserWindow;
  readonly fallbackWindow?: Electron.BrowserWindow;
  readonly platform?: NodeJS.Platform;
  readonly wasOpenedAtLogin?: boolean;
  readonly appearanceWindows?: ReadonlyArray<{
    readonly window: Electron.BrowserWindow;
    readonly titleBarOverlay: boolean;
  }>;
  readonly primaryPasteEnabled?: boolean;
  readonly previewPasskeyBridgeEnabled?: boolean;
}) {
  let desktopSettings = input.desktopSettings ?? DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS;
  const layerDesktopAppSettings = Layer.succeed(DesktopAppSettings.DesktopAppSettings, {
    get: Effect.sync(() => desktopSettings),
    getPreferences: Effect.sync(() => desktopSettings),
    load: Effect.sync(() => desktopSettings),
    setMainWindowBounds: (bounds, isMaximized) =>
      Effect.gen(function* () {
        if (input.beforeMainWindowBoundsUpdate) {
          yield* input.beforeMainWindowBoundsUpdate(bounds);
        }
        const changed =
          desktopSettings.mainWindowBounds === null ||
          !desktopWindowBoundsEquivalence(desktopSettings.mainWindowBounds, bounds) ||
          desktopSettings.mainWindowMaximized !== isMaximized;
        if (changed) {
          desktopSettings = {
            ...desktopSettings,
            mainWindowBounds: bounds,
            mainWindowMaximized: isMaximized,
          };
          input.mainWindowBoundsUpdates?.push(bounds);
          input.mainWindowMaximizedUpdates?.push(isMaximized);
        }
        return { settings: desktopSettings, changed };
      }),
    setServerExposureMode: () => Effect.die("unexpected server exposure update"),
    setTailscaleServe: () => Effect.die("unexpected Tailscale Serve update"),
    setUpdateChannel: () => Effect.die("unexpected update channel change"),
    setWslBackendEnabled: () => Effect.die("unexpected WSL backend toggle"),
    setWslDistro: () => Effect.die("unexpected WSL distro change"),
    setWslOnly: () => Effect.die("unexpected WSL-only toggle"),
    setCustomFrontend: () => Effect.die("unexpected custom frontend change"),
    setLocalEnvironmentEnabled: () => Effect.die("unexpected local environment toggle"),
    applyWslWindowsFallback: Effect.die("unexpected WSL Windows fallback"),
    applyWslWindowsFallbackInMemory: Effect.die("unexpected WSL Windows fallback"),
    useWindowsForLaunch: Effect.die("unexpected WSL Windows fallback"),
  } satisfies DesktopAppSettings.DesktopAppSettings["Service"]);

  const layerElectronWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: (options) =>
      Effect.sync(() => {
        input.createdWindowOptions?.push(options);
      }).pipe(
        Effect.andThen(Ref.update(input.createCount, (count) => count + 1)),
        Effect.andThen(input.onWindowCreate ?? Effect.void),
        Effect.as(input.window),
      ),
    main: Ref.get(input.mainWindow),
    currentMainOrFirst: Ref.get(input.mainWindow).pipe(
      Effect.map(Option.orElse(() => Option.fromNullishOr(input.fallbackWindow ?? null))),
    ),
    focusedMainOrFirst:
      input.focusedWindow === undefined
        ? Ref.get(input.mainWindow)
        : Effect.succeedSome(input.focusedWindow),
    setMain: (window) => Ref.set(input.mainWindow, Option.some(window)),
    clearMain: () => Ref.set(input.mainWindow, Option.none()),
    prepareReveal: () => Effect.succeed(false),
    reveal: (window) => Effect.sync(() => input.onReveal?.(window)),
    sendAll: () => Effect.void,
    destroyAllImmediately: Effect.void,
    destroyAll: input.destroyAll ?? Effect.void,
    syncAllAppearance: (sync) =>
      input.appearanceWindows === undefined
        ? sync(input.window, { titleBarOverlay: true })
        : Effect.forEach(
            input.appearanceWindows,
            ({ window, titleBarOverlay }) => sync(window, { titleBarOverlay }),
            { discard: true },
          ),
  } satisfies ElectronWindow.ElectronWindow["Service"]);

  return DesktopWindow.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDesktopAssets,
        Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
          register: () => Effect.void,
          recordMetrics: () => Effect.void,
          shutdown: Effect.void,
          mainRendererGone: Stream.empty,
        }),
        input.platform === undefined
          ? layerDesktopEnvironment
          : layerDesktopEnvironmentFor(input.platform),
        layerDesktopAppSettings,
        layerDesktopClientSettings,
        layerDesktopServerExposure,
        DesktopState.layer,
        layerElectronApp(input.wasOpenedAtLogin),
        Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor)({ onSimpleEvent: () => Effect.void }),
        Layer.succeed(ElectronMenu.ElectronMenu, {
          pasteAndMatchStyle: Effect.void,
          setApplicationMenu: () => Effect.void,
          popupTemplate: input.onPopupTemplate ?? (() => Effect.void),
        }),
        Layer.succeed(ElectronShell.ElectronShell, {
          openExternal: (url) =>
            Effect.sync(() => {
              input.openedExternalUrls?.push(url);
              return true;
            }),
          openSystemSettings: () => Effect.succeed(true),
          copyText: input.onCopyText ?? (() => Effect.void),
          showItemInFolder: () => Effect.void,
          trashItem: () => Effect.succeed(false),
        } satisfies ElectronShell.ElectronShell["Service"]),
        layerElectronTheme,
        layerElectronWindow,
        Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, {
          enabled: input.primaryPasteEnabled ?? true,
        }),
        Layer.mock(PreviewPasskeys.PreviewPasskeys)({
          bridgeEnabled: input.previewPasskeyBridgeEnabled ?? false,
          installSessionHandlers: () => {},
          attachGuest: () => () => {},
        }),
        Layer.mock(PreviewManager.PreviewManager)({
          getBrowserSession: () => Effect.succeed({} as Electron.Session),
          setMainWindow: input.setPreviewMainWindow ?? (() => Effect.void),
          prepareWebview: () => Effect.void,
          forwardedShortcuts: () => [],
          isBrowserPartition: (partition) => partition.startsWith("persist:t3code-preview-"),
          getBrowserPartition: () => Effect.succeed("persist:t3code-preview-test"),
          reapplyZoom: () =>
            Effect.sync(() => {
              input.previewZoomReapplies?.push(input.window.webContents.getZoomLevel());
            }),
        }),
      ),
    ),
    Layer.merge(DesktopState.layer),
  );
}

const captureOne = DesktopSnapShotId.make("11111111-1111-4111-8111-111111111111");
const captureTwo = DesktopSnapShotId.make("22222222-2222-4222-8222-222222222222");

describe("DesktopWindow", () => {
  it("restores bounds only when the window fits within a connected display", () => {
    const persistedBounds = { x: 2040, y: 80, width: 1460, height: 900 };
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 2560, height: 1440 },
    ];

    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, displays),
      persistedBounds,
    );
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, [displays[0]!]),
      DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE,
    );
  });

  it("restores either half of a 1280px screen at the native minimum", () => {
    const display = { x: 0, y: 0, width: 1280, height: 800 };
    for (const x of [0, 640]) {
      const saved = { x, y: 40, ...DesktopAppSettings.MIN_MAIN_WINDOW_SIZE };
      assert.deepEqual(DesktopWindow.resolveInitialMainWindowBounds(saved, [display]), saved);
    }
  });

  it("rejects renderer navigations whose origin only serializes as null", () => {
    for (const applicationUrl of ["t3code://app/", "t3code-dev://app/"]) {
      assert.isTrue(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: `${applicationUrl}threads?id=1#latest`,
        }),
        applicationUrl,
      );
    }
    for (const navigationUrl of [
      "t3code://other/",
      "t3code://app.example/",
      "t3code://app:8080/",
      "t3code://user@other/",
      "t3code:app",
      "t3code-dev://app/",
      "file:///etc/passwd",
      "data:text/html,<p>hi</p>",
      "javascript:alert(1)",
      "about:blank",
      "blob:t3code://app/0b5e2c4a",
    ]) {
      assert.isFalse(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl: "t3code://app/",
          navigationUrl,
        }),
        navigationUrl,
      );
    }
    assert.isFalse(
      DesktopWindow.isSameOriginRendererNavigation({
        applicationUrl: "data:text/html,app",
        navigationUrl: "data:text/html,other",
      }),
    );
  });

  it.effect(
    "opens and reopens the window without backend readiness when local execution is disabled",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          createdWindowOptions: [],
          desktopSettings: {
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            localEnvironmentEnabled: false,
          },
        });
        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.createMainIfBackendReady;
          assert.equal(yield* Ref.get(createCount), 1);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.activate;
          assert.equal(yield* Ref.get(createCount), 2);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.dispatchMenuAction("chat.new");
          assert.equal(yield* Ref.get(createCount), 3);
          assert.equal(fakeWindow.focusContents.mock.calls.length, 1);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("background proofs open a paintable shell without a splash or chat focus", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
      try {
        vi.stubEnv("AGENT_NATIVE_BACKGROUND_PROOF", "1");
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.showConnectingSplash;
          assert.equal(yield* Ref.get(createCount), 0);
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          fake.windowListeners.get("ready-to-show")?.();
          yield* windows.dispatchMenuAction("chat.new");
          yield* windows.activate;
          assert.equal(yield* Ref.get(createCount), 1);
          assert.equal(createdWindowOptions[0]?.show, false);
          assert.equal(createdWindowOptions[0]?.webPreferences?.backgroundThrottling, false);
          assert.lengthOf(fake.setBackgroundThrottling.mock.calls, 0);
          assert.lengthOf(fake.focusContents.mock.calls, 0);
          assert.isTrue(fake.send.mock.calls.some(([, payload]) => payload === "chat.new"));
        }).pipe(
          Effect.provide(
            layerTest({ window: fake.window, createCount, mainWindow, createdWindowOptions }),
          ),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );

  it.effect("a login launch keeps the main window and splash hidden until activated", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const onReveal = vi.fn();
      const layer = layerTest({
        window: fake.window,
        createCount,
        mainWindow,
        onReveal,
        wasOpenedAtLogin: true,
      });

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.showConnectingSplash;
        assert.equal(yield* Ref.get(createCount), 0);
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.equal(yield* Ref.get(createCount), 1);
        assert.equal(fake.loadURL.mock.calls.length, 1);
        fake.windowListeners.get("ready-to-show")?.();
        assert.equal(onReveal.mock.calls.length, 0);

        yield* windows.activate;
        assert.deepEqual(onReveal.mock.calls, [[fake.window]]);
        assert.equal(yield* Ref.get(createCount), 1);

        fake.windowListeners.get("closed")?.();
        yield* windows.ensureMain;
        assert.equal(yield* Ref.get(createCount), 2);
        fake.windowListeners.get("ready-to-show")?.();
        assert.equal(onReveal.mock.calls.length, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each(["renderer", "backend"] as const)(
    "reveals the painted boot shell when %s becomes ready first",
    (first) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const reveal = vi.fn();
        const painted = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.ensureMain;
          assert.equal(fake.loadURL.mock.calls.length, 1);
          yield* windows.activate;
          yield* windows.revealOrCreateMain;
          yield* windows.dispatchMenuAction("open-settings");
          assert.equal(reveal.mock.calls.length, 0);
          if (first === "backend") {
            yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
            assert.equal(reveal.mock.calls.length, 0);
          }
          fake.windowListeners.get("ready-to-show")?.();
          yield* Effect.promise(() => painted.promise);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal(yield* Ref.get(createCount), 1);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendNotReady;
          yield* windows.activate;
          assert.equal(reveal.mock.calls.length, 2);
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => {
                reveal();
                painted.resolve();
              },
            }),
          ),
        );
      }),
  );

  it.effect("leaves Cmd+W to the renderer and blocks repeated presses", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const beforeInput = fakeWindow.webContentsListeners.get("before-input-event");
        if (!beforeInput) {
          return yield* Effect.die("before-input-event listener was not registered");
        }

        let prevented = false;
        const event = { preventDefault: () => (prevented = true) };
        const input = {
          type: "keyDown",
          isAutoRepeat: true,
          key: "W",
          meta: true,
          control: false,
          alt: false,
          shift: false,
        };
        beforeInput(event, input);
        assert.isTrue(prevented);

        prevented = false;
        beforeInput(event, { ...input, isAutoRepeat: false });
        assert.isFalse(prevented);

        prevented = false;
        beforeInput(event, { ...input, meta: false });
        assert.isFalse(prevented);

        assert.deepEqual(
          fakeWindow.setIgnoreMenuShortcuts.mock.calls.map(([ignore]) => ignore),
          [true, true, false],
        );
        beforeInput(event, { ...input, key: "r", isAutoRepeat: false });
        assert.isFalse(fakeWindow.setIgnoreMenuShortcuts.mock.lastCall?.[0]);
      }).pipe(Effect.provide(layer));
    }),
  );

  // Chromium hands the main window's zoom level down to embedded preview
  // guests, so every app zoom has to put the preview browser back at its own
  // zoom or zooming the UI drags the previewed page with it.
  it.effect("zooms main with a focused popup and reapplies preview zoom", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const previewZoomReapplies: number[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        previewZoomReapplies,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("in");
        yield* desktopWindow.zoomMain("reset");

        assert.deepEqual(
          fakeWindow.setZoomLevel.mock.calls.map(([level]) => level),
          [-0.5, -1, -0.5, 0],
        );
        assert.deepEqual(previewZoomReapplies, [-0.5, -1, -0.5, 0]);
        assert.equal(popup.setZoomLevel.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("protects main-window editors on reload even when a popup has focus", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const dirty = {
          synced: true,
          frames: [
            { id: "gridcraft", title: "GridCraft", unsaved: "true" },
            { id: "wordcraft", title: "WordCraft", unsaved: null },
          ],
        };
        const showMessageBox = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
        setUnsavedEditorsDeps({ showMessageBox });
        try {
          fakeWindow.executeJavaScript.mockResolvedValueOnce(dirty);
          yield* desktopWindow.runMainContentsCommand("forceReload");
          assert.equal(fakeWindow.reloadIgnoringCache.mock.calls.length, 0);
          fakeWindow.executeJavaScript.mockResolvedValueOnce(dirty);
          yield* desktopWindow.runMainContentsCommand("reload");
          assert.equal(fakeWindow.reload.mock.calls.length, 0);
          yield* desktopWindow.runMainContentsCommand("toggleDevTools");
          yield* desktopWindow.runMainContentsCommand("reload");
          assert.equal(showMessageBox.mock.calls.length, 2);
          showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
          fakeWindow.executeJavaScript.mockResolvedValueOnce(dirty);
          yield* desktopWindow.runMainContentsCommand("forceReload");
          assert.equal(showMessageBox.mock.calls.length, 3);
        } finally {
          setUnsavedEditorsDeps(undefined);
        }
        yield* desktopWindow.dispatchMenuAction("open-settings");

        assert.deepEqual(fakeWindow.send.mock.calls, [["desktop:menu-action", "open-settings"]]);
        assert.equal(popup.send.mock.calls.length, 0);
        assert.equal(fakeWindow.reload.mock.calls.length, 1);
        assert.equal(fakeWindow.reloadIgnoringCache.mock.calls.length, 1);
        assert.equal(fakeWindow.toggleDevTools.mock.calls.length, 1);
        assert.equal(popup.reload.mock.calls.length, 0);
        assert.equal(popup.reloadIgnoringCache.mock.calls.length, 0);
        assert.equal(popup.toggleDevTools.mock.calls.length, 0);

        const openSettingsWhileLoading = Effect.gen(function* () {
          fakeWindow.window.webContents.isLoadingMainFrame = () => true;
          yield* desktopWindow.dispatchMenuAction("open-settings");
          fakeWindow.webContentsOnce.mock.calls.findLast(
            ([name]) => name === "did-finish-load",
          )?.[1]();
        });
        // A reload keeps its page and gets the message; a new window opens at Settings.
        yield* openSettingsWhileLoading;
        assert.equal(fakeWindow.send.mock.calls.length, 2);
        assert.equal(fakeWindow.loadURL.mock.lastCall?.[0], "t3code-dev://app/");
        yield* Ref.set(mainWindow, Option.none());
        yield* openSettingsWhileLoading;
        assert.equal(fakeWindow.send.mock.calls.length, 2);
        assert.equal(fakeWindow.loadURL.mock.lastCall?.[0], "t3code-dev://app/#/settings");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not open main or splash windows once quitting has started", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.quitting, true);

        yield* windows.showConnectingSplash;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        yield* windows.activate;
        yield* windows.dispatchMenuAction("open-settings");
        for (const creation of [
          windows.createMain,
          windows.ensureMain,
          windows.revealOrCreateMain,
        ]) {
          assert.isTrue(Exit.isFailure(yield* Effect.exit(creation)));
        }

        assert.equal(yield* Ref.get(createCount), 0);
        assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
        assert.equal(fake.send.mock.calls.length, 0);
      }).pipe(Effect.provide(layerTest({ window: fake.window, createCount, mainWindow })));
    }),
  );

  it.effect("persists normal bounds and state for a maximized window", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.isMaximized.mockReturnValue(true);
      fakeWindow.getBounds.mockReturnValue({ x: 0, y: 0, width: 1920, height: 1080 });
      fakeWindow.getNormalBounds.mockReturnValue({ x: 220, y: 140, width: 1380, height: 920 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const mainWindowMaximizedUpdates: boolean[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        mainWindowMaximizedUpdates,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const close = fakeWindow.windowListeners.get("close");
        if (!close) {
          return yield* Effect.die("window close listener was not registered");
        }
        close({ preventDefault: () => {} });
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(mainWindowBoundsUpdates, [{ x: 220, y: 140, width: 1380, height: 920 }]);
        assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        assert.equal(fakeWindow.getNormalBounds.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([{ normal: "on display 1", width: 1920, height: 1080, x: 220 }])(
    "persists bounds on the display a maximized window was moved to ($width x $height, normal $normal)",
    ({ width, height, x }) =>
      Effect.gen(function* () {
        const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
        const displayTwo = { x: 1920, y: 0, width, height };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        getAllDisplays.mockReturnValue([
          { bounds: displayOne, workArea: displayOne },
          { bounds: displayTwo, workArea: displayTwo },
        ] as unknown as Electron.Display[]);
        const fakeWindow = makeFakeBrowserWindow();
        fakeWindow.isMaximized.mockReturnValue(true);
        fakeWindow.getBounds.mockReturnValue(displayTwo);
        fakeWindow.getNormalBounds.mockReturnValue({ x, y: 140, width: 1380, height: 920 });
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
        const mainWindowMaximizedUpdates: boolean[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          mainWindowBoundsUpdates,
          mainWindowMaximizedUpdates,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const move = fakeWindow.windowListeners.get("move");
          if (!move) {
            return yield* Effect.die("window move listener was not registered");
          }
          move();
          yield* TestClock.adjust(500);
          yield* Effect.promise(() => Promise.resolve());

          const persisted = mainWindowBoundsUpdates.at(-1);
          assert.isDefined(persisted, "maximized window bounds were not persisted");
          const persistedDisplay = [displayOne, displayTwo].findIndex(
            (display) =>
              persisted.x >= display.x &&
              persisted.y >= display.y &&
              persisted.x + persisted.width <= display.x + display.width &&
              persisted.y + persisted.height <= display.y + display.height,
          );
          assert.equal(
            persistedDisplay,
            1,
            `window maximized on display 2 persisted bounds ${JSON.stringify(persisted)}, which restore on display ${persistedDisplay + 1}`,
          );
          assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
        );
      }),
  );

  it.effect(
    "keeps a window unmaximized after its display was removed inside the remaining one",
    () =>
      Effect.gen(function* () {
        const workArea = { x: 0, y: 33, width: 1512, height: 949 };
        const display = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea };
        const removedBounds = { x: 0, y: -1080, width: 1920, height: 1080 };
        const removedDisplay = { id: 2, bounds: removedBounds, workArea: removedBounds };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        const getDisplayMatching = vi.mocked(Electron.screen.getDisplayMatching);
        const initialDisplayMatching = getDisplayMatching.getMockImplementation()!;
        getAllDisplays.mockReturnValue([display, removedDisplay] as unknown as Electron.Display[]);
        getDisplayMatching.mockReturnValue(display as unknown as Electron.Display);
        const fakeWindow = makeFakeBrowserWindow();
        let bounds: Electron.Rectangle = removedBounds;
        fakeWindow.getBounds.mockImplementation(() => bounds);
        fakeWindow.setBounds.mockImplementation((next: Partial<Electron.Rectangle>) => {
          bounds = { ...bounds, ...next };
        });
        fakeWindow.isMaximized.mockReturnValue(true);
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          mainWindowBoundsUpdates,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          fakeWindow.windowListeners.get("maximize")?.();
          getAllDisplays.mockReturnValue([display] as unknown as Electron.Display[]);
          bounds = workArea;
          fakeWindow.windowListeners.get("maximize")?.();

          // macOS restores the removed display's frame, limiting its height but not its width.
          fakeWindow.isMaximized.mockReturnValue(false);
          bounds = { x: 0, y: 33, width: 1920, height: 949 };
          fakeWindow.windowListeners.get("resize")?.();
          fakeWindow.windowListeners.get("unmaximize")?.();
          yield* TestClock.adjust(500);
          yield* Effect.promise(() => Promise.resolve());

          const persisted = mainWindowBoundsUpdates.at(-1);
          assert.isDefined(persisted);
          for (const actual of [bounds, persisted]) {
            assert.isAtLeast(actual.x, workArea.x);
            assert.isAtMost(actual.x + actual.width, workArea.x + workArea.width);
          }
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(
            Effect.sync(() => {
              getAllDisplays.mockReset();
              getDisplayMatching.mockImplementation(initialDisplayMatching);
            }),
          ),
        );
      }),
  );

  it.effect.each([
    { closeToTray: true, quitting: false, sessionEnding: false, expectHidden: true },
    { closeToTray: false, quitting: false, sessionEnding: false, expectHidden: false },
    { closeToTray: true, quitting: true, sessionEnding: false, expectHidden: false },
    { closeToTray: true, quitting: false, sessionEnding: true, expectHidden: false },
  ] as const)(
    "hides instead of closing only while the tray owns the app (closeToTray=$closeToTray quitting=$quitting sessionEnding=$sessionEnding)",
    ({ closeToTray, quitting, sessionEnding, expectHidden }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
          // Quitting before creation blocks the window; flip the refs after it exists.
          yield* Ref.set(state.closeToTray, closeToTray);
          yield* Ref.set(state.quitting, quitting);

          const close = fakeWindow.windowListeners.get("close");
          const sessionEnd = fakeWindow.windowListeners.get("session-end");
          if (!close) {
            return yield* Effect.die("window lifecycle listeners were not registered");
          }
          fakeWindow.windowListeners.get("query-session-end")?.();
          if (sessionEnding) sessionEnd?.();
          const preventDefault = vi.fn();
          close({ preventDefault });
          yield* Effect.promise(() => Promise.resolve());

          // A real close waits for the editor check. Hiding to tray prevents it once without discarding.
          assert.equal(preventDefault.mock.calls.length, quitting || sessionEnding ? 0 : 1);
          assert.equal(fakeWindow.hide.mock.calls.length, expectHidden ? 1 : 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each([{ available: true }, { available: false }] as const)(
    "on Linux, closing to the tray never hides the window without a tray host (available=$available)",
    ({ available }) =>
      Effect.gen(function* () {
        trayHost.available = available;
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          platform: "linux",
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
          yield* Ref.set(state.closeToTray, true);

          const close = fakeWindow.windowListeners.get("close");
          if (!close) return yield* Effect.die("the close listener was not registered");
          close({ preventDefault: vi.fn() });
          assert.equal(fakeWindow.hide.mock.calls.length, available ? 1 : 0);
          assert.equal(fakeWindow.close.mock.calls.length, available ? 0 : 1);

          // Without a tray, the second close must wait for unsaved editors before destroying the window.
          const preventDefault = vi.fn();
          close({ preventDefault });
          assert.equal(preventDefault.mock.calls.length, 1);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "brings the window back after the renderer dies more often than the reload budget",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const renderProcessGone = fakeWindow.webContentsListeners.get("render-process-gone");
          if (!renderProcessGone) {
            return yield* Effect.die("render-process-gone listener was not registered");
          }
          for (let crash = 1; crash <= 4; crash++) {
            const loadsBefore = fakeWindow.loadURL.mock.calls.length;
            renderProcessGone({}, { reason: "oom", exitCode: -536870904 });
            yield* TestClock.adjust(crash < 4 ? 1_000 : 60_000);
            yield* Effect.promise(() => Promise.resolve());
            assert.isAbove(
              fakeWindow.loadURL.mock.calls.length,
              loadsBefore,
              `window shows nothing after renderer crash ${crash}`,
            );
          }
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("runs every close listener in registration order", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const closeListeners = fakeWindow.allWindowListeners.get("close") ?? [];
        assert.equal(closeListeners.length, 2);

        const invocationOrder: number[] = [];
        closeListeners.forEach((listener, index) => {
          closeListeners[index] = (...args) => {
            invocationOrder.push(index);
            listener(...args);
          };
        });

        const close = fakeWindow.windowListeners.get("close");
        if (!close) {
          return yield* Effect.die("window close listener was not registered");
        }
        close({ preventDefault: () => {} });
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(invocationOrder, [0, 1]);
      }).pipe(Effect.provide(layer));
    }),
  );
  it.effect.each([
    {
      primaryPasteEnabled: false,
      expected: [PASSKEY_BRIDGE_ARGUMENT, PRIMARY_PASTE_DISABLED_ARGUMENT],
    },
  ])(
    "isolates preview guests and passes them the primary-paste setting (enabled: $primaryPasteEnabled)",
    ({ primaryPasteEnabled, expected }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          primaryPasteEnabled,
          previewPasskeyBridgeEnabled: true,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const willAttachWebview = fakeWindow.webContentsListeners.get("will-attach-webview");
          if (!willAttachWebview) {
            return yield* Effect.die("will-attach-webview listener was not registered");
          }
          const webPreferences: Electron.WebPreferences = { preload: "/repo/elsewhere/other.cjs" };
          willAttachWebview({ preventDefault: () => {} }, webPreferences, {
            partition: "persist:t3code-preview-test",
          });

          assert.deepEqual(webPreferences.additionalArguments, expected);
          assert.isTrue(webPreferences.contextIsolation);
          assert.equal(webPreferences.zoomMode, "isolated");
          assert.equal(
            webPreferences.preload,
            "/repo/apps/desktop/dist-electron/preview-pick-preload.cjs",
          );

          const appPreload = (src: string) => {
            const preferences: Electron.WebPreferences = { preload: "/page-chosen.cjs" };
            willAttachWebview({ preventDefault: () => {} }, preferences, {
              partition: "persist:t3code-preview-agent-native-app-mail",
              src,
            });
            return preferences.preload;
          };
          assert.match(
            appPreload("https://mail.example.test/?compose=1&inline=1") ?? "",
            /inline-app-preload\.cjs$/,
          );
          assert.isUndefined(appPreload("https://mail.example.test/?compose=1"));
          assert.isUndefined(appPreload("not a url"));
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("opens mounted app sign-in flows in the app session", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });
      const labs = "https://labs.agent-native.com";

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const didAttach = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttach) return yield* Effect.die("did-attach-webview listener was not registered");

        const attachGuest = (pageUrl: string, id: number) =>
          Effect.promise(async () => {
            const handlers: Array<(details: { url: string }) => { action: string }> = [];
            let installed!: () => void;
            const ready = new Promise<void>((resolve) => (installed = resolve));
            const guestSession = {};
            registerAppSession(guestSession, labs);
            const guest = {
              id,
              hostWebContents: fakeWindow.window.webContents,
              session: guestSession,
              getType: () => "webview",
              getURL: () => pageUrl,
              isDestroyed: () => false,
              on: vi.fn(),
              once: vi.fn(),
              off: vi.fn(),
              setWindowOpenHandler: vi.fn(
                (handler: (details: { url: string }) => { action: string }) => {
                  handlers.push(handler);
                  // The first handler denies everything until the guest is prepared; the second is the real one.
                  if (handlers.length === 2) installed();
                },
              ),
            };
            didAttach({}, guest);
            await ready;
            return handlers[1]!;
          });

        const calendar = yield* attachGuest(`${labs}/calendar-2/`, 30);
        const zoomStart = `${labs}/calendar-2/_agent-native/connections/oauth/zoom/start?scope=user`;
        assert.equal(calendar({ url: zoomStart }).action, "allow");
        assert.equal(
          calendar({ url: `${labs}/calendar-2/_agent-native/connections/oauth/slack/start` })
            .action,
          "allow",
        );
        assert.deepEqual(vi.mocked(fakeWindow.window.webContents.send).mock.calls, []);

        const analytics = yield* attachGuest(`${labs}/analytics-2/settings`, 31);
        const bigquery = `${labs}/analytics-2/_agent-native/connections/oauth/bigquery/start?scope=user`;
        assert.equal(analytics({ url: bigquery }).action, "allow");
        assert.equal(
          calendar({
            url: `${labs}/calendar-2/_agent-native/connections/oauth/google_calendar/start`,
          }).action,
          "allow",
        );
        // The exact URLs from the Analytics Builder.io connect flow.
        assert.equal(analytics({ url: "about:blank" }).action, "allow");
        assert.equal(
          analytics({
            url: `${labs}/analytics-2/_agent-native/oauth/popup?utm_source=agent-native&utm_medium=product`,
          }).action,
          "allow",
        );
        assert.deepEqual(openedExternalUrls, []);
        // A connect URL is not a popup entry: it opens in the in-app browser like any other link, never in a window.
        const connect = "https://builder.io/cli-auth?client_id=x";
        assert.equal(analytics({ url: connect }).action, "deny");
        assert.deepEqual(openedExternalUrls, []);
        assert.deepEqual(vi.mocked(fakeWindow.window.webContents.send).mock.calls, [
          [WEB_LINK_OPEN_CHANNEL, connect],
        ]);

        // A page that isn't a mounted workspace app gets no blank popup.
        const unmounted = yield* attachGuest(`${labs}/`, 32);
        assert.equal(unmounted({ url: "about:blank" }).action, "deny");
        const other = yield* attachGuest(`${labs}/analytics-2/settings`, 33);
        // Another app's waiting page is just a link: the in-app browser opens it, never a window of ours.
        assert.equal(other({ url: zoomStart }).action, "deny");
        const otherWaiting = `${labs}/mail-2/_agent-native/oauth/popup?x=1`;
        assert.equal(other({ url: otherWaiting }).action, "deny");
        assert.equal(other({ url: "javascript:void(0)" }).action, "deny");
        assert.deepEqual(openedExternalUrls, []);
        assert.deepEqual(
          vi.mocked(fakeWindow.window.webContents.send).mock.calls.map(([, url]) => url),
          [connect, zoomStart, otherWaiting],
        );
        // The two refusals that went nowhere tell the guest's page; admitted popups and browser links don't.
        assert.equal(fakeWindow.executeJavaScript.mock.calls.length, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it("returns a sign-in callback on the app's own origin to the app's root", () => {
    const labs = "https://labs.agent-native.com";
    const callback = `${labs}/calendar-2/_agent-native/google/callback?code=c&state=s`;
    const link = "agentnative://oauth-complete?token=secret-token&state=secret-state";
    assert.equal(oauthCompleteReturnUrl(link, callback, labs), `${labs}/calendar-2`);
    assert.equal(
      oauthCompleteReturnUrl(
        "agentnative-nightly://oauth-complete",
        "https://crm.example/_agent-native/google/callback",
        "https://crm.example",
      ),
      "https://crm.example/",
    );
    for (const [url, page, origin] of [
      ["agentnative://open?token=t", callback, labs],
      ["https://accounts.google.com/o/oauth2/auth", callback, labs],
      [link, callback, undefined],
      [link, callback, "https://other.example"],
      [link, "https://evil.example/_agent-native/google/callback", labs],
      [link, `${labs}/calendar-2/settings`, labs],
      [link, "https://user:pw@labs.agent-native.com/_agent-native/x", labs],
      [link, "not a url", labs],
    ] as const)
      assert.isUndefined(oauthCompleteReturnUrl(url, page, origin));
  });

  it.effect("sends a finished in-app sign-in back to the app instead of a dead link", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });
      const labs = "https://labs.agent-native.com";
      const link = "agentnative://oauth-complete?token=secret-token&state=secret-state";

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const didAttach = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttach) return yield* Effect.die("did-attach-webview listener was not registered");

        const attachGuest = (origin: string, id: number) => {
          const guestSession = {};
          registerAppSession(guestSession, origin);
          const listeners = new NodeEvents.EventEmitter();
          const guest = {
            id,
            hostWebContents: fakeWindow.window.webContents,
            session: guestSession,
            page: `${origin}/calendar-2/_agent-native/google/callback?code=c&state=s`,
            getType: () => "webview",
            getURL: () => guest.page,
            isDestroyed: () => false,
            loadURL: vi.fn(() => Promise.resolve()),
            reload: vi.fn(),
            on: vi.fn((name: string, listener: (...args: readonly unknown[]) => void) => {
              listeners.on(name, listener);
            }),
            once: vi.fn(),
            off: vi.fn(),
            setWindowOpenHandler: vi.fn(),
          };
          didAttach({}, guest);
          const navigate = (url: string) => {
            const preventDefault = vi.fn();
            listeners.emit("will-navigate", { preventDefault }, url);
            return preventDefault.mock.calls.length;
          };
          return { guest, navigate };
        };

        const calendar = attachGuest(labs, 41);
        assert.equal(calendar.navigate(link), 1);
        assert.deepEqual(calendar.guest.loadURL.mock.calls, [[`${labs}/calendar-2`]]);
        // Ordinary sign-in steps and pages that are not the callback keep navigating.
        assert.equal(calendar.navigate("https://accounts.google.com/o/oauth2/auth"), 0);
        calendar.guest.page = "https://accounts.google.com/signin";
        assert.equal(calendar.navigate(link), 0);
        calendar.guest.page = `${labs}/calendar-2/settings`;
        assert.equal(calendar.navigate(link), 0);
        // A registered app without hosted sign-in never gets a return.
        const local = attachGuest("http://127.0.0.1:4100", 42);
        assert.equal(local.navigate(link), 0);
        assert.equal(local.guest.loadURL.mock.calls.length, 0);
        assert.equal(calendar.guest.loadURL.mock.calls.length, 1);
        assert.deepEqual(openedExternalUrls, []);
        const sent = JSON.stringify([
          calendar.guest.loadURL.mock.calls,
          vi.mocked(fakeWindow.window.webContents.send).mock.calls,
        ]);
        assert.notInclude(sent, "secret-token");
        assert.notInclude(sent, "secret-state");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("closes a finished sign-in window and reloads the app that opened it", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });
      const labs = "https://labs.agent-native.com";
      const link = "agentnative://oauth-complete?token=secret-token&state=secret-state";

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const didAttach = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttach) return yield* Effect.die("did-attach-webview listener was not registered");

        const openSignIn = (id: number, url = `${labs}/_agent-native/oauth/popup`, origin = labs) =>
          Effect.promise(async () => {
            const handlers: Array<
              (details: { url: string }) => {
                action: string;
                createWindow?: (options: object) => unknown;
              }
            > = [];
            let installed!: () => void;
            const ready = new Promise<void>((resolve) => (installed = resolve));
            const guestSession = {};
            registerAppSession(guestSession, origin);
            const guest = {
              id,
              hostWebContents: fakeWindow.window.webContents,
              session: guestSession,
              getType: () => "webview",
              getURL: () => `${origin}/calendar-2/settings`,
              isDestroyed: () => false,
              loadURL: vi.fn(() => Promise.resolve()),
              reload: vi.fn(),
              on: vi.fn(),
              once: vi.fn(),
              off: vi.fn(),
              setWindowOpenHandler: vi.fn((handler: (typeof handlers)[number]) => {
                handlers.push(handler);
                if (handlers.length === 2) installed();
              }),
            };
            didAttach({}, guest);
            await ready;
            const opened = handlers[1]!({ url });
            assert.equal(opened.action, "allow");
            const child = opened.createWindow!({ webPreferences: {} }) as Electron.WebContents;
            assert.strictEqual(child.session, guestSession);
            const popup = authPopups.created.at(-1)!;
            const navigate = (url: string) => {
              const preventDefault = vi.fn();
              popup.listeners.emit("will-navigate", { preventDefault }, url);
              return preventDefault.mock.calls.length;
            };
            return { guest, popup, navigate, child, retry: handlers[1]! };
          });

        const signIn = yield* openSignIn(51);
        // Ordinary steps of the sign-in, and the link anywhere but the app's callback page, change nothing.
        signIn.popup.url = "https://accounts.google.com/signin";
        assert.equal(signIn.navigate("https://accounts.google.com/o/oauth2/auth"), 0);
        assert.equal(signIn.navigate(link), 0);
        signIn.popup.url = "https://evil.example/_agent-native/google/callback";
        assert.equal(signIn.navigate(link), 0);
        signIn.popup.url = `${labs}/calendar-2/_agent-native/google/callback?code=c&state=s`;
        assert.equal(signIn.navigate("agentnative://open?token=t"), 0);
        assert.equal(signIn.popup.destroy.mock.calls.length, 0);
        assert.equal(signIn.guest.reload.mock.calls.length, 0);
        // A superseded load still aborts quietly; any other failure still closes the window.
        signIn.popup.listeners.emit("did-fail-load", {}, -3, "", "", true);
        assert.equal(signIn.popup.destroy.mock.calls.length, 0);

        assert.equal(signIn.navigate(link), 1);
        assert.equal(signIn.popup.destroy.mock.calls.length, 1);
        assert.equal(signIn.guest.reload.mock.calls.length, 1);
        assert.equal(signIn.guest.loadURL.mock.calls.length, 0);
        assert.deepEqual(openedExternalUrls, []);

        for (const [id, event] of [
          [53, "will-redirect"],
          [54, "will-navigate"],
        ] as const) {
          const zoom = yield* openSignIn(
            id,
            `${labs}/calendar-2/_agent-native/connections/oauth/zoom/start`,
          );
          zoom.popup.url = "https://zoom.example/authorize";
          zoom.popup.listeners.emit(
            event,
            {},
            `${labs}/calendar-2/_agent-native/connections/oauth/zoom/callback`,
            false,
            true,
          );
          zoom.popup.listeners.emit("did-navigate", {}, `${labs}/calendar-2/settings`);
          assert.equal(zoom.popup.destroy.mock.calls.length, 1);
          assert.equal(zoom.guest.reload.mock.calls.length, 0);
          assert.equal(zoom.guest.loadURL.mock.calls.length, 0);
        }

        const bigquery = `${labs}/calendar-2/_agent-native/connections/oauth/bigquery/start`;
        const cancelled = yield* openSignIn(58, bigquery);
        const progressCalls = fakeWindow.executeJavaScript.mock.calls;
        assert.include(String(progressCalls.at(-1)?.[0]), '"active":true');
        cancelled.popup.visible = true;
        const beforeRepeat = progressCalls.length;
        assert.equal(cancelled.retry({ url: bigquery }).action, "deny");
        assert.equal(progressCalls.length, beforeRepeat);
        assert.equal(cancelled.popup.focus.mock.calls.length, 1);
        notifyPopupExternalConsent(cancelled.child.session, cancelled.child.id, true);
        assert.include(String(progressCalls.at(-1)?.[0]), "false");
        assert.equal(cancelled.retry({ url: bigquery }).action, "allow");
        assert.equal(cancelled.popup.destroy.mock.calls.length, 1);
        const refused = yield* openSignIn(59, bigquery);
        notifyPopupExternalConsent(refused.child.session, refused.child.id, false);
        assert.equal(refused.popup.destroy.mock.calls.length, 1);
        const completed = yield* openSignIn(60, bigquery);
        const authorize = "https://accounts.google.com/o/oauth2/v2/auth";
        notifyPopupExternalConsent(completed.child.session, completed.child.id, true, authorize);
        completed.popup.listeners.emit(
          "did-fail-load",
          {},
          -20,
          "ERR_BLOCKED_BY_CLIENT",
          authorize,
          true,
        );
        yield* TestClock.adjust(60_000);
        assert.equal(completed.popup.destroy.mock.calls.length, 0);
        assert.notInclude(JSON.stringify(fakeWindow.executeJavaScript.mock.calls), "timeout");
        completed.popup.url = `${labs}/calendar-2/_agent-native/oauth/popup?complete=workspace-connection`;
        completed.popup.listeners.emit("did-finish-load");
        assert.equal(completed.popup.destroy.mock.calls.length, 1);

        for (const [id, waiting] of [
          [65, labs + "/_agent-native/oauth/popup"],
          [66, labs + "/calendar-2/_agent-native/oauth/popup?utm_source=agent-native"],
        ] as const) {
          const flow = yield* openSignIn(id, waiting);
          flow.popup.listeners.emit("did-start-navigation", {}, waiting, false, true);
          flow.popup.listeners.emit("did-navigate", {}, waiting, 200);
          flow.popup.listeners.emit("did-navigate", {}, labs + "/calendar-2/settings", 200);
          assert.equal(flow.popup.destroy.mock.calls.length, 0);
        }
        for (const [id, path, status] of [
          [61, "/_agent-native/google/callback", 403],
          [62, "/calendar-2/_agent-native/google/callback", 200],
          [63, "/_agent-native/google/callback", 403],
          [64, "/_agent-native/google/callback", 200],
        ] as const) {
          const origin = id >= 63 ? "https://beta.crm-2.agent-native.com" : labs;
          const declined = yield* openSignIn(
            id,
            id >= 63 ? origin + "/_agent-native/oauth/popup" : bigquery,
            origin,
          );
          fakeWindow.executeJavaScript.mockClear();
          const callback = labs + path;
          notifyPopupExternalConsent(
            declined.child.session,
            declined.child.id,
            true,
            authorize + "?redirect_uri=" + encodeURIComponent(callback),
          );
          declined.popup.listeners.emit("did-start-navigation", {}, callback, false, true);
          declined.popup.listeners.emit(
            "did-navigate",
            {},
            status === 403 ? callback : labs + "/calendar-2?oauth_error=declined",
            status,
          );
          assert.equal(declined.popup.destroy.mock.calls.length, 1);
          assert.include(JSON.stringify(fakeWindow.executeJavaScript.mock.calls), "provider-error");
        }
        const start = `${labs}/calendar-2/_agent-native/connections/oauth/zoom/start`;
        const stalled = yield* openSignIn(55, start);
        const active = yield* openSignIn(56, start);
        active.popup.listeners.emit("did-navigate", {}, "https://zoom.example/signin");
        const progressing = yield* openSignIn(57, start);
        yield* TestClock.adjust(15_000);
        progressing.popup.listeners.emit(
          "will-redirect",
          {},
          "https://zoom.example/signin",
          false,
          true,
        );
        yield* TestClock.adjust(5_001);
        assert.equal(progressing.popup.destroy.mock.calls.length, 0);
        yield* TestClock.adjust(15_000);
        assert.equal(progressing.popup.destroy.mock.calls.length, 1);
        assert.include(JSON.stringify(fakeWindow.executeJavaScript.mock.calls), "timeout");
        assert.equal(stalled.popup.destroy.mock.calls.length, 1);
        assert.equal(stalled.guest.reload.mock.calls.length, 0);
        assert.equal(active.popup.destroy.mock.calls.length, 0);
        assert.equal(
          stalled.guest.setWindowOpenHandler.mock.calls.at(-1)![0]({ url: start }).action,
          "allow",
        );
        active.popup.listeners.emit(
          "will-redirect",
          {},
          start.replace("/start", "/callback"),
          false,
          true,
        );
        active.popup.listeners.emit(
          "did-navigate",
          {},
          `${labs}/calendar-2/settings?oauth_error=denied`,
        );
        assert.equal(active.popup.destroy.mock.calls.length, 1);
        assert.include(JSON.stringify(fakeWindow.executeJavaScript.mock.calls), "provider-error");

        const failed = yield* openSignIn(52);
        failed.popup.listeners.emit("did-fail-load", {}, -105, "", "", true);
        assert.equal(failed.popup.destroy.mock.calls.length, 1);
        assert.equal(failed.guest.reload.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens agent-share navigations from registered app webviews", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });
      const appOrigin = "https://clips.agent-native.com";

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const didAttach = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttach) return yield* Effect.die("did-attach-webview listener was not registered");

        const guestSession = {};
        registerAppSession(guestSession, appOrigin);
        const guestListeners = new Map<string, (...args: readonly unknown[]) => void>();
        const guest = {
          id: 34,
          hostWebContents: fakeWindow.window.webContents,
          session: guestSession,
          getType: () => "webview",
          getURL: () => `${appOrigin}/share/recording`,
          isDestroyed: () => false,
          on: vi.fn((name: string, listener: (...args: readonly unknown[]) => void) => {
            guestListeners.set(name, listener);
          }),
          once: vi.fn(),
          off: vi.fn(),
          setWindowOpenHandler: vi.fn(),
        };
        didAttach({}, guest);

        const willNavigate = guestListeners.get("will-navigate");
        if (!willNavigate) return yield* Effect.die("guest navigation handler was not registered");
        const preventDefault = vi.fn();
        const url = "claude://claude.ai/new?q=Review%20this%20clip";
        willNavigate({ preventDefault }, url);
        yield* Effect.promise(() => Promise.resolve());

        assert.equal(preventDefault.mock.calls.length, 1);
        assert.deepEqual(openedExternalUrls, [url]);

        const rejectedNavigation = vi.fn();
        willNavigate(
          { preventDefault: rejectedNavigation },
          "claude://evil.example/new?q=not-a-share",
        );
        assert.equal(rejectedNavigation.mock.calls.length, 0);
        assert.deepEqual(openedExternalUrls, [url]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens safe off-origin renderer navigations in the system browser", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const willNavigate = fakeWindow.webContentsListeners.get("will-navigate");
        if (!willNavigate) {
          return yield* Effect.die("will-navigate listener was not registered");
        }
        for (const [url, expectedPrevented] of [
          ["t3code-dev://app/threads?id=1#latest", false],
          ["t3code-dev://other/", true],
          ["t3code://app/", true],
        ] as const) {
          const preventDefault = vi.fn();
          willNavigate({ preventDefault }, url);
          assert.equal(preventDefault.mock.calls.length, expectedPrevented ? 1 : 0, url);
        }
        assert.deepEqual(openedExternalUrls, []);

        let prevented = false;
        willNavigate(
          {
            preventDefault: () => {
              prevented = true;
            },
          },
          "https://accounts.microsoft.com/oauth",
        );
        yield* Effect.promise(() => Promise.resolve());

        assert.isTrue(prevented);
        assert.deepEqual(openedExternalUrls, ["https://accounts.microsoft.com/oauth"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens external links from embedded app frames in the in-app browser", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });
      const app = "agentnative-app://squoosh.artcraft.invalid/";

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const willFrameNavigate = fakeWindow.webContentsListeners.get("will-frame-navigate");
        if (!willFrameNavigate) return yield* Effect.die("will-frame-navigate was not registered");
        const navigate = (url: string, initiator = app) => {
          const preventDefault = vi.fn();
          willFrameNavigate({ url, initiator: { url: initiator }, preventDefault });
          return preventDefault.mock.calls.length;
        };

        assert.equal(navigate("https://github.com/GoogleChromeLabs/squoosh"), 1);
        assert.equal(navigate(`${app}editor`), 0);
        assert.equal(navigate("https://example.com/", "https://example.com/other"), 0);
        assert.deepEqual(vi.mocked(fakeWindow.window.webContents.send).mock.calls, [
          [WEB_LINK_OPEN_CHANNEL, "https://github.com/GoogleChromeLabs/squoosh"],
        ]);

        const openHandler = vi.mocked(fakeWindow.window.webContents.setWindowOpenHandler).mock
          .lastCall?.[0];
        if (!openHandler) return yield* Effect.die("window open handler was not registered");
        const popup = (url: string, frameUrl: string) =>
          openHandler({ url, referrer: { url: frameUrl } } as Electron.HandlerDetails);
        assert.equal(popup("https://github.com/login", app).action, "deny");
        assert.equal(popup("https://example.com/docs", "http://127.0.0.1:3773/").action, "deny");
        yield* Effect.promise(() => Promise.resolve());
        assert.deepEqual(
          vi.mocked(fakeWindow.window.webContents.send).mock.calls.map(([, url]) => url),
          ["https://github.com/GoogleChromeLabs/squoosh", "https://github.com/login"],
        );
        assert.deepEqual(openedExternalUrls, ["https://example.com/docs"]);

        // Frame events can arrive after either side of the window has been destroyed.
        const loaded = fakeWindow.webContentsListeners.get("did-frame-finish-load");
        if (!loaded) return yield* Effect.die("did-frame-finish-load was not registered");
        const attach = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!attach) return yield* Effect.die("did-attach-webview was not registered");
        const guest = { isDestroyed: () => false, on: vi.fn() };
        for (const destroyed of [true, false]) {
          fakeWindow.isDestroyed.mockReturnValue(destroyed);
          vi.mocked(fakeWindow.window.webContents.isDestroyed).mockReturnValue(!destroyed);
          loaded({}, false, 1, 2);
          attach({}, guest);
          assert.isEmpty(guest.on.mock.calls);
          assert.equal(navigate("https://example.com/late"), 0);
          assert.equal(popup("https://example.com/late", app).action, "deny");
        }
        assert.lengthOf(vi.mocked(fakeWindow.window.webContents.send).mock.calls, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens only web links from popups and declines external-protocol navigations", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const openHandler = vi.mocked(fakeWindow.window.webContents.setWindowOpenHandler).mock
          .lastCall?.[0];
        if (!openHandler) {
          return yield* Effect.die("window open handler was not registered");
        }
        for (const url of [
          "vscode://file/home/user/project/readme.md",
          "vscode://vscode-remote/ssh-remote+remote.example/home/user/project",
          "zed://ssh/remote.example/home/user/project",
          "jetbrains://gateway/ssh/environment?h=remote.example",
          "grokbot://app/v1/prompt?text=hi",
          "https://example.com/docs",
        ]) {
          assert.deepEqual(
            openHandler({
              url,
              referrer: { url: "http://127.0.0.1:3773/" },
            } as Electron.HandlerDetails),
            { action: "deny" },
            url,
          );
        }
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(openedExternalUrls, ["https://example.com/docs"]);

        // A thread pop-out needs a ticket for its exact name, and a ticket buys one window.
        const popout = {
          url: "about:blank",
          frameName: "t3-thread-popout:1",
        } as Electron.HandlerDetails;
        assert.deepEqual(openHandler(popout), { action: "deny" });
        yield* desktopWindow.allowThreadPopout("t3-thread-popout:1");
        assert.deepEqual(openHandler({ ...popout, frameName: "other" }), { action: "deny" });
        const admitted = openHandler(popout);
        assert.strictEqual(admitted.action, "allow");
        // It has the main window's title bar, and fits a display narrower than its default size.
        const options =
          admitted.action === "allow" ? admitted.overrideBrowserWindowOptions : undefined;
        assert.deepEqual(
          [options?.width, options?.height, options?.titleBarStyle],
          [1024, 800, "hiddenInset"],
        );
        assert.deepEqual(openHandler(popout), { action: "deny" });

        const answerPermission = vi.mocked(
          fakeWindow.window.webContents.session.setPermissionRequestHandler,
        ).mock.lastCall?.[0];
        if (!answerPermission) {
          return yield* Effect.die("permission request handler was not registered");
        }
        const answers = (["openExternal", "media"] as const).map((permission) => {
          const callback = vi.fn();
          answerPermission(fakeWindow.window.webContents, permission, callback, {
            isMainFrame: false,
            requestingUrl: "http://127.0.0.1:3773/api/assets/token/page.html",
          });
          return callback.mock.lastCall?.[0];
        });
        assert.deepEqual(answers, [false, true]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("lets only the focused local FigCraft and Excalidraw frames copy from a click", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const answerPermission = vi.mocked(
          fakeWindow.window.webContents.session.setPermissionRequestHandler,
        ).mock.lastCall?.[0];
        if (!answerPermission) {
          return yield* Effect.die("permission request handler was not registered");
        }
        const scheme = new URL(fakeWindow.window.webContents.getURL()).protocol;
        const figcraft = scheme + "//figcraft.artcraft.invalid/";
        const excalidraw = scheme + "//excalidraw.artcraft.invalid/";
        // The shell answers whether a click is live; nothing here reaches the OS clipboard.
        const ask = (
          url: string,
          {
            permission = "clipboard-sanitized-write",
            clicked = true,
            focused = true,
            focusedUrl = url,
          }: {
            permission?: "clipboard-sanitized-write" | "clipboard-read";
            clicked?: boolean;
            focused?: boolean;
            focusedUrl?: string;
          } = {},
        ) =>
          new Promise<boolean>((resolve) => {
            const mainFrame = { executeJavaScript: vi.fn(async () => clicked) };
            const contents = {
              mainFrame,
              focusedFrame: { url: focusedUrl, parent: mainFrame },
              getURL: fakeWindow.window.webContents.getURL,
              isDestroyed: () => false,
              isFocused: () => focused,
            };
            answerPermission(contents as unknown as Electron.WebContents, permission, resolve, {
              isMainFrame: false,
              requestingUrl: url,
            } as Parameters<typeof answerPermission>[3]);
          });

        assert.isTrue(yield* Effect.promise(() => ask(figcraft)));
        assert.isTrue(yield* Effect.promise(() => ask(figcraft + "?control")));
        assert.isTrue(yield* Effect.promise(() => ask(figcraft + "boards/1?control#layer")));
        assert.isTrue(yield* Effect.promise(() => ask(excalidraw)));
        for (const denied of [
          scheme + "//figcraft.artcraft.invalid:8080/",
          scheme + "//photocraft.artcraft.invalid/",
          "https://figcraft.artcraft.invalid/",
        ]) {
          assert.isFalse(yield* Effect.promise(() => ask(denied)), denied);
        }
        assert.isFalse(
          yield* Effect.promise(() => ask(figcraft, { permission: "clipboard-read" })),
        );
        assert.isFalse(yield* Effect.promise(() => ask(figcraft, { clicked: false })));
        assert.isFalse(yield* Effect.promise(() => ask(figcraft, { focused: false })));
        // A FigCraft frame in a background tab cannot write while another frame has focus.
        assert.isFalse(yield* Effect.promise(() => ask(figcraft, { focusedUrl: excalidraw })));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("delivers capture completion and late errors without taking focus back", () =>
    Effect.gen(function* () {
      const operations: Array<string> = [];
      let foreground = "Discord";
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.send.mockImplementation(() => {
        operations.push("send");
      });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        onReveal: () => {
          foreground = "Agent-Native";
          operations.push("reveal");
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        fakeWindow.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        operations.length = 0;
        foreground = "Discord";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "started", id: captureOne });
        assert.equal(foreground, "Agent-Native");
        foreground = "Explorer";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "ready", id: captureOne });
        yield* desktopWindow.dispatchSnapShotEvent({ type: "failed", id: captureTwo });

        assert.equal(foreground, "Explorer");
        assert.deepEqual(operations, ["send", "reveal", "send", "send"]);
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [SNAP_SHOT_EVENT_CHANNEL, { type: "started", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "ready", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "failed", id: captureTwo }],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("brings the window last worked in forward for a capture", () =>
    Effect.gen(function* () {
      const main = makeFakeBrowserWindow();
      const popout = makeFakeBrowserWindow();
      const revealed: Array<string> = [];
      const layer = layerTest({
        window: main.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        onReveal: (window) => revealed.push(window === popout.window ? "popout" : "main"),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.webContentsListeners.get("did-create-window")?.(popout.window, {
          frameName: "t3-thread-popout:1",
        });
        const capture = Effect.gen(function* () {
          revealed.length = 0;
          yield* desktopWindow.dispatchSnapShotEvent({ type: "started", id: captureOne });
          yield* desktopWindow.activateForCapture;
          return [...revealed];
        });

        popout.windowListeners.get("focus")?.();
        assert.deepEqual(yield* capture, ["popout", "popout"]);
        main.windowListeners.get("focus")?.();
        assert.deepEqual(yield* capture, ["main", "main"]);
        popout.windowListeners.get("focus")?.();
        popout.windowListeners.get("closed")?.();
        assert.deepEqual(yield* capture, ["main", "main"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { platform: "linux" as const, expectedHeight: 52 },
    { platform: "win32" as const, expectedHeight: 40 },
  ])(
    "sets titleBarOverlay height to $expectedHeight on $platform",
    ({ platform, expectedHeight }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createdWindowOptions: Array<Electron.BrowserWindowConstructorOptions> = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          platform,
          createdWindowOptions,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.createMain;
        }).pipe(Effect.provide(layer));

        assert.equal(createdWindowOptions.length, 1);
        const overlay = createdWindowOptions[0]?.titleBarOverlay;
        assert.isObject(overlay);
        if (typeof overlay === "object") {
          assert.equal(overlay.height, expectedHeight);
        }
      }),
  );

  it.effect("conceals pop-out windows with the main window during hold-to-quit", () =>
    Effect.gen(function* () {
      vi.useFakeTimers();
      const fakeWindow = makeFakeBrowserWindow();
      const popout = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window");
        if (!didCreateWindow) {
          return yield* Effect.die("did-create-window listener was not registered");
        }
        didCreateWindow(popout.window, { frameName: "t3-thread-popout:1" });

        const popoutBeforeInput = popout.webContentsListeners.get("before-input-event");
        if (!popoutBeforeInput) {
          return yield* Effect.die("popout before-input-event listener was not registered");
        }

        const keyDown = {
          type: "keyDown",
          key: "q",
          code: "KeyQ",
          meta: true,
          control: false,
          alt: false,
          shift: false,
          isAutoRepeat: false,
        };
        popoutBeforeInput({ preventDefault: vi.fn() }, keyDown);
        yield* Effect.promise(() => Promise.resolve());
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(fakeWindow.send.mock.calls, [
          [QUIT_SHORTCUT_CHANNEL, { state: "down", mode: "hold" }],
        ]);

        vi.advanceTimersByTime(QUIT_HOLD_DURATION_MS);
        popoutBeforeInput({ preventDefault: vi.fn() }, { ...keyDown, isAutoRepeat: true });

        assert.deepEqual(fakeWindow.setOpacity.mock.calls, [[0]]);
        assert.deepEqual(popout.setOpacity.mock.calls, [[0]]);
      }).pipe(Effect.provide(layer), Effect.ensuring(Effect.sync(() => vi.useRealTimers())));
    }),
  );

  it.effect("opens a thread pop-out beside the ones already open, inside the work area", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didCreateWindow = fakeWindow.webContentsListeners.get("did-create-window");
        if (!didCreateWindow) {
          return yield* Effect.die("did-create-window listener was not registered");
        }
        const getDisplayMatching = vi.mocked(Electron.screen.getDisplayMatching);
        const display = getDisplayMatching.getMockImplementation()!;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => getDisplayMatching.mockImplementation(display)),
        );
        getDisplayMatching.mockReturnValue({
          workArea: { x: 0, y: 25, width: 1920, height: 870 },
        } as Electron.Display);

        const open = (index: number) => {
          const popout = makeFakeBrowserWindow();
          let bounds = { x: 420, y: 60, width: 1080, height: 800 };
          popout.getBounds.mockImplementation(() => bounds);
          popout.setBounds.mockImplementation((next: typeof bounds) => {
            bounds = next;
          });
          didCreateWindow(popout.window, { frameName: `t3-thread-popout:${index}` });
          return popout;
        };
        const position = (popout: ReturnType<typeof open>) => {
          const { x, y } = popout.getBounds();
          return { x, y };
        };

        const first = open(1);
        const second = open(2);
        // The third has no room left below, so it starts again from the top.
        assert.deepEqual([first, second, open(3)].map(position), [
          { x: 420, y: 60 },
          { x: 448, y: 88 },
          { x: 476, y: 25 },
        ]);

        // Every step to the right of the first would fully cover the smaller second one.
        first.setBounds({ x: 400, y: 60, width: 1080, height: 800 });
        second.setBounds({ x: 900, y: 150, width: 620, height: 500 });
        assert.deepEqual(position(open(4)), { x: 0, y: 81 });
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect("handles the quit shortcut only from a focused Browser page", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didAttachWebview = fakeWindow.webContentsListeners.get("did-attach-webview");
        if (!didAttachWebview) {
          return yield* Effect.die("did-attach-webview listener was not registered");
        }
        const guestListeners = new Map<string, (...args: readonly unknown[]) => void>();
        let focused = false;
        const guest = {
          isDestroyed: () => false,
          setWindowOpenHandler: vi.fn(),
          focusedFrame: {},
          isFocused: () => focused,
          on: (eventName: string, listener: (...args: readonly unknown[]) => void) => {
            const previous = guestListeners.get(eventName);
            guestListeners.set(eventName, (...args) => {
              previous?.(...args);
              listener(...args);
            });
          },
        };
        didAttachWebview({}, guest);
        const guestBeforeInput = guestListeners.get("before-input-event");
        if (!guestBeforeInput) {
          return yield* Effect.die("guest before-input-event listener was not registered");
        }

        const keyDown = {
          type: "keyDown",
          key: "q",
          code: "KeyQ",
          meta: true,
          control: false,
          alt: false,
          shift: false,
          isAutoRepeat: false,
        };
        const unfocusedEvent = { preventDefault: vi.fn() };
        guestBeforeInput(unfocusedEvent, keyDown);
        assert.equal(unfocusedEvent.preventDefault.mock.calls.length, 0);

        focused = true;
        const focusedEvent = { preventDefault: vi.fn() };
        guestBeforeInput(focusedEvent, keyDown);
        assert.equal(focusedEvent.preventDefault.mock.calls.length, 1);
        yield* Effect.promise(() => Promise.resolve());
        yield* Effect.promise(() => Promise.resolve());
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [QUIT_SHORTCUT_CHANNEL, { state: "down", mode: "hold" }],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "returns restored Windows windows and pop-outs to their previous display only while it is connected",
    () =>
      Effect.gen(function* () {
        const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
        const displayTwo = { x: 1920, y: 0, width: 1920, height: 1080 };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        const mainWindow = makeFakeBrowserWindow();
        const popout = makeFakeBrowserWindow();
        const displayTwoNormalBounds = { x: 2330, y: 126, width: 1100, height: 780 };

        const layer = layerTest({
          window: mainWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          platform: "win32",
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const didCreateWindow = mainWindow.webContentsListeners.get("did-create-window");
          if (!didCreateWindow) {
            return yield* Effect.die("did-create-window listener was not registered");
          }
          didCreateWindow(popout.window, { frameName: "t3-thread-popout:1" });

          const afterRestoreEvent = Effect.callback<void>((resume) => {
            setImmediate(() => resume(Effect.void));
          });

          for (const fakeWindow of [mainWindow, popout]) {
            getAllDisplays.mockReturnValue([
              { bounds: displayOne, workArea: displayOne },
              { bounds: displayTwo, workArea: displayTwo },
            ] as unknown as Electron.Display[]);
            fakeWindow.isMaximized.mockReturnValue(true);
            fakeWindow.getBounds.mockReturnValue(displayTwo);
            fakeWindow.getNormalBounds.mockReturnValue(displayTwoNormalBounds);

            const move = fakeWindow.windowListeners.get("move");
            const minimize = fakeWindow.windowListeners.get("minimize");
            const restore = fakeWindow.windowListeners.get("restore");
            if (!move || !minimize || !restore) {
              return yield* Effect.die("expected move, minimize, and restore listeners");
            }

            move();
            fakeWindow.isMinimized.mockReturnValue(true);
            fakeWindow.getBounds.mockReturnValue({ x: -32000, y: -32000, width: 160, height: 28 });
            minimize();

            // Electron can emit move on the primary display before emitting restore.
            fakeWindow.isMinimized.mockReturnValue(false);
            fakeWindow.getBounds.mockReturnValue(displayOne);
            move();
            restore();
            assert.equal(fakeWindow.setBounds.mock.calls.length, 0);
            yield* afterRestoreEvent;

            assert.equal(fakeWindow.unmaximize.mock.calls.length, 1);
            assert.deepEqual(fakeWindow.setBounds.mock.calls, [[displayTwoNormalBounds]]);
            assert.equal(fakeWindow.maximize.mock.calls.length, 1);
            assert.isBelow(
              fakeWindow.unmaximize.mock.invocationCallOrder[0]!,
              fakeWindow.setBounds.mock.invocationCallOrder[0]!,
            );
            assert.isBelow(
              fakeWindow.setBounds.mock.invocationCallOrder[0]!,
              fakeWindow.maximize.mock.invocationCallOrder[0]!,
            );

            fakeWindow.getBounds.mockReturnValue(displayTwo);
            move();
            fakeWindow.isMinimized.mockReturnValue(true);
            minimize();
            getAllDisplays.mockReturnValue([
              { bounds: displayOne, workArea: displayOne },
            ] as unknown as Electron.Display[]);
            fakeWindow.isMinimized.mockReturnValue(false);
            fakeWindow.getBounds.mockReturnValue(displayOne);
            restore();
            yield* afterRestoreEvent;

            assert.equal(fakeWindow.setBounds.mock.calls.length, 1);
          }
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
        );
      }),
  );
});
