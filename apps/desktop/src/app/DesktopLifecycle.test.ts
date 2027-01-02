import { assert, describe, it } from "@effect/vitest";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import * as NodeEvents from "node:events";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as HostProcess from "@t3tools/shared/HostProcess";

import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { registerWorkspaceGuest } from "../window/WorkspaceAppClose.ts";
import { setQuitConfirmation } from "./QuitConfirmation.ts";
import {
  isConfirmingUnsavedEditors,
  setUnsavedEditorsDeps,
  watchUnsavedEditors,
} from "../window/UnsavedEditors.ts";

const { getAllWindows } = vi.hoisted(() => ({ getAllWindows: vi.fn() }));
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows } }));

function layerElectronApp(
  appListeners: Map<string, (...args: readonly unknown[]) => void>,
  quit: Effect.Effect<void> = Effect.void,
  exit: (code: number) => Effect.Effect<void> = () => Effect.void,
  relaunch: (options: Electron.RelaunchOptions) => Effect.Effect<void> = () => Effect.void,
  onListener?: (eventName: string) => void,
  whenReady: Effect.Effect<void> = Effect.void,
) {
  const registerListener = (eventName: string, listener: (...args: readonly unknown[]) => void) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        appListeners.set(eventName, listener);
        onListener?.(eventName);
      }),
      () =>
        Effect.sync(() => {
          appListeners.delete(eventName);
        }),
    ).pipe(Effect.asVoid);

  return Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady,
    wasOpenedAtLogin: Effect.succeed(false),
    requestSingleInstanceLock: () => Effect.succeed(true),
    quit,
    exit,
    relaunch,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: (listener) => registerListener("before-quit-for-update", listener),
    on: (eventName, listener) =>
      registerListener(eventName, listener as unknown as (...args: readonly unknown[]) => void),
  } satisfies ElectronApp.ElectronApp["Service"]).pipe(
    Layer.provideMerge(
      Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor, {
        onShutdown: (listener) =>
          registerListener("shutdown", (event) => listener(event as Electron.Event)),
      }),
    ),
  );
}

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
});

function layerElectronWindow(destroyAll: Effect.Effect<void> = Effect.void) {
  return Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected window creation"),
    main: Effect.die("unexpected main window read"),
    currentMainOrFirst: Effect.die("unexpected current window read"),
    focusedMainOrFirst: Effect.die("unexpected focused window read"),
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    sendAll: () => Effect.void,
    destroyAllImmediately: Effect.void,
    destroyAll,
    syncAllAppearance: () => Effect.void,
  });
}

function layerDesktopWindow(
  input: {
    readonly activate?: Effect.Effect<void>;
    readonly flushMainWindowBounds?: Effect.Effect<void>;
  } = {},
) {
  return Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected window creation"),
    ensureMain: Effect.die("unexpected window creation"),
    revealOrCreateMain: Effect.die("unexpected window creation"),
    activate: input.activate ?? Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: input.flushMainWindowBounds ?? Effect.void,
    prepareCaptureReveal: Effect.void,
    activateForCapture: Effect.void,
    dispatchMenuAction: () => Effect.void,
    dispatchSnapShotEvent: () => Effect.void,
    zoomMain: () => Effect.void,
    allowThreadPopout: () => Effect.void,
    revealThreadPopout: () => Effect.void,
    threadPopout: () => Effect.succeedNone,
    workingThreadPopout: Effect.succeedNone,
    runMainContentsCommand: () => Effect.void,
    syncAppearance: Effect.void,
  });
}

function layerQuit(
  listeners: Map<string, (...args: readonly unknown[]) => void>,
  input: { readonly destroyAll: Effect.Effect<void>; readonly activate?: Effect.Effect<void> },
) {
  return DesktopLifecycle.layer(() => {}).pipe(
    Layer.provideMerge(layerElectronApp(listeners)),
    Layer.provideMerge(layerElectronTheme),
    Layer.provideMerge(layerElectronWindow(input.destroyAll)),
    Layer.provideMerge(layerDesktopWindow(input.activate ? { activate: input.activate } : {})),
    Layer.provideMerge(
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "darwin",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
    ),
    Layer.provideMerge(DesktopShutdown.layer),
    Layer.provideMerge(DesktopState.layer),
  );
}

