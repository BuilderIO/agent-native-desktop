import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";

import type { BackendStartupFailure } from "../backend/DesktopBackendManager.ts";

/** Startup health of the primary local backend, read by the startup recovery window. */
export type PrimaryBackendStartup =
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Ready" }
  | ({ readonly _tag: "Failing" } & BackendStartupFailure);

export interface QuitState {
  phase: "running" | "checking" | "holding" | "waiting" | "allowed";
  readonly changed: Deferred.Deferred<void>;
  confirmed: boolean;
  held: boolean;
}

export function makeQuitState(): QuitState {
  let phase: QuitState["phase"] = "running";
  let changed = Deferred.makeUnsafe<void>();
  return {
    get phase() {
      return phase;
    },
    set phase(next) {
      if (phase === next) return;
      phase = next;
      const previous = changed;
      changed = Deferred.makeUnsafe<void>();
      Deferred.doneUnsafe(previous, Effect.void);
    },
    get changed() {
      return changed;
    },
    confirmed: false,
    held: false,
  };
}

export class DesktopState extends Context.Service<
  DesktopState,
  {
    readonly backendReady: Ref.Ref<boolean>;
    readonly restoreAfterUpdateQuit: Ref.Ref<Effect.Effect<void>>;
    readonly quit: QuitState;
    readonly quitting: Ref.Ref<boolean>;
    // A plain quit destroyed every window and waits on shutdown; no restart or install owns the exit.
    readonly quitClosedWindows: Ref.Ref<boolean>;
    // Set by DesktopUpdates.configure, which runs before the first backend start.
    readonly canInstallUpdates: Ref.Ref<boolean>;
    /** True only while keepRunningInTray is on and a tray icon exists. */
    readonly closeToTray: Ref.Ref<boolean>;
    /** Set by DesktopTray, which depends on the window that runs this before it hides on Linux. */
    readonly restoreTrayIcon: Ref.Ref<Effect.Effect<void>>;
    readonly primaryBackendStartup: SubscriptionRef.SubscriptionRef<PrimaryBackendStartup>;
    readonly databaseMigrationProgress: Ref.Ref<DatabaseMigrationProgress | null>;
  }
>()("@t3tools/desktop/app/DesktopState") {}

const make = Effect.all({
  backendReady: Ref.make(false),
  quit: Effect.sync(makeQuitState),
  quitting: Ref.make(false),
  quitClosedWindows: Ref.make(false),
  restoreAfterUpdateQuit: Ref.make(Effect.void),
  canInstallUpdates: Ref.make(false),
  closeToTray: Ref.make(false),
  restoreTrayIcon: Ref.make<Effect.Effect<void>>(Effect.void),
  primaryBackendStartup: SubscriptionRef.make<PrimaryBackendStartup>({ _tag: "Starting" }),
  databaseMigrationProgress: Ref.make<DatabaseMigrationProgress | null>(null),
});

export const layer = Layer.effect(DesktopState, make);
