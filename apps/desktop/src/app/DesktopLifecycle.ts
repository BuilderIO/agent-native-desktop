import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { stopChildProcessesBeforeExit, stopZygotesBeforeExit } from "./DesktopExitChildren.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import {
  confirmUnsavedEditorsQuit,
  revealWatchedWindows,
  withdrawQuit,
} from "../window/UnsavedEditors.ts";
import { closeWorkspaceGuests, hasWorkspaceGuests } from "../window/WorkspaceAppClose.ts";
import { confirmQuit, holdQuit, prepareForcedQuit } from "./QuitConfirmation.ts";

export class DesktopLifecycleRelaunchError extends Schema.TaggedError<DesktopLifecycleRelaunchError>()(
  "DesktopLifecycleRelaunchError",
  {
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop relaunch failed for reason "${this.reason}".`;
  }
}

export type DesktopLifecycleRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | DesktopWindow.DesktopWindow
  | ElectronApp.ElectronApp
  | ElectronTheme.ElectronTheme;

type DesktopLifecycleRegistrationServices =
  | DesktopLifecycleRuntimeServices
  | ElectronPowerMonitor.ElectronPowerMonitor
  | ElectronWindow.ElectronWindow;

/**
 * @effect-expect-leaking DesktopEnvironment | DesktopShutdown | DesktopState | DesktopWindow | ElectronApp | ElectronPowerMonitor | ElectronTheme | ElectronWindow
 */
export class DesktopLifecycle extends Context.Service<
  DesktopLifecycle,
  {
    readonly relaunch: (
      reason: string,
      channelSwitch?: {
        readonly execPath: string;
        /** Shown before exiting when the switch cannot finish; the user reopens the target. */
        readonly reportFailure: Effect.Effect<void>;
      },
    ) => Effect.Effect<void, never, DesktopLifecycleRuntimeServices>;
    readonly register: (
      isInstallActive: Effect.Effect<boolean>,
    ) => Effect.Effect<void, never, Scope.Scope | DesktopLifecycleRegistrationServices>;
  }
>()("@t3tools/desktop/app/DesktopLifecycle") {}

const { logInfo: logLifecycleInfo, logError: logLifecycleError } =
  makeComponentLogger("desktop-lifecycle");

function addScopedListener<Args extends ReadonlyArray<unknown>>(
  target: unknown,
  eventName: string,
  listener: (...args: Args) => void,
  options: { readonly prepend?: boolean } = {},
): Effect.Effect<void, never, Scope.Scope> {
  const eventTarget = target as {
    on: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    prependListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
    removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => unknown;
  };
  const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
  return Effect.acquireRelease(
    Effect.sync(() => {
      if (options.prepend) eventTarget.prependListener(eventName, untypedListener);
      else eventTarget.on(eventName, untypedListener);
    }),
    () =>
      Effect.sync(() => {
        eventTarget.removeListener(eventName, untypedListener);
      }),
  ).pipe(Effect.asVoid);
}

const requestDesktopShutdownAndWait = Effect.fn("desktop.lifecycle.requestShutdownAndWait")(
  function* (
    afterBoundsFlush: Effect.Effect<void> = Effect.void,
  ): Effect.fn.Return<
    boolean,
    never,
    DesktopShutdown.DesktopShutdown | DesktopWindow.DesktopWindow
  > {
    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const completed = yield* Effect.gen(function* () {
      yield* desktopWindow.flushMainWindowBounds;
      yield* afterBoundsFlush;
      yield* shutdown.request;
      yield* shutdown.awaitComplete;
    }).pipe(Effect.interruptible, Effect.timeoutOption(SHUTDOWN_STALL_THRESHOLD));
    if (Option.isNone(completed)) yield* logLifecycleError("desktop shutdown stalled; exiting");
    return Option.isSome(completed);
  },
);

type QuitState = DesktopState.QuitState;

// The backend gets 5 seconds for SIGTERM and 1 second for SIGKILL.
const SHUTDOWN_STALL_THRESHOLD = Duration.seconds(10);

// The hold hid every window, so the page that vetoed the quit is shown to explain why.
const revealAfterVetoedQuit = Effect.gen(function* () {
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* desktopWindow.activate;
}).pipe(Effect.withSpan("desktop.lifecycle.revealAfterVetoedQuit"));

function handleBeforeQuit(
  event: Electron.Event,
  runEffect: <A, E>(
    effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  ) => Promise<A>,
  quit: QuitState,
  isInstallActive: () => boolean,
): void {
  if (quit.phase === "allowed") {
    void runEffect(
      Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.quitting, true);
        yield* logLifecycleInfo("before-quit received");
      }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),
    );
    return;
  }

  event.preventDefault();
  if (quit.phase === "checking" || quit.phase === "waiting") return;
  if (quit.phase === "holding") quit.phase = "running";
  const cancelQuit = () => {
    if (quit.phase !== "checking") return;
    quit.phase = "running";
    revealWatchedWindows();
    if (quit.confirmed) withdrawQuit();
    if (quit.held) void runEffect(revealAfterVetoedQuit);
    quit.held = false;
    quit.confirmed = false;
  };
  const asking = quit.confirmed ? null : confirmQuit();
  if (asking) {
    quit.phase = "checking";
    void asking
      .then((confirmed) => {
        if (quit.phase !== "checking") return;
        if (!confirmed) return cancelQuit();
        quit.phase = "running";
        quit.confirmed = true;
        handleBeforeQuit(event, runEffect, quit, isInstallActive);
      })
      .catch(cancelQuit);
    return;
  }
  if (isInstallActive()) {
    void runEffect(
      logLifecycleInfo("ignoring before-quit while update install is active").pipe(
        Effect.withSpan("desktop.lifecycle.beforeQuit"),
      ),
    );
    return;
  }
  // Before closing guests: a held note page may be one of them.
  const holding = quit.held ? null : holdQuit();
  if (holding) {
    quit.phase = "holding";
    quit.held = true;
    void holding
      .catch(() => undefined)
      .then(() => {
        if (quit.phase !== "holding") return;
        quit.phase = "running";
        handleBeforeQuit(event, runEffect, quit, isInstallActive);
      });
    return;
  }
  if (hasWorkspaceGuests()) {
    quit.phase = "checking";
    void closeWorkspaceGuests()
      .then((closed) => {
        if (quit.phase !== "checking") return;
        if (!closed) return cancelQuit();
        quit.phase = "running";
        handleBeforeQuit(event, runEffect, quit, isInstallActive);
      })
      .catch(cancelQuit);
    return;
  }
  quit.phase = "waiting";
  void runEffect(
    Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const electronApp = yield* ElectronApp.ElectronApp;

      const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
      if (!wasQuitting) yield* Ref.set(state.quitClosedWindows, true);
      yield* logLifecycleInfo("before-quit received");
      const completed = yield* requestDesktopShutdownAndWait(
        electronWindow.destroyAll.pipe(
          Effect.catchCause((cause) =>
            logLifecycleError("failed to destroy windows before shutdown", { cause }),
          ),
        ),
      );
      if (quit.phase === "allowed") return;
      quit.phase = "allowed";
      if (completed) yield* electronApp.quit;
      else yield* electronApp.exit(0);
    }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),
  );
}

function quitFromSystem(
  source: "shutdown" | "SIGINT" | "SIGTERM",
  runEffect: <A, E>(
    effect: Effect.Effect<A, E, DesktopLifecycleRegistrationServices>,
  ) => Promise<A>,
  quit: QuitState,
): void {
  if (quit.phase === "waiting" || quit.phase === "allowed") return;
  quit.phase = "waiting";
  void runEffect(
    Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({ source });
      const electronApp = yield* ElectronApp.ElectronApp;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const state = yield* DesktopState.DesktopState;
      yield* Ref.set(state.quitting, true);
      yield* logLifecycleInfo("system quit requested", { source });
      yield* prepareForcedQuit("system").pipe(
        Effect.flatMap((result) =>
          Option.isSome(result)
            ? Effect.void
            : logLifecycleError("system quit preparation stalled"),
        ),
        Effect.catchCause((cause) =>
          logLifecycleError("failed to prepare for system quit", { cause }),
        ),
      );
      const allowed = () => quit.phase === "allowed";
      if (allowed()) return;
      // A window close here would ask about unsaved work on a window nobody may see and cancel
      // the quit; nobody can answer a signal, so destroy windows as a confirmed quit does.
      const completed = yield* requestDesktopShutdownAndWait(
        electronWindow.destroyAll.pipe(
          Effect.catchCause((cause) =>
            logLifecycleError("failed to destroy windows before system quit", { cause }),
          ),
        ),
      );
      if (allowed()) return;
      quit.phase = "allowed";
      if (source === "shutdown" || !completed) yield* electronApp.exit(0);
      else yield* electronApp.quit;
    }).pipe(Effect.withSpan("desktop.lifecycle.processSignal")),
  );
}

const make = DesktopLifecycle.of({
  relaunch: Effect.fn("desktop.lifecycle.relaunch")(function* (reason, channelSwitch) {
    const electronApp = yield* ElectronApp.ElectronApp;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const state = yield* DesktopState.DesktopState;
    yield* logLifecycleInfo("desktop relaunch requested", { reason });
    yield* Effect.gen(function* () {
      yield* Effect.yieldNow;
      const confirmation = confirmUnsavedEditorsQuit("restart");
      if (confirmation && !(yield* Effect.promise(() => confirmation))) return;
      if (!(yield* Effect.promise(() => closeWorkspaceGuests()))) {
        withdrawQuit();
        return;
      }
      if (!channelSwitch && state.quit.phase === "running") state.quit.phase = "waiting";
      yield* Ref.set(state.quitting, true);
      const shutdown = requestDesktopShutdownAndWait();
      yield* channelSwitch ? shutdown.pipe(Effect.timeout(SHUTDOWN_STALL_THRESHOLD)) : shutdown;
      if (environment.isDevelopment && !channelSwitch) {
        yield* electronApp.exit(75);
        return;
      }
      // Startup already acted on the app link that launched it; passing it on replays it.
      const appLinkPrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}:`;
      const args = yield* HostProcess.Arguments;
      yield* electronApp.relaunch({
        execPath: channelSwitch?.execPath ?? (yield* HostProcess.ExecutablePath),
        args: channelSwitch
          ? []
          : args.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix)),
      });
      yield* electronApp.exit(0);
    }).pipe(
      Effect.catchCause((cause) => {
        const error = new DesktopLifecycleRelaunchError({ reason, cause });
        const logged = logLifecycleError(error.message, { error });
        if (!channelSwitch) return logged;
        // Teardown may already have stopped the backend. Release the profile even if the dialog fails.
        return logged.pipe(
          Effect.andThen(channelSwitch.reportFailure),
          Effect.ensuring(electronApp.exit(1)),
        );
      }),
      Effect.forkDetach,
      Effect.asVoid,
    );
  }),
  register: Effect.fn("desktop.lifecycle.register")(function* (isInstallActive) {
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const electronApp = yield* ElectronApp.ElectronApp;
    const electronTheme = yield* ElectronTheme.ElectronTheme;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const context = yield* Effect.context<DesktopLifecycleRegistrationServices>();
    const runEffect = Effect.runPromiseWith(context);
    const { restoreAfterUpdateQuit, quit } = yield* DesktopState.DesktopState;
    yield* electronTheme.onUpdated(() => {
      void runEffect(
        desktopWindow.syncAppearance.pipe(Effect.withSpan("desktop.lifecycle.themeUpdated")),
      );
    });
    yield* electronApp.onBeforeQuitForUpdate(() => {
      // Electron's updater owns the remaining quit/install/relaunch sequence.
      // Cancelling the following app "before-quit" event breaks that sequence,
      // most visibly on macOS where the native updater performs the relaunch.
      quit.phase = "allowed";
      // This event is synchronous and the updater's quit proceeds as soon as
      // the listener returns, so a forked destroyAll would race the quit
      // and windows could still be open when the process exits (visible on
      // macOS). Destroy them inline.
      Effect.runSyncWith(context)(
        Ref.set(
          restoreAfterUpdateQuit,
          Effect.suspend(() => {
            quit.phase = "running";
            quit.confirmed = false;
            quit.held = false;
            return desktopWindow.activate.pipe(Effect.ignore);
          }),
        ).pipe(
          Effect.andThen(electronWindow.destroyAll),
          Effect.andThen(logLifecycleInfo("allowing updater-controlled quit")),
          Effect.catchCause((cause) =>
            logLifecycleError("failed to destroy windows before updater quit", { cause }),
          ),
          Effect.withSpan("desktop.lifecycle.beforeQuitForUpdate"),
        ),
      );
    });
    yield* electronApp.on("before-quit", (event: Electron.Event) => {
      // Linux runs dpkg asynchronously. On macOS and Windows, hold-to-quit has already hidden the windows.
      handleBeforeQuit(
        event,
        runEffect,
        quit,
        () => environment.platform === "linux" && Effect.runSyncWith(context)(isInstallActive),
      );
    });
    yield* electronApp.on("activate", () => {
      void runEffect(
        Effect.gen(function* () {
          const state = yield* DesktopState.DesktopState;
          if (
            quit.phase === "holding" ||
            quit.phase === "waiting" ||
            quit.phase === "allowed" ||
            (yield* Ref.get(state.quitting))
          )
            return;
          yield* desktopWindow.activate;
        }).pipe(Effect.withSpan("desktop.lifecycle.activate")),
      );
    });
    yield* electronApp.on("window-all-closed", () => {
      void runEffect(
        Effect.gen(function* () {
          const app = yield* ElectronApp.ElectronApp;
          const state = yield* DesktopState.DesktopState;
          if (environment.platform !== "darwin" && !(yield* Ref.get(state.quitting))) {
            yield* app.quit;
          }
        }).pipe(Effect.withSpan("desktop.lifecycle.windowAllClosed")),
      );
    });

    // Electron can exit without before-quit, e.g. when the X11/Wayland connection drops.
    // Children (the backend too) get SIGTERM while main still holds an AppImage mount open.
    // Prepended so the record is buffered before the trace sink's own exit flush runs.
    yield* addScopedListener(
      process,
      "exit",
      (exitCode: number) => {
        Effect.runSyncWith(context)(
          Effect.gen(function* () {
            const shutdown = yield* DesktopShutdown.DesktopShutdown;
            // "allowed" without a finished shutdown is the updater's quit; its relaunched app is a child.
            if (quit.phase === "allowed" || (yield* shutdown.isComplete)) return;
            const attributes = { exitCode, quitPhase: quit.phase };
            yield* Effect.gen(function* () {
              yield* logLifecycleError(
                "desktop main process exiting before shutdown completed",
                attributes,
              );
              if (environment.platform !== "linux") return;
              const killed = stopChildProcessesBeforeExit(process.pid);
              yield* Effect.annotateCurrentSpan({ killedChildPids: killed });
            }).pipe(Effect.withSpan("desktop.lifecycle.exit", { attributes }));
          }),
        );
      },
      { prepend: true },
    );

    if (environment.platform !== "win32") {
      const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
      yield* electronApp.whenReady.pipe(
        Effect.andThen(
          powerMonitor.onShutdown((event) => {
            if (quit.phase === "allowed") return;
            event.preventDefault();
            quitFromSystem("shutdown", runEffect, quit);
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
      const signals = [
        ["SIGINT", () => quitFromSystem("SIGINT", runEffect, quit)],
        ["SIGTERM", () => quitFromSystem("SIGTERM", runEffect, quit)],
      ] as const;
      for (const [signal, listener] of signals) yield* addScopedListener(process, signal, listener);
      // Once ready, Electron's handler replaces Node's: it quits through before-quit, asking about
      // unsaved work on windows nobody may see. Re-adding only these listeners reinstalls Node's;
      // it also drops NodeRuntime.runMain's, which would interrupt the app mid-quit.
      yield* electronApp.whenReady.pipe(
        Effect.andThen(
          Effect.sync(() => {
            for (const [signal, listener] of signals) {
              process.removeAllListeners(signal);
              process.on(signal, listener);
            }
          }),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
    }

    // Unscoped: the app scope closes before Electron exits, and every exit path must run this.
    if (environment.platform === "linux" && Option.isSome(environment.appImagePath)) {
      yield* Effect.sync(() => {
        process.once("exit", () => stopZygotesBeforeExit(process.pid));
      });
    }
  }),
});

export const layer = Layer.succeed(DesktopLifecycle, make);