const useQuitOwner = (owner: Parameters<typeof setQuitConfirmation>[0]) =>
  Effect.acquireRelease(
    Effect.sync(() => setQuitConfirmation(owner)),
    (release) => Effect.sync(release),
  );

const watchConcealedWindow = Effect.gen(function* () {
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    opacity: 0,
    setOpacity(value: number) {
      this.opacity = value;
    },
    isDestroyed: () => false,
    webContents: { executeJavaScript: async () => ({ synced: true, frames: [] }) },
  });
  yield* Effect.acquireRelease(
    Effect.sync(() => watchUnsavedEditors(window as unknown as Electron.BrowserWindow)),
    (release) => Effect.sync(release),
  );
  return window;
});

// Registering takes SIGINT and SIGTERM over for the lifecycle; give the test runner's own back.
const signalListeners = new Map<NodeJS.Signals, Array<(...args: Array<unknown>) => void>>();
beforeEach(() => {
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    signalListeners.set(signal, process.rawListeners(signal) as Array<() => void>);
});
afterEach(() => {
  for (const [signal, listeners] of signalListeners) {
    process.removeAllListeners(signal);
    for (const listener of listeners) process.on(signal, listener);
  }
});

function sendSignal(signal: "SIGINT" | "SIGTERM") {
  const listener = process.listeners(signal).at(-1);
  assert.isDefined(listener);
  listener(signal);
}

/** Runs a main program shaped like DesktopApp's, whose backend stop blocks until `finish`. */
const runDesktopMain = Effect.fn("runDesktopMain")(function* (
  input: { readonly startup?: Effect.Effect<void> } = {},
) {
  const events: string[] = [];
  const testClock = yield* Clock.Clock;
  const started = yield* Deferred.make<void>();
  const backendStopStarted = yield* Deferred.make<void>();
  const releaseBackendStop = yield* Deferred.make<void>();
  const quit = yield* Deferred.make<void>();
  const processExit = yield* Deferred.make<number>();
  const stopped = yield* Deferred.make<void>();
  const testEnded = yield* Deferred.make<void>();
  const main = DesktopLifecycle.makeRunMain({
    exit: (code) => {
      Deferred.doneUnsafe(processExit, Exit.succeed(code));
    },
  });
  const record = (event: string) => Effect.sync(() => void events.push(event));
  const layer = DesktopLifecycle.layer(main.takeOverSignals).pipe(
    Layer.provideMerge(
      layerElectronApp(
        new Map(),
        record("quit").pipe(Effect.andThen(Deferred.succeed(quit, undefined)), Effect.asVoid),
        (code) => record(`exit ${code}`),
      ),
    ),
    Layer.provideMerge(layerElectronTheme),
    Layer.provideMerge(layerElectronWindow(record("destroy"))),
    Layer.provideMerge(layerDesktopWindow()),
    Layer.provideMerge(
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "linux",
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
    ),
    Layer.provideMerge(DesktopShutdown.layer),
    Layer.provideMerge(DesktopState.layer),
  );

  const finish = Deferred.succeed(releaseBackendStop, undefined).pipe(
    Effect.andThen(Deferred.await(stopped)),
  );
  // Ends the runner after a failed assertion too, so its process listeners never leak.
  yield* Effect.addFinalizer(() =>
    Deferred.succeed(testEnded, undefined).pipe(Effect.andThen(finish)),
  );

  main.runMain(
    Effect.scoped(
      Effect.gen(function* () {
        const shutdown = yield* DesktopShutdown.DesktopShutdown;
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(backendStopStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseBackendStop)),
            Effect.andThen(shutdown.markComplete),
          ),
        );
        yield* lifecycle.register(Effect.succeed(false));
        if (input.startup) {
          yield* Deferred.succeed(started, undefined);
          yield* Effect.raceFirst(input.startup, Deferred.await(testEnded));
        }
        yield* lifecycle.takeOverSignals;
        yield* Deferred.succeed(started, undefined);
        yield* Effect.raceFirst(shutdown.awaitRequest, Deferred.await(testEnded));
      }),
    ).pipe(
      Effect.provide(layer),
      Effect.provideService(Clock.Clock, testClock),
      Effect.ensuring(Deferred.succeed(stopped, undefined)),
    ),
  );
  yield* Deferred.await(started);
  return { events, backendStopStarted, quit, processExit, finish };
});

describe("DesktopLifecycle", () => {
  it.effect("keeps the backend alive and asks again after a guest vetoes confirmed quit", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      let notifyBlocked!: () => void;
      const blocked = new Promise<void>((resolve) => {
        notifyBlocked = resolve;
      });
      const state = {
        quit: DesktopState.makeQuitState(),
        quitting: yield* Ref.make(false),
        quitClosedWindows: yield* Ref.make(false),
        closeToTray: yield* Ref.make(false),
        restoreAfterUpdateQuit: yield* Ref.make(Effect.void),
        restoreTrayIcon: yield* Ref.make(Effect.void),
        backendReady: yield* Ref.make(false),
        canInstallUpdates: yield* Ref.make(false),
        primaryBackendStartup: yield* SubscriptionRef.make<DesktopState.PrimaryBackendStartup>({
          _tag: "Starting",
        }),
        databaseMigrationProgress: yield* Ref.make<DatabaseMigrationProgress | null>(null),
      };
      const events: string[] = [];
      const owner = {
        isDestroyed: () => false,
        webContents: {
          executeJavaScript: async () => notifyBlocked(),
        },
      };
      const guest = Object.assign(new NodeEvents.EventEmitter(), {
        id: 72,
        hostWebContents: owner.webContents,
        isDestroyed: () => false,
        close: () =>
          guest.emit("will-prevent-unload", { preventDefault: () => events.push("bypass") }),
      });
      registerWorkspaceGuest(
        guest as unknown as Electron.WebContents,
        owner as unknown as Electron.BrowserWindow,
      );
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(
          layerElectronApp(
            listeners,
            Effect.sync(() => events.push("quit")),
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(Effect.sync(() => events.push("destroy")))),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(Layer.succeed(DesktopState.DesktopState, state)),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              guest.emit("destroyed");
            }),
          );
          const window = yield* watchConcealedWindow;
          let confirmations = 0;
          yield* useQuitOwner({
            confirm: () => Promise.resolve(++confirmations === 1),
            hold: () => Promise.resolve(),
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const quit = () =>
            listeners.get("before-quit")?.({ preventDefault: () => events.push("prevent") });
          quit();
          yield* Effect.promise(() => blocked);
          yield* Effect.yieldNow;
          assert.equal(window.opacity, 1);
          assert.deepEqual(events, ["prevent", "prevent", "prevent"]);
          assert.isFalse(yield* Ref.get(state.quitting));
          quit();
          assert.equal(confirmations, 2);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );
  it.effect("reveals a window hidden by held quit when the recorder cancels", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const window = yield* watchConcealedWindow;
          yield* useQuitOwner({ confirm: async () => false, hold: () => null });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          listeners.get("before-quit")?.({ preventDefault: () => {} });
          yield* Effect.yieldNow;
          assert.equal(window.opacity, 1);
          assert.isFalse(yield* Ref.get((yield* DesktopState.DesktopState).quitting));
        }),
      ).pipe(Effect.provide(layerQuit(listeners, { destroyAll: Effect.die("unexpected quit") })));
    }),
  );
  it.effect("asks before quitting and keeps running when the person cancels", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const events: string[] = [];
      const answers: boolean[] = [false, true];
      let asked = 0;
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(listeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(Effect.sync(() => events.push("destroy")))),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              setQuitConfirmation({
                confirm: () => {
                  asked++;
                  return Promise.resolve(answers.shift()!);
                },
                hold: () => null,
              }),
            ),
            (release) => Effect.sync(release),
          );
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const state = yield* DesktopState.DesktopState;
          const quit = () =>
            listeners.get("before-quit")?.({ preventDefault: () => events.push("prevent") });

          quit();
          yield* Effect.promise(() => Promise.resolve());
          assert.deepEqual(events, ["prevent"]);
          assert.isFalse(yield* Ref.get(state.quitting));

          quit();
          yield* Effect.promise(() => Promise.resolve());
          yield* Effect.yieldNow;
          assert.equal(asked, 2);
          assert.isTrue(yield* Ref.get(state.quitting));
          assert.include(events, "destroy");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );
  it.effect("asks before quitting with unsaved editor changes and keeps the window on Cancel", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const events: string[] = [];
      const answers: boolean[] = [false, true];
      let asked = 0;
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(listeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(Effect.sync(() => events.push("destroy")))),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const dirtyWindow = Object.assign(new NodeEvents.EventEmitter(), {
            isDestroyed: () => false,
            webContents: {
              executeJavaScript: () =>
                Promise.resolve([{ id: "photo-copy-1", title: "Selection.png", unsaved: null }]),
            },
          });
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              setUnsavedEditorsDeps({
                showMessageBox: () => {
                  asked++;
                  return Promise.resolve({
                    response: answers.shift()! ? 1 : 0,
                    checkboxChecked: false,
                  });
                },
              });
              return watchUnsavedEditors(dirtyWindow as unknown as Electron.BrowserWindow);
            }),
            (release) =>
              Effect.sync(() => {
                release();
                setUnsavedEditorsDeps(undefined);
              }),
          );
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const state = yield* DesktopState.DesktopState;
          const quit = () =>
            listeners.get("before-quit")?.({ preventDefault: () => events.push("prevent") });

          quit();
          yield* Effect.promise(() =>
            vi.waitFor(() => {
              assert.equal(asked, 1);
              assert.isFalse(isConfirmingUnsavedEditors());
            }),
          );
          assert.deepEqual(events, ["prevent"]);
          assert.isFalse(yield* Ref.get(state.quitting));

          quit();
          yield* Effect.promise(() => vi.waitFor(() => assert.include(events, "destroy")));
          assert.equal(asked, 2);
          assert.isTrue(yield* Ref.get(state.quitting));
          assert.include(events, "destroy");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );
  it.effect.each(["darwin", "linux"] satisfies ReadonlyArray<NodeJS.Platform>)(
    "lets the updater's quit event proceed on %s",
    (platform) => {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      let windowsDestroyed = false;
      const main = {
        isDestroyed: () => windowsDestroyed,
        // A live renderer need not deliver "closed" before close() returns.
        once: () => undefined,
        close: () => undefined,
        destroy: () => {
          windowsDestroyed = true;
        },
      } as unknown as Electron.BrowserWindow;
      getAllWindows.mockReturnValue([main]);
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform,
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]);

      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(appListeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(
          ElectronWindow.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform))),
        ),
        Layer.provideMerge(
          layerDesktopWindow({
            activate: Effect.sync(() => {
              windowsDestroyed = false;
            }),
          }),
        ),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register(Effect.succeed(true));

          const windows = yield* ElectronWindow.ElectronWindow;
          yield* windows.setMain(main);
          appListeners.get("before-quit-for-update")?.();
          assert.isTrue(windowsDestroyed, "windows must be gone when the updater resumes");

          let prevented = false;
          const event = {
            preventDefault: () => {
              prevented = true;
            },
          } as Electron.Event;
          appListeners.get("before-quit")?.(event);

          assert.isFalse(
            prevented,
            "cancelling this event prevents the updater from completing its relaunch",
          );

          const state = yield* DesktopState.DesktopState;
          assert.isTrue(yield* Ref.get(state.quitting));
          assert.isFalse(yield* Ref.get(state.quitClosedWindows));

          yield* Ref.set(state.quitting, false);
          yield* yield* Ref.get(state.restoreAfterUpdateQuit);
          assert.isFalse(windowsDestroyed);
          appListeners.get("before-quit")?.(event);
          assert.isTrue(prevented, "an ordinary quit must ask again after recovery");
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("destroys windows before waiting for backend shutdown", () =>
    Effect.gen(function* () {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const shutdownRequested = yield* Deferred.make<void>();
      const allowShutdown = yield* Deferred.make<void>();
      const quitRequested = yield* Deferred.make<void>();
      const events: string[] = [];

      const quit = Effect.sync(() => {
        events.push("quit");
      }).pipe(Effect.andThen(Deferred.succeed(quitRequested, undefined)), Effect.asVoid);
      const destroyAll = Effect.sync(() => {
        events.push("destroy");
      });
      const flushMainWindowBounds = Effect.sync(() => {
        events.push("flush");
      });

      const layerDesktopShutdown = Layer.succeed(DesktopShutdown.DesktopShutdown, {
        request: Effect.sync(() => {
          events.push("request");
        }).pipe(Effect.andThen(Deferred.succeed(shutdownRequested, undefined)), Effect.asVoid),
        awaitRequest: Deferred.await(shutdownRequested),
        markComplete: Deferred.succeed(allowShutdown, undefined).pipe(Effect.asVoid),
        awaitComplete: Deferred.await(allowShutdown),
        isComplete: Deferred.isDone(allowShutdown),
      });

      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "linux",
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]);

      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(appListeners, quit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(destroyAll)),
        Layer.provideMerge(layerDesktopWindow({ flushMainWindowBounds })),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(layerDesktopShutdown),
        Layer.provideMerge(DesktopState.layer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          const installing = yield* Ref.make(true);
          yield* lifecycle.register(Ref.get(installing));

          const event = { preventDefault: () => events.push("prevent") };
          appListeners.get("before-quit")?.(event);
          assert.deepEqual(events, ["prevent"]);

          yield* Ref.set(installing, false);
          appListeners.get("before-quit")?.(event);

          yield* Deferred.await(shutdownRequested);
          const beforeCleanup = [...events];
          yield* Deferred.succeed(allowShutdown, undefined);
          yield* Deferred.await(quitRequested);

          assert.deepEqual(beforeCleanup, ["prevent", "prevent", "flush", "destroy", "request"]);
          assert.isTrue(yield* Ref.get((yield* DesktopState.DesktopState).quitClosedWindows));
          assert.deepEqual(events, [...beforeCleanup, "quit"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("destroys windows before a SIGTERM quit so no window close can veto it", () =>
    Effect.gen(function* () {
      const shutdownRequested = yield* Deferred.make<void>();
      const allowShutdown = yield* Deferred.make<void>();
      const quitRequested = yield* Deferred.make<void>();
      const events: string[] = [];
      const signal = Promise.withResolvers<(signal: "SIGINT" | "SIGTERM") => void>();
      const layer = DesktopLifecycle.layer(signal.resolve).pipe(
        Layer.provideMerge(
          layerElectronApp(
            new Map(),
            Effect.sync(() => {
              events.push("quit");
            }).pipe(Effect.andThen(Deferred.succeed(quitRequested, undefined)), Effect.asVoid),
            (code) =>
              Effect.sync(() => {
                events.push(`exit ${code}`);
              }),
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(
          layerElectronWindow(
            Effect.sync(() => {
              events.push("destroy");
            }),
          ),
        ),
        Layer.provideMerge(
          layerDesktopWindow({
            flushMainWindowBounds: Effect.sync(() => {
              events.push("flush");
            }),
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(
          Layer.succeed(DesktopShutdown.DesktopShutdown, {
            request: Effect.sync(() => {
              events.push("request");
            }).pipe(Effect.andThen(Deferred.succeed(shutdownRequested, undefined)), Effect.asVoid),
            awaitRequest: Deferred.await(shutdownRequested),
            markComplete: Deferred.succeed(allowShutdown, undefined).pipe(Effect.asVoid),
            awaitComplete: Deferred.await(allowShutdown),
            isComplete: Deferred.isDone(allowShutdown),
          }),
        ),
        Layer.provideMerge(DesktopState.layer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register(Effect.succeed(false));
          yield* lifecycle.takeOverSignals;
          const sigterm = yield* Effect.promise(() => signal.promise);
          sigterm("SIGTERM");
          yield* Deferred.await(shutdownRequested);
          yield* Deferred.succeed(allowShutdown, undefined);
          yield* Deferred.await(quitRequested);

          assert.deepEqual(events, ["flush", "destroy", "request", "quit"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "takes SIGTERM and SIGINT back from Electron once it is ready, without losing existing listeners",
    () =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const layer = DesktopLifecycle.layer(() => {}).pipe(
          Layer.provideMerge(
            layerElectronApp(
              new Map(),
              Effect.void,
              () => Effect.void,
              undefined,
              undefined,
              Deferred.await(ready),
            ),
          ),
          Layer.provideMerge(layerElectronTheme),
          Layer.provideMerge(layerElectronWindow()),
          Layer.provideMerge(layerDesktopWindow()),
          Layer.provideMerge(
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              platform: "darwin",
              isDevelopment: false,
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
          ),
          Layer.provideMerge(DesktopShutdown.layer),
          Layer.provideMerge(DesktopState.layer),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            // Stands in for the main runner's listener, which is added before the app starts.
            const earlier = () => undefined;
            process.on("SIGTERM", earlier);
            process.on("SIGINT", earlier);
            yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
            // Electron installs its handler while starting, so taking the signals back must wait.
            yield* Effect.yieldNow;
            assert.include(process.listeners("SIGTERM"), earlier);

            // SIGTERM is the last signal it adds back.
            const retaken = Promise.withResolvers<void>();
            const watch = (eventName: string | symbol) => {
              if (eventName === "SIGTERM") retaken.resolve();
            };
            process.on("newListener", watch);
            yield* Deferred.succeed(ready, undefined);
            yield* Effect.promise(() => retaken.promise);
            process.off("newListener", watch);

            for (const signal of ["SIGTERM", "SIGINT"] as const) {
              assert.deepEqual(process.rawListeners(signal), [
                ...(signalListeners.get(signal) ?? []),
                earlier,
              ]);
            }
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect("asks before discarding unsaved edits on restart and omits the startup link", () =>
    Effect.gen(function* () {
      const relaunched = yield* Deferred.make<Electron.RelaunchOptions>();
      const first = Promise.withResolvers<string>();
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "linux",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(
          layerElectronApp(
            new Map(),
            Effect.void,
            () => Effect.void,
            (options) => {
              first.resolve("restarted");
              return Deferred.succeed(relaunched, options).pipe(Effect.asVoid);
            },
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );

      const options = yield* Effect.gen(function* () {
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        yield* (yield* DesktopShutdown.DesktopShutdown).markComplete;
        const host = Object.assign(new NodeEvents.EventEmitter(), {
          isDestroyed: () => false,
          webContents: {
            executeJavaScript: async () => ({
              synced: true,
              frames: [{ id: "wordcraft", title: "WordCraft", unsaved: "true" }],
            }),
          },
        });
        const stop = watchUnsavedEditors(host as unknown as Electron.BrowserWindow);
        let prompts = 0;
        setUnsavedEditorsDeps({
          showMessageBox: async () => {
            first.resolve("asked");
            return { response: prompts++, checkboxChecked: false };
          },
        });
        try {
          yield* lifecycle.relaunch("network access changed");
          assert.equal(yield* Effect.promise(() => first.promise), "asked");
          yield* Effect.yieldNow;
          assert.isFalse(yield* Ref.get((yield* DesktopState.DesktopState).quitting));
          assert.isFalse(yield* Deferred.isDone(relaunched));
          yield* lifecycle.relaunch("network access changed");
          const result = yield* Deferred.await(relaunched);
          assert.equal(prompts, 2);
          return result;
        } finally {
          stop();
          setUnsavedEditorsDeps(undefined);
        }
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(HostProcess.ExecutablePath, "/opt/T3 Code/t3code"),
        Effect.provideService(HostProcess.Arguments, [
          "/opt/T3 Code/t3code",
          "--no-sandbox",
          "T3CODE://pair?token=spent",
          "t3code://new?prompt=hello",
        ]),
      );

      assert.deepEqual(options, { execPath: "/opt/T3 Code/t3code", args: ["--no-sandbox"] });
    }),
  );

  it.effect("exits without a second request when normal shutdown stalls", () =>
    Effect.gen(function* () {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const exitCodes: number[] = [];
      const exit = (code: number) =>
        Effect.sync(() => {
          exitCodes.push(code);
        });
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "darwin",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(appListeners, Effect.void, exit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        // Nothing marks this shutdown complete, so it stays pending.
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register(Effect.succeed(true));

          let prevented = 0;
          const event = {
            preventDefault: () => {
              prevented += 1;
            },
          } as Electron.Event;
          appListeners.get("before-quit")?.(event);
          appListeners.get("before-quit")?.(event);
          yield* TestClock.adjust("9999 millis");
          appListeners.get("before-quit")?.(event);
          assert.deepEqual(
            exitCodes,
            [],
            "a repeat before the threshold must not cut shutdown short",
          );

          yield* TestClock.adjust("1 millis");

          assert.deepEqual(exitCodes, [0]);
          assert.equal(prevented, 3);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("holds a confirmed quit until the owner's work settles, then quits", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      let markHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const destroyed = yield* Deferred.make<void>();
      let settle!: () => void;
      let activations = 0;
      const layer = layerQuit(listeners, {
        destroyAll: Deferred.succeed(destroyed, undefined).pipe(Effect.asVoid),
        activate: Effect.sync(() => {
          activations += 1;
        }),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* useQuitOwner({
            confirm: () => Promise.resolve(true),
            hold: () => {
              markHeld();
              return new Promise<void>((resolve) => {
                settle = resolve;
              });
            },
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const state = yield* DesktopState.DesktopState;

          listeners.get("before-quit")?.({ preventDefault: () => undefined });
          yield* Effect.promise(() => held);
          listeners.get("activate")?.();
          assert.isFalse(yield* Deferred.isDone(destroyed));
          assert.isFalse(yield* Ref.get(state.quitting));
          assert.equal(activations, 0);

          settle();
          yield* Deferred.await(destroyed);
          assert.isTrue(yield* Ref.get(state.quitting));
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("prepares active meeting capture once before a deferrable system shutdown", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const registered = Promise.withResolvers<void>();
      const prepare = Promise.withResolvers<void>();
      const prepared = Promise.withResolvers<void>();
      const shutdownRequested = Promise.withResolvers<void>();
      const exited = Promise.withResolvers<number>();
      let requested = false;
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(
          layerElectronApp(
            listeners,
            Effect.die("system shutdown must exit directly"),
            (code) => Effect.sync(() => exited.resolve(code)),
            undefined,
            (event) => {
              if (event === "shutdown") registered.resolve();
            },
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(
          Layer.succeed(DesktopShutdown.DesktopShutdown, {
            request: Effect.sync(() => {
              requested = true;
              shutdownRequested.resolve();
            }),
            awaitComplete: Effect.void,
            isComplete: Effect.succeed(false),
            awaitRequest: Effect.void,
            markComplete: Effect.void,
          }),
        ),
        Layer.provideMerge(DesktopState.layer),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const sources: string[] = [];
          let prevented = 0;
          yield* useQuitOwner({
            confirm: () => {
              assert.fail("system shutdown must skip confirmation");
            },
            hold: () => null,
            prepareForcedQuit: (source) => {
              sources.push(source);
              prepare.resolve();
              return prepared.promise;
            },
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          yield* Effect.promise(() => registered.promise);
          const event = { preventDefault: () => prevented++ };
          const shutdown = listeners.get("shutdown");
          assert.isDefined(shutdown);
          const state = yield* DesktopState.DesktopState;
          yield* Ref.set(state.quitting, true);
          shutdown?.(event);
          shutdown?.(event);
          let preparationStarted = false;
          void prepare.promise.then(() => {
            preparationStarted = true;
          });
          yield* Effect.promise(() => Promise.resolve());
          assert.isTrue(preparationStarted);
          assert.deepEqual(sources, ["system"]);
          assert.equal(prevented, 2);
          assert.isFalse(requested);
          prepared.resolve();
          yield* Effect.promise(() => shutdownRequested.promise);
          assert.equal(yield* Effect.promise(() => exited.promise), 0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("quits at once on a second quit request during the hold", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      let markHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const destroyed = yield* Deferred.make<void>();
      let holds = 0;
      const layer = layerQuit(listeners, {
        destroyAll: Deferred.succeed(destroyed, undefined).pipe(Effect.asVoid),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* useQuitOwner({
            confirm: () => Promise.resolve(true),
            hold: () => {
              holds += 1;
              markHeld();
              return new Promise<void>(() => undefined);
            },
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const quit = () => listeners.get("before-quit")?.({ preventDefault: () => undefined });

          quit();
          yield* Effect.promise(() => held);
          quit();
          yield* Deferred.await(destroyed);
          assert.equal(holds, 1);
          assert.isTrue(yield* Ref.get((yield* DesktopState.DesktopState).quitting));
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("quits without holding when nothing was recording", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const destroyed = yield* Deferred.make<void>();
      let holds = 0;
      const layer = layerQuit(listeners, {
        destroyAll: Deferred.succeed(destroyed, undefined).pipe(Effect.asVoid),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* useQuitOwner({
            confirm: () => null,
            hold: () => {
              holds += 1;
              return null;
            },
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));

          listeners.get("before-quit")?.({ preventDefault: () => undefined });
          yield* Deferred.await(destroyed);
          assert.equal(holds, 1);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("shows the window again when an app vetoes a quit after the hold", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const revealed = yield* Deferred.make<void>();
      const owner = {
        isDestroyed: () => false,
        webContents: { executeJavaScript: async () => undefined },
      };
      const guest = Object.assign(new NodeEvents.EventEmitter(), {
        id: 73,
        hostWebContents: owner.webContents,
        isDestroyed: () => false,
        close: () => guest.emit("will-prevent-unload", { preventDefault: () => undefined }),
      });
      registerWorkspaceGuest(
        guest as unknown as Electron.WebContents,
        owner as unknown as Electron.BrowserWindow,
      );
      const layer = layerQuit(listeners, {
        destroyAll: Effect.void,
        activate: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => guest.emit("destroyed")));
          yield* useQuitOwner({
            confirm: () => Promise.resolve(true),
            hold: () => Promise.resolve(),
          });
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));

          listeners.get("before-quit")?.({ preventDefault: () => undefined });
          yield* Deferred.await(revealed);
          assert.isFalse(yield* Ref.get((yield* DesktopState.DesktopState).quitting));
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("a signal during startup interrupts it", () =>
    Effect.gen(function* () {
      const main = yield* runDesktopMain({ startup: Effect.never });
      sendSignal("SIGTERM");
      yield* Deferred.await(main.backendStopStarted);
      yield* main.finish;
      assert.equal(yield* Deferred.await(main.processExit), 130);
    }),
  );

  it.effect("keeps repeated signals from interrupting a normal backend stop", () =>
    Effect.gen(function* () {
      const main = yield* runDesktopMain();
      sendSignal("SIGINT");
      yield* Deferred.await(main.backendStopStarted);
      sendSignal("SIGTERM");
      yield* main.finish;
      yield* Deferred.await(main.quit);
      assert.deepEqual(main.events, ["destroy", "quit"]);
    }),
  );

  it.effect("exits once if the backend stalls during signal shutdown", () =>
    Effect.gen(function* () {
      const main = yield* runDesktopMain();
      sendSignal("SIGTERM");
      yield* Deferred.await(main.backendStopStarted);

      yield* TestClock.adjust("9999 millis");
      sendSignal("SIGTERM");
      assert.deepEqual(main.events, ["destroy"]);

      yield* TestClock.adjust("1 millis");
      sendSignal("SIGINT");
      assert.deepEqual(main.events, ["destroy", "exit 0"]);

      yield* main.finish;
      assert.deepEqual(main.events, ["destroy", "exit 0"]);
    }),
  );
});
