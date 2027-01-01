// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real local HTTP server verifying DesktopUpdateSafety against a stopped backend.
import * as NodeHttp from "node:http";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  DESKTOP_UPDATE_IDLE_PATH,
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
} from "@t3tools/contracts/desktopBootstrap";
import { DesktopUpdateStateSchema } from "@t3tools/contracts/ipc";
import { AppImageUpdater } from "electron-updater";
import type { AppAdapter } from "electron-updater/out/AppAdapter.js";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Editors from "../window/UnsavedEditors.ts";
import * as Guests from "../window/WorkspaceAppClose.ts";
import { trackLocalModWork } from "../electron/LocalModActivity.ts";
import { createReviewedInstaller } from "../electron/ReviewedInstaller.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import { setQuitConfirmation } from "../app/QuitConfirmation.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdateSafety from "./DesktopUpdateSafety.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness, type UpdatesHarnessOptions } from "./updatesTestHarness.ts";

const encodeUpdateState = Schema.encodeEffect(DesktopUpdateStateSchema);

// Subscribes before emitting, so the state the emit publishes is the one awaited, not a scheduler yield.
const nextPublishedState = (emit: () => void) =>
  Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const { changes } = yield* updates.subscribe;
    const published = yield* Stream.runHead(changes).pipe(Effect.forkChild);
    emit();
    yield* Fiber.join(published);
    return yield* updates.getState;
  });

describe("DesktopUpdates", () => {
  it.effect("updates dpkg-owned Linux installs but leaves repackaged copies off", () =>
    Effect.gen(function* () {
      const linuxState = (options: UpdatesHarnessOptions) =>
        Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            const desktopState = yield* DesktopState.DesktopState;
            yield* updates.configure;
            return {
              state: yield* updates.getState,
              canInstallUpdates: yield* Ref.get(desktopState.canInstallUpdates),
            };
          }),
        ).pipe(Effect.provide(makeHarness({ platform: "linux", ...options }).layer));

      const listed = yield* linuxState({
        packageType: "deb\n",
        dpkgFileList: "/usr/share/doc/t3code\n/opt/Agent-Native Desktop/t3code\n",
      });
      assert.equal(listed.state.status, "idle");
      assert.isTrue(listed.canInstallUpdates);

      const deb = yield* linuxState({ packageType: "deb\n", dpkgSearchFinds: true });
      assert.equal(deb.state.status, "idle");
      assert.isTrue(deb.canInstallUpdates);

      const repackaged = yield* linuxState({
        packageType: "deb\n",
        dpkgFileList: "/opt/Agent-Native Desktop (Nightly)/t3code\n",
      });
      assert.equal(repackaged.state.status, "disabled");
      assert.isFalse(repackaged.canInstallUpdates);

      const unmarked = yield* linuxState({ dpkgSearchFinds: true });
      assert.equal(unmarked.state.status, "disabled");
      assert.isFalse(unmarked.canInstallUpdates);
    }),
  );

  it.effect("honours our own opt-out name, and says so in the reason users read", () => {
    const harness = makeHarness({ env: { AGENT_NATIVE_DISABLE_AUTO_UPDATE: "true" } });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const state = yield* updates.getState;
        assert.equal(state.enabled, false);
        assert.equal(
          state.message,
          "Automatic updates are disabled by the AGENT_NATIVE_DISABLE_AUTO_UPDATE setting.",
        );
        assert.equal(
          /T3CODE_/.test(state.message ?? ""),
          false,
          "a user-visible reason must not name the pre-rename setting",
        );
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "skips all updater initialization and update checks when proof-profile boot sets AGENT_NATIVE_DISABLE_AUTO_UPDATE=1",
    () => {
      const harness = makeHarness({
        env: { AGENT_NATIVE_DISABLE_AUTO_UPDATE: "1" },
        policy: {
          mode: "auto",
          allowNightly: true,
          feedUrl: "https://updates.example.com",
          message: null,
        },
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const desktopState = yield* DesktopState.DesktopState;
          yield* updates.configure;
          const state = yield* updates.getState;
          assert.equal(state.enabled, false);
          assert.equal(state.status, "disabled");
          assert.isFalse(yield* Ref.get(desktopState.canInstallUpdates));
          const checkResult = yield* updates.check("startup");
          assert.isFalse(checkResult.checked);
          assert.deepEqual(harness.feedUrls(), []);
          assert.deepEqual(harness.autoDownloadValues(), []);
          assert.equal(harness.listenerCount(), 0);
          assert.equal(harness.checkCount(), 0);
          assert.equal(harness.downloadCount(), 0);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each([false, true])(
    "installs on quit only after download completes (%s)",
    (downloaded) => {
      const quitListeners: Array<(exitCode: number) => void> = [];
      let installs = 0;
      class QuitTestUpdater extends AppImageUpdater {
        downloadCompleted() {
          this.addQuitHandler();
        }
        override install() {
          installs += 1;
          return true;
        }
      }
      const updater = new QuitTestUpdater(null, {
        version: "1.2.3",
        name: "test",
        isPackaged: true,
        appUpdateConfigPath: "/unused/app-update.yml",
        userDataPath: "/unused/userdata",
        baseCachePath: "/unused/cache",
        whenReady: () => Promise.resolve(),
        relaunch: () => {},
        quit: () => {},
        onQuit: (listener) => quitListeners.push(listener),
      } satisfies AppAdapter);
      updater.logger = null;
      const harness = makeHarness({
        setAutoInstallOnAppQuit: (value) =>
          Effect.sync(() => {
            updater.autoInstallOnAppQuit = value;
          }),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* DesktopUpdates.DesktopUpdates).configure;
          if (downloaded) updater.downloadCompleted();
          assert.equal(installs, 0);
          for (const listener of quitListeners) listener(0);
          assert.equal(installs, downloaded ? 1 : 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("downloads an offered update without restarting the app", () => {
    // Steve, on a machine that showed "update available" every five minutes: the update never arrived.
    // With autoDownload false nothing fetches until a control asks, so an offer can sit there forever.
    const harness = makeHarness();
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.deepEqual(
          harness.autoDownloadValues(),
          [true],
          "configuration must ask the updater to fetch an offered release",
        );
        assert.equal(harness.quitAndInstalls(), 0, "fetching must not restart the app");
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "reports installed and pending versions without resetting the age on repeated downloads",
    () => {
      const harness = makeHarness({
        appBuiltAt: "2026-11-15T16:12:00.000Z",
        checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      });
      const decodeStatus = Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            installedVersion: Schema.String,
            buildTime: Schema.NullOr(Schema.String),
            downloadedVersion: Schema.NullOr(Schema.String),
            pendingSince: Schema.NullOr(Schema.String),
            pendingMs: Schema.Number,
            checkedAt: Schema.NullOr(Schema.String),
          }),
        ),
      );
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const initial = yield* decodeStatus(harness.updateStatus());
          assert.equal(initial.installedVersion, "1.2.3");
          assert.equal(initial.buildTime, "2026-11-15T16:12:00.000Z");
          assert.isNull(initial.downloadedVersion);
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          const downloaded = yield* decodeStatus(harness.updateStatus());
          assert.equal(downloaded.downloadedVersion, "1.2.4");
          assert.isNotNull(downloaded.pendingSince);
          yield* TestClock.adjust("2 minutes");
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          yield* updates.check("status-proof");
          const repeated = yield* decodeStatus(harness.updateStatus());
          assert.equal(repeated.pendingSince, downloaded.pendingSince);
          assert.equal(repeated.pendingMs, 120_000);
          assert.isNotNull(repeated.checkedAt);
          yield* updates.setChannel("nightly");
          const switched = yield* decodeStatus(harness.updateStatus());
          assert.isNull(switched.downloadedVersion);
          assert.isNull(switched.pendingSince);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("auto-applies a pending update on the minute after local work becomes idle", () => {
    let busy = true;
    const installed = Deferred.makeUnsafe<void>();
    const harness = makeHarness({
      idleSeconds: 600,
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      pauseBackends: Effect.sync(() => !busy),
      quitAndInstall: Deferred.succeed(installed, undefined).pipe(Effect.asVoid),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).status, "downloaded");
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 0);
        busy = false;
        yield* TestClock.adjust("1 minute");
        yield* Deferred.await(installed);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect.each(["feed", "download"])(
    "keeps command admission open during a stalled %s",
    (stage) => {
      let pauses = 0;
      let refreshing = false;
      const harness = makeHarness({
        idleSeconds: 600,
        pauseBackends: Effect.sync(() => {
          pauses++;
          return true;
        }),
        checkForUpdates: Effect.suspend(() => {
          if (!refreshing) {
            harness.emit("update-not-available");
            return Effect.void;
          }
          if (stage === "feed") return Effect.never;
          harness.emit("update-available", { version: "1.2.5" });
          return Effect.void;
        }),
        downloadUpdate: Effect.never,
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* TestClock.adjust("30 seconds");
          refreshing = true;
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" });
          harness.deletedFiles.add("/cache/update");
          yield* flushCallbacks;
          yield* TestClock.adjust("30 seconds");
          assert.isTrue(yield* updates.isActionActive);
          yield* TestClock.adjust("20 seconds");
          assert.isFalse(yield* updates.isActionActive);
          assert.equal(pauses, 0);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(["relaunch", "installer error"] as const)(
    "does not pause work or automatically retry a failed release after %s",
    (failure) => {
      let pauses = 0;
      const harness = makeHarness({
        ...(failure === "relaunch"
          ? { installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }) }
          : {}),
        idleSeconds: 600,
        checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
        pauseBackends: Effect.sync(() => {
          pauses++;
          return true;
        }),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          if (failure === "installer error") {
            yield* updates.install;
            harness.emit("error", new Error("installer refused"));
            yield* flushCallbacks;
            assert.equal((yield* updates.getState).errorContext, "install");
            assert.deepEqual(
              [...harness.installRecords.values()].map((record) => JSON.parse(record)),
              [{ fromVersion: "1.2.3", targetVersion: "1.2.4" }],
            );
          }
          // Checking the feed again clears errorContext but does not make the release safe to retry.
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;
          const attempts = harness.quitAndInstalls();
          yield* TestClock.adjust("3 minutes");
          assert.equal(pauses, 0);
          assert.equal(harness.quitAndInstalls(), attempts);
          assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
          assert.isTrue((yield* updates.install).accepted);
          assert.equal(harness.quitAndInstalls(), attempts + 1);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("shows an unattended failure in the update button without a retry dialog", () => {
    const dialog = vi.fn<() => void>();
    const harness = makeHarness({
      idleSeconds: 600,
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      pauseBackends: Effect.succeed(true),
      onDialog: dialog,
    });
    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      harness.emit("update-downloaded", { version: "1.2.4" });
      yield* flushCallbacks;
      yield* TestClock.adjust("1 minute");
      assert.equal(harness.quitAndInstalls(), 1);
      harness.emit("error", new Error("installer refused"));
      yield* flushCallbacks;
      assert.equal((yield* updates.getState).errorContext, "install");
      assert.isTrue((yield* updates.getState).canRetry);
      assert.lengthOf(dialog.mock.calls, 0);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("auto-applies a newer release after a previous install did not apply", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
      idleSeconds: 600,
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      pauseBackends: Effect.succeed(true),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.5" });
        yield* flushCallbacks;
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps the backends running when work is waiting on the update pause", () => {
    let waiting = true;
    let stops = 0;
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
      idleSeconds: 600,
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      pauseBackends: Effect.succeed(true),
      confirmPause: Effect.sync(() => !waiting),
      stopBackend: Effect.sync(() => void stops++),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.5" });
        yield* flushCallbacks;
        yield* TestClock.adjust("1 minute");
        assert.equal(stops, 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.equal(harness.updateRestartMarkers.size, 0);
        assert.deepEqual(
          [...harness.installRecords.values()].map((record) => JSON.parse(record).targetVersion),
          ["1.2.4"],
        );
        assert.equal((yield* updates.getState).status, "downloaded");
        waiting = false;
        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps a rejected release paused across quit and relaunch until retried", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-relaunch-" });
        let pauses = 0;
        // One process lifetime: closing its scope is the quit.
        const launch = (version: string, run: "reject" | "relaunched" | "newer") => {
          const harness = makeHarness({
            home,
            idleSeconds: 600,
            checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
            pauseBackends: Effect.sync(() => {
              pauses++;
              return true;
            }),
          });
          return Effect.scoped(
            Effect.gen(function* () {
              const updates = yield* DesktopUpdates.DesktopUpdates;
              yield* updates.configure;
              harness.emit("update-downloaded", { version });
              yield* flushCallbacks;
              yield* TestClock.adjust("1 minute");
              if (run === "reject") {
                assert.equal(harness.quitAndInstalls(), 1);
                harness.emit("error", new Error("installer refused"));
                yield* flushCallbacks;
              } else if (run === "relaunched") {
                assert.equal((yield* updates.getState).notAppliedVersion, version);
                const before = pauses;
                yield* TestClock.adjust("26 hours");
                assert.equal(pauses, before);
                assert.equal(harness.quitAndInstalls(), 0);
                assert.isTrue((yield* updates.install).accepted);
                assert.equal(harness.quitAndInstalls(), 1);
              } else {
                assert.equal(harness.quitAndInstalls(), 1);
              }
            }),
          ).pipe(Effect.provide(harness.layer));
        };
        yield* launch("1.2.4", "reject");
        yield* launch("1.2.4", "relaunched");
        yield* launch("1.2.5", "newer");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  describe("local mod work", () => {
    const reviewedItem = {
      id: "t3:a",
      name: "a",
      appId: "t3",
      description: "a",
      patch: "a",
      installed: false,
      canUndo: false,
    };
    const startReviewedInstall = () => {
      const building = Promise.withResolvers<void>();
      const installer = createReviewedInstaller({
        catalog: async () => [structuredClone(reviewedItem)],
        prepare: () => building.promise,
        apply: async () => {},
        freeBytes: async () => 20e9,
      });
      return { installer, building };
    };

    it.effect("defers auto-apply during a reviewed install, then applies once it ends", () => {
      const { installer, building } = startReviewedInstall();
      let pauseChecks = 0;
      const harness = makeHarness({
        idleSeconds: 600,
        checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
        pauseBackends: Effect.sync(() => {
          pauseChecks += 1;
          return true;
        }),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* Effect.promise(() => installer.handle("reviewedList"));
          yield* Effect.promise(() => installer.handle("reviewedInstall", ["t3:a"]));
          assert.isTrue(installer.busy());
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          yield* TestClock.adjust("5 minutes");
          assert.equal(harness.quitAndInstalls(), 0);
          assert.equal(pauseChecks, 0);
          building.resolve();
          yield* Effect.promise(() => vi.waitFor(() => assert.isFalse(installer.busy())));
          yield* TestClock.adjust("1 minute");
          assert.equal(harness.quitAndInstalls(), 1);
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => installer.close())), Effect.provide(harness.layer));
    });

    const restarts = ["pause", "marker", "stop"].flatMap((stage) => [
      { stage, activity: "work" },
      { stage, activity: "input" },
    ]);
    it.effect.each(restarts)(
      "defers automatic restart during $stage on new $activity",
      ({ stage, activity }) => {
        let busy = false;
        let first = true;
        const releaseRestart = Deferred.makeUnsafe<void>();
        const release = trackLocalModWork(() => activity === "work" && busy);
        const begin = Effect.sync(() => {
          if (first) {
            busy = true;
            first = false;
          }
        });
        const previousFailure =
          activity === "input"
            ? JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" })
            : undefined;
        const harness = makeHarness({
          installRecord: previousFailure,
          get idleSeconds() {
            return activity === "input" && busy ? 0 : 600;
          },
          checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
          pauseBackends: stage === "pause" ? begin.pipe(Effect.as(true)) : Effect.succeed(true),
          ...(stage === "marker" ? { beforeWriteInstallRecord: begin } : {}),
          ...(stage === "stop"
            ? { stopBackend: begin, startBackend: Deferred.await(releaseRestart) }
            : {}),
        });
        return Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-downloaded", { version: "1.2.5" });
            yield* flushCallbacks;
            yield* TestClock.adjust("1 minute");
            assert.isTrue(busy);
            assert.equal(harness.quitAndInstalls(), 0);
            assert.equal(harness.updateRestartMarkers.size, 0);
            assert.equal(
              [...harness.installRecords.values()][0] ?? harness.previousInstallRecord(),
              previousFailure,
            );
            assert.equal((yield* updates.getState).status, "downloaded");
            if (stage === "stop") {
              assert.include(harness.installSteps, "startBackend");
              yield* TestClock.adjust("20 seconds");
              assert.isTrue(yield* updates.isActionActive);
              yield* Deferred.succeed(releaseRestart, undefined);
            } else assert.notInclude(harness.installSteps, "closeSshTunnels");
            busy = false;
            yield* TestClock.adjust("1 minute");
            assert.equal(harness.quitAndInstalls(), 1);
          }),
        ).pipe(Effect.ensuring(Effect.sync(release)), Effect.provide(harness.layer));
      },
    );

    it.effect("still installs on request while local mod work is running", () => {
      const { installer, building } = startReviewedInstall();
      const harness = makeHarness({
        idleSeconds: 600,
        checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* Effect.promise(() => installer.handle("reviewedList"));
          yield* Effect.promise(() => installer.handle("reviewedInstall", ["t3:a"]));
          assert.isTrue(installer.busy());
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          yield* updates.install;
          assert.equal(harness.quitAndInstalls(), 1);
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            building.resolve();
            installer.close();
          }),
        ),
        Effect.provide(harness.layer),
      );
    });

    it.effect(
      "checks captures before prepareForcedQuit when a capture starts during marker writes",
      () => {
        let capturing = false;
        let first = true;
        let forcedQuitCalls = 0;
        const release = trackLocalModWork(() => capturing);
        const harness = makeHarness({
          idleSeconds: 600,
          checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
          pauseBackends: Effect.succeed(true),
          beforeWriteInstallRecord: Effect.sync(() => {
            if (first) {
              first = false;
              capturing = true;
            }
          }),
        });
        return Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                setQuitConfirmation({
                  confirm: () => null,
                  hold: () => null,
                  prepareForcedQuit: async () => {
                    forcedQuitCalls += 1;
                  },
                }),
              ),
              (stop) => Effect.sync(stop),
            );
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* flushCallbacks;

            yield* TestClock.adjust("1 minute");
            assert.equal(forcedQuitCalls, 0);
            assert.equal(harness.quitAndInstalls(), 0);
            assert.equal((yield* updates.getState).status, "downloaded");

            capturing = false;
            yield* TestClock.adjust("1 minute");
            assert.equal(forcedQuitCalls, 1);
            assert.equal(harness.quitAndInstalls(), 1);
          }),
        ).pipe(Effect.ensuring(Effect.sync(release)), Effect.provide(harness.layer));
      },
    );

    const makeRealBackendServer = () => {
      let server: NodeHttp.Server | undefined;
      let port = 0;
      let leaseSeq = 0;
      let currentLease: string | null = null;
      const requests: Array<string> = [];

      const startServer = () =>
        new Promise<void>((resolve, reject) => {
          if (server?.listening) return resolve();
          const next = NodeHttp.createServer((req, res) => {
            const method = req.method ?? "GET";
            requests.push(`${method} ${req.url ?? ""}`);
            if (req.url === DESKTOP_UPDATE_IDLE_PATH) {
              if (method === "POST") currentLease = `lease-${++leaseSeq}`;
              if (method === "POST" || method === "PUT") {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ token: currentLease }));
                return;
              }
              if (method === "DELETE") {
                currentLease = null;
                res.writeHead(204);
                res.end();
                return;
              }
            }
            res.writeHead(404);
            res.end();
          });
          next.once("error", reject);
          next.listen(0, "127.0.0.1", () => {
            const addr = next.address();
            port = typeof addr === "object" && addr ? addr.port : 0;
            server = next;
            resolve();
          });
        });

      const stopServer = () =>
        new Promise<void>((resolve) => {
          const active = server;
          server = undefined;
          if (!active) return resolve();
          active.closeAllConnections();
          active.close(() => resolve());
        });

      const instance: DesktopBackendPool.DesktopBackendInstance = {
        id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
        label: Effect.succeed("Primary"),
        start: Effect.promise(startServer),
        stop: () => Effect.promise(stopServer),
        currentConfig: Effect.sync(() =>
          port > 0
            ? Option.some({ httpBaseUrl: new URL(`http://127.0.0.1:${port}`) } as never)
            : Option.none(),
        ),
        snapshot: Effect.sync(() => ({
          desiredRunning: server?.listening === true,
          ready: server?.listening === true,
          activePid: Option.none(),
          restartAttempt: 0,
          restartScheduled: false,
        })),
        waitForReady: () => Effect.succeed(true),
      };

      const updateSafetyLayer = DesktopUpdateSafety.layer.pipe(
        Layer.provide(
          Layer.succeed(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
            forgetBearerToken: () =>
              Effect.die("Unexpected token invalidation during update check"),
            getBearerTokenFor: (backend) =>
              Effect.sync(() => {
                assert.strictEqual(backend.id, instance.id);
                return "fixture-token";
              }),
            getBearerToken: Effect.succeed("fixture-token"),
          }),
        ),
        Layer.provide(NodeHttpClient.layerUndici),
      );

      return {
        instance,
        updateSafetyLayer,
        requests,
        startServer,
        stopServer,
        isListening: () => server?.listening === true,
      };
    };

    it.effect.each([false, true])(
      "real DesktopUpdateSafety with stopped local server (captureAfterStop=%s)",
      (captureAfterStop) => {
        const backend = makeRealBackendServer();
        const firstDone = Deferred.makeUnsafe<void>();
        const secondDone = Deferred.makeUnsafe<void>();
        let capturing = false;
        let first = true;
        let handoffs = 0;
        const release = trackLocalModWork(() => capturing);
        const harness = makeHarness({
          platform: "darwin",
          idleSeconds: 600,
          checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
          backendInstances: [backend.instance],
          updateSafetyLayer: backend.updateSafetyLayer,
          quitAndInstall: (installOptions) =>
            Effect.gen(function* () {
              assert.isFalse(backend.isListening());
              if (captureAfterStop && first) {
                first = false;
                capturing = true;
              }
              if (installOptions.canProceed && !(yield* installOptions.canProceed)) {
                if (installOptions.onDeferred) yield* installOptions.onDeferred;
                yield* Deferred.succeed(firstDone, undefined);
                return;
              }
              handoffs += 1;
              yield* Deferred.succeed(
                handoffs === 1 && !captureAfterStop ? firstDone : secondDone,
                undefined,
              );
            }),
        });
        return Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.acquireRelease(Effect.promise(backend.startServer), () =>
              Effect.promise(backend.stopServer),
            );
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* flushCallbacks;

            yield* TestClock.adjust("1 minute");
            yield* Deferred.await(firstDone);
            if (!captureAfterStop) {
              assert.equal(handoffs, 1);
              assert.isFalse(backend.isListening());
              assert.include(backend.requests, `POST ${DESKTOP_UPDATE_IDLE_PATH}`);
              assert.include(backend.requests, `PUT ${DESKTOP_UPDATE_IDLE_PATH}`);
              return;
            }
            for (let turn = 0; turn < 4; turn++) {
              yield* Effect.promise(() => Promise.resolve());
              yield* flushCallbacks;
            }
            assert.equal(handoffs, 0);
            assert.isTrue(backend.isListening());
            assert.equal((yield* updates.getState).status, "downloaded");

            capturing = false;
            yield* TestClock.adjust("1 minute");
            yield* Deferred.await(secondDone);
            assert.equal(handoffs, 1);
            assert.isFalse(backend.isListening());
          }),
        ).pipe(
          Effect.ensuring(Effect.sync(release)),
          Effect.provide(Layer.merge(TestClock.layer(), harness.layer)),
        );
      },
    );
  });

  it.effect("keeps the disabled reason available after configuration and channel changes", () => {
    // The reason text names OUR setting now (brand rule: user-visible copy must not show another project's identifier).
    // This case keeps using the pre-rename variable on purpose, so the fallback stays covered by the same assertion.
    const harness = makeHarness({ env: { T3CODE_DISABLE_AUTO_UPDATE: "true" } });
    const reason =
      "Automatic updates are disabled by the AGENT_NATIVE_DISABLE_AUTO_UPDATE setting.";

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const configured = yield* updates.getState;
        assert.equal(configured.message, reason);

        const changed = yield* updates.setChannel("nightly");
        assert.equal(changed.channel, "nightly");
        assert.equal(changed.enabled, false);
        assert.equal(changed.status, "disabled");
        assert.equal(changed.message, reason);
        assert.equal(harness.sentStates.at(-1)?.message, reason);
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps an isolated QA operator opt-out disabled without calling the updater", () => {
    const harness = makeHarness({
      env: {
        T3CODE_DISABLE_AUTO_UPDATE: "1",
        AGENT_NATIVE_ISOLATED: "1",
        AGENT_NATIVE_QA_UPDATE_PROFILE: "qa-night",
      },
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const state = yield* updates.getState;
        assert.equal(state.enabled, false);
        assert.equal(state.status, "disabled");
        assert.equal((yield* updates.check("web-ui")).checked, false);
        const download = yield* updates.download;
        assert.equal(download.accepted, false);
        assert.equal(download.completed, false);
        const install = yield* updates.installPrepared("1.2.4");
        assert.equal(install.accepted, false);
        assert.equal(install.completed, false);
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("checks an extracted AppImage without allowing a local or remote install", () => {
    const harness = makeHarness({
      platform: "linux",
      extractedAppImage: true,
      beforeSetUpdateChannel: Effect.void,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const desktop = yield* DesktopState.DesktopState;
        assert.isFalse(yield* Ref.get(desktop.canInstallUpdates));
        assert.isTrue((yield* updates.check("menu")).checked);
        const offer = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4" }),
        );
        assert.equal(offer.status, "manual");
        assert.equal(offer.availableVersion, "1.2.4");
        assert.isFalse(offer.enabled);
        assert.isFalse((yield* updates.download).accepted);
        assert.isFalse((yield* updates.install).accepted);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        const withdrawn = yield* nextPublishedState(() => harness.emit("update-not-available", {}));
        assert.equal(withdrawn.status, "up-to-date");
        assert.isNull(withdrawn.availableVersion);

        // A manual install only saves the track. There is no guarded reinstall or release floor.
        yield* updates.setChannel("nightly");
        const nightly = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4-nightly.20261213.1" }),
        );
        assert.equal(nightly.status, "manual");
        assert.equal(nightly.channel, "nightly");
        assert.isFalse(harness.checkAllowedDowngrade.at(-1));
        const none = yield* nextPublishedState(() => harness.emit("update-not-available", {}));
        assert.equal(none.status, "up-to-date");
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("re-checks an offered update without announcing it again", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;
        const offeredStates = harness.sentStates.length;

        yield* updates.check("poll");
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal(harness.sentStates.length, offeredStates);

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        const downloadedStates = harness.sentStates.length;

        const result = yield* updates.check("poll");
        assert.isTrue(result.checked);

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal(harness.sentStates.length, downloadedStates);

        const unchangedState = yield* updates.getState;
        assert.equal(unchangedState.status, "downloaded");
        assert.equal(unchangedState.downloadedVersion, "1.2.4");
        assert.deepEqual(unchangedState.releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);
        assert.equal(unchangedState.omittedReleaseCount, 0);

        const nextResult = yield* updates.check("poll");
        assert.isTrue(nextResult.checked);

        harness.emit("update-available", { version: "1.2.5" });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.5");
        assert.isNull(state.downloadedVersion);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("preserves a queued installer when the feed has no update", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.check("poll");
        harness.emit("update-not-available");
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "downloaded");
        assert.equal(state.availableVersion, "1.2.4");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.deepEqual(state.releaseNotes, [
          { version: "1.2.4", items: ["fix: queued update"], totalItems: 1 },
        ]);
        assert.equal(state.omittedReleaseCount, 0);
        assert.equal(state.downloadPercent, 100);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("downloads on startup and refreshes in the background without installing", () => {
    let version = "1.2.4";
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");

        yield* TestClock.adjust("14 minutes");
        assert.equal(harness.checkCount(), 1);

        yield* TestClock.adjust("1 minute");
        assert.equal(harness.checkCount(), 2);
        assert.equal(harness.downloadCount(), 1);

        version = "1.2.5";
        harness.emit("resume");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 2);
        assert.equal((yield* updates.getState).downloadedVersion, version);
        assert.deepEqual(harness.installSteps, []);

        version = "1.2.6";
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 2);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    ["on a metered network", { metered: true }],
    ["on a machine that is not always on", { alwaysOn: false }],
  ] as const)("offers but does not download in the background %s", ([, options]) => {
    const harness = makeHarness({
      ...options,
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        harness.emit("resume");
        yield* TestClock.adjust("15 minutes");
        assert.equal(harness.checkCount(), 3);
        assert.equal(harness.downloadCount(), 0);
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");

        assert.isTrue((yield* updates.download).completed);
        assert.equal(harness.downloadCount(), 1);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("limits retries for alternating failed offers across restarts", () => {
    let version = "1.2.4";
    const harness = makeHarness({
      platform: "win32",
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.fail(
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
          channel: "latest",
          cause: new Error("Invalid signature"),
        }),
      ),
    });
    const wake = (offer: string) =>
      Effect.gen(function* () {
        version = offer;
        harness.emit("resume");
        yield* TestClock.adjust("15 seconds");
      });
    const startup = Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* TestClock.adjust("15 seconds");
      assert.equal((yield* updates.getState).status, "available");
      return updates;
    });
    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* startup;
          yield* wake("1.2.4");
          yield* wake("1.2.5");
          yield* wake("1.2.4");
          assert.equal(harness.checkCount(), 4);
          assert.equal(harness.downloadCount(), 2);
        }),
      ).pipe(Effect.provide(harness.layer));

      // Rebuild the service with the same files, as on a relaunch.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* startup;
          assert.equal(harness.downloadCount(), 2);
          yield* TestClock.adjust("23 hours");
          assert.equal(harness.downloadCount(), 2);
          yield* TestClock.adjust("1 hour");
          assert.equal(harness.downloadCount(), 3);
          yield* TestClock.adjust("25 hours");
          assert.equal(harness.downloadCount(), 3);
          assert.isTrue((yield* updates.getState).canRetry);
          assert.isFalse((yield* updates.download).completed);
          assert.equal(harness.downloadCount(), 4);
          yield* wake("1.2.6");
          assert.equal(harness.downloadCount(), 5);
        }),
      ).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(TestClock.layer()));
  });

  it.effect("retries an interrupted transfer after a day without installing", () => {
    const version = "1.2.4";
    const harness = makeHarness({
      platform: "win32",
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.suspend(() =>
        harness.downloadCount() === 1
          ? Effect.never
          : Effect.sync(() => harness.emit("update-downloaded", { version })),
      ),
    });
    const startup = Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* TestClock.adjust("15 seconds");
      return updates;
    });
    return Effect.gen(function* () {
      yield* Effect.scoped(startup).pipe(Effect.provide(harness.layer));
      assert.equal(harness.downloadCount(), 1);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* startup;
          assert.equal(harness.downloadCount(), 1);
          yield* TestClock.adjust("24 hours");
          assert.equal(harness.downloadCount(), 2);
          assert.equal((yield* updates.getState).downloadedVersion, version);
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(TestClock.layer()));
  });

  it.effect("keeps an offered update and retries once when a poll fails", () => {
    let online = true;
    const harness = makeHarness({
      checkForUpdates: Effect.suspend(() =>
        online
          ? Effect.void
          : Effect.fail(
              new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
                channel: null,
                cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
              }),
            ),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", {
          version: "1.2.4",
          releaseNotes: "## What's changed\n- fix: queued update",
        });
        yield* flushCallbacks;

        online = false;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.4");
        assert.isNull(state.message);
        assert.lengthOf(state.releaseNotes, 1);

        online = true;
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 2);
        assert.equal(harness.downloadCount(), 1);
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 2);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    { action: "download", offer: "update-available", found: "1.2.5", accepted: true },
    { action: "install", offer: "update-downloaded", found: "1.2.5", accepted: false },
  ] as const)(
    "a $action waiting out a refresh check acts on what it found ($found)",
    ({ action, offer, found, accepted }) =>
      Effect.gen(function* () {
        const checkStarted = yield* Deferred.make<void>();
        const releaseCheck = yield* Deferred.make<void>();
        const harness = makeHarness({
          checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCheck)),
            // electron-updater emits the check's outcome before its promise resolves.
            Effect.andThen(
              Effect.sync(() => {
                if (found !== null) harness.emit("update-available", { version: found });
              }),
            ),
          ),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            harness.emit(offer, { version: "1.2.4" });
            yield* flushCallbacks;

            const checkFiber = yield* updates.check("poll").pipe(Effect.forkScoped);
            yield* Deferred.await(checkStarted);
            const actionFiber = yield* updates[action].pipe(Effect.forkScoped);
            yield* flushCallbacks;

            yield* Deferred.succeed(releaseCheck, undefined);
            assert.isTrue((yield* Fiber.join(checkFiber)).checked);
            assert.equal((yield* Fiber.join(actionFiber)).accepted, accepted);
            const state = yield* updates.getState;
            assert.equal(state.availableVersion, found ?? "1.2.4");
            if (action === "download") assert.equal(state.status, "downloading");
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }),
  );

  it.effect("checks again after a malformed download without discarding a later installer", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.5" })),
    });
    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-available", { version: "1.2.4" }));
      yield* updates.download;
      assert.equal((yield* updates.getState).status, "downloading");
      yield* nextPublishedState(() => harness.emit("update-downloaded", {}));
      assert.equal((yield* updates.getState).errorContext, "download");
      assert.isTrue((yield* updates.check("manual")).checked);
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.5" }));
      harness.emit("update-downloaded", {});
      yield* flushCallbacks;
      assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("preserves a queued installer after a background updater error", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        harness.emit("error", new Error("background updater failure"));
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "error");
        assert.equal(state.downloadedVersion, "1.2.4");
        assert.isNull(state.errorContext);

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.isNull(result.state.message);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("logs the redacted cause of a rejected update check", () => {
    const cause = Object.assign(
      new Error("request failed for https://user:secret@example.com/update?token=secret"),
      { code: "ERR_UPDATER_LATEST_VERSION_NOT_FOUND" },
    );
    const updaterError = new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
      channel: null,
      cause,
    });
    const harness = makeHarness({ checkForUpdates: Effect.fail(updaterError) });
    const loggedAnnotations: Array<Record<string, unknown>> = [];
    const logger = Logger.make(({ fiber }) => {
      const annotations = fiber.getRef(References.CurrentLogAnnotations);
      if (annotations.errorTag === "ElectronUpdaterCheckForUpdatesError") {
        loggedAnnotations.push(annotations);
      }
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* updates.check("manual");

        const state = yield* updates.getState;
        const loggedAnnotation = loggedAnnotations.at(-1);
        assert.isDefined(loggedAnnotation);
        assert.equal(loggedAnnotation.errorTag, "ElectronUpdaterCheckForUpdatesError");
        assert.isNull(loggedAnnotation.channel);
        assert.equal(
          loggedAnnotation.cause,
          "Error [ERR_UPDATER_LATEST_VERSION_NOT_FOUND]: request failed for [redacted URL]",
        );
        assert.notProperty(loggedAnnotation, "error");
        assert.notInclude(Object.values(loggedAnnotation).map(String).join(" "), "secret");
        assert.equal(state.message, "Check your internet connection or try again later.");
        assert.notInclude(state.message ?? "", "secret");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          harness.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  });

  it.effect("downloads the newest release published since the last check", () => {
    // electron-updater downloads the release its last checkForUpdates found.
    let published = "1.2.4";
    let lastChecked: string | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => {
        lastChecked = published;
        harness.emit("update-available", { version: published });
      }),
      downloadUpdate: Effect.sync(() => {
        harness.emit("update-downloaded", { version: lastChecked });
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");

        published = "1.2.5";
        const result = yield* updates.download;
        yield* flushCallbacks;
        assert.isTrue(result.completed);
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
        const checks = harness.checkCount();
        yield* TestClock.adjust("5 seconds");
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(harness.checkCount(), checks);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("installs the retained download when a stale feed offers an older release", () => {
    let published: string | null = "1.2.5";
    let installedVersion: string | null | undefined;
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: published })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
      quitAndInstall: Effect.sync(() => {
        installedVersion = harness.sentStates.at(-1)?.downloadedVersion;
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("poll");
        yield* updates.download;
        yield* flushCallbacks;

        published = "1.2.4";
        yield* TestClock.adjust("2 minutes");
        const checks = harness.checkCount();
        const result = yield* updates.installPrepared("1.2.5");
        assert.isTrue(result.accepted);
        assert.equal(harness.downloadCount(), 1);
        assert.equal(harness.checkCount(), checks);
        assert.equal(installedVersion, "1.2.5");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("requires fresh confirmation when cache recovery downloads another release", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.5" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.5" })),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() =>
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" }),
        );
        harness.deletedFiles.add("/cache/update");
        const result = yield* updates.installPrepared("1.2.4");
        assert.equal(result.state.downloadedVersion, "1.2.5");
        assert.isFalse(result.accepted);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isTrue((yield* updates.installPrepared("1.2.5")).accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("an install whose archive is gone waits out a running check and downloads again", () =>
    Effect.gen(function* () {
      const checkStarted = yield* Deferred.make<void>();
      const releaseCheck = yield* Deferred.make<void>();
      const harness = makeHarness({
        checkForUpdates: Deferred.succeed(checkStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseCheck)),
          Effect.andThen(Effect.sync(() => harness.emit("update-available", { version: "1.2.4" }))),
        ),
        downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* nextPublishedState(() =>
            harness.emit("update-downloaded", {
              version: "1.2.4",
              downloadedFile: "/cache/update",
            }),
          );
          harness.deletedFiles.add("/cache/update");

          const check = yield* updates.check("poll").pipe(Effect.forkScoped);
          yield* Deferred.await(checkStarted);
          const install = yield* updates.install.pipe(Effect.forkScoped);
          yield* flushCallbacks;
          yield* Deferred.succeed(releaseCheck, undefined);
          yield* Fiber.join(check);

          assert.isTrue((yield* Fiber.join(install)).accepted);
          assert.equal(harness.downloadCount(), 1);
          assert.equal(harness.quitAndInstalls(), 1);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("restores download state and permits retry after interruption", () =>
    Effect.gen(function* () {
      const actionStarted = yield* Deferred.make<void>();
      let disableDifferentialCalls = 0;
      const harness = makeHarness({
        setDisableDifferentialDownload: Effect.suspend(() => {
          disableDifferentialCalls += 1;
          if (disableDifferentialCalls === 1) {
            return Effect.void;
          }
          if (disableDifferentialCalls === 2) {
            return Deferred.succeed(actionStarted, undefined).pipe(Effect.andThen(Effect.never));
          }
          return Effect.void;
        }),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;

          const downloadFiber = yield* updates.download.pipe(Effect.forkScoped);
          yield* Deferred.await(actionStarted);
          yield* Fiber.interrupt(downloadFiber);

          const interruptedState = yield* updates.getState;
          assert.equal(interruptedState.status, "available");
          assert.isNull(interruptedState.message);

          harness.emit("download-progress", { percent: 45 });
          yield* flushCallbacks;
          assert.deepEqual(yield* updates.getState, interruptedState);

          const retry = yield* updates.download;
          assert.isTrue(retry.accepted);
          assert.isTrue(retry.completed);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("marks the backend stop for an install as an update restart", () => {
    let markersAtStop: ReadonlyArray<string> = [];
    let inProgressAtStop: string | undefined;
    const harness = makeHarness({
      stopBackend: Effect.sync(() => {
        markersAtStop = [...harness.updateRestartMarkers];
        inProgressAtStop = harness.updateInProgressMarker();
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000);
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        assert.isTrue((yield* updates.install).accepted);
        assert.deepEqual(markersAtStop, [
          environment.path.join(environment.baseDir, "runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE),
        ]);
        // SSH launchers wait on this until the replacement backend publishes its runtime.
        assert.deepEqual(JSON.parse(inProgressAtStop ?? "null"), {
          startedAt: 1_000,
          expiresAt: 61_000,
        });
        assert.isDefined(harness.updateInProgressMarker());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect(
    "checkpoints active meeting capture before updater install even when the tail cannot upload",
    () => {
      const events: string[] = [];
      const preparing = Promise.withResolvers<void>();
      const flushExpired = Promise.withResolvers<void>();
      const harness = makeHarness({
        stopBackend: Effect.sync(() => {
          events.push("backend stop");
        }),
        quitAndInstall: Effect.sync(() => {
          events.push("install");
          preparing.resolve();
        }),
      });
      return Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              setQuitConfirmation({
                confirm: () => null,
                hold: () => null,
                prepareForcedQuit: async (source) => {
                  assert.equal(source, "update");
                  events.push("checkpoint");
                  preparing.resolve();
                  await flushExpired.promise;
                },
              }),
            ),
            (release) => Effect.sync(release),
          );
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          const install = yield* Effect.forkScoped(updates.install);
          yield* Effect.promise(() => preparing.promise);
          assert.deepEqual(events, ["checkpoint"]);
          flushExpired.resolve();
          assert.isTrue((yield* Fiber.join(install)).accepted);
          assert.deepEqual(events, ["checkpoint", "backend stop", "install"]);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("starts the installer when recording, marker and backend cleanup stall", () => {
    const writing = Promise.withResolvers<void>();
    const preparing = Promise.withResolvers<void>();
    const preparation = Promise.withResolvers<void>();
    const events: string[] = [];
    const harness = makeHarness({
      beforeWriteInstallRecord: Effect.sync(() => writing.resolve()).pipe(
        Effect.andThen(Effect.never),
      ),
      stopBackend: Effect.sync(() => events.push("backend stop")).pipe(
        Effect.andThen(Effect.never),
      ),
      quitAndInstall: Effect.sync(() => {
        events.push("install");
      }),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            setQuitConfirmation({
              confirm: () => null,
              hold: () => null,
              prepareForcedQuit: () => {
                preparing.resolve();
                return preparation.promise;
              },
            }),
          ),
          (release) => Effect.sync(release),
        );
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        const install = yield* Effect.forkScoped(updates.install);
        yield* Effect.promise(() => writing.promise);
        let preparationStarted = false;
        void preparing.promise.then(() => {
          preparationStarted = true;
        });
        yield* TestClock.adjust("5 seconds");
        assert.isTrue(preparationStarted);
        yield* TestClock.adjust("20 seconds");
        assert.deepEqual(events, ["backend stop"]);
        yield* TestClock.adjust("10 seconds");
        assert.deepEqual(events, ["backend stop", "install"]);
        assert.isTrue((yield* Fiber.join(install)).accepted);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("releases meeting preparation when the installer handoff never returns", () => {
    const installing = Promise.withResolvers<void>();
    let cancellations = 0;
    const harness = makeHarness({
      quitAndInstall: Effect.sync(() => installing.resolve()).pipe(Effect.andThen(Effect.never)),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            setQuitConfirmation({
              confirm: () => null,
              hold: () => null,
              cancelForcedQuit: async () => {
                cancellations++;
              },
            }),
          ),
          (release) => Effect.sync(release),
        );
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        const install = yield* Effect.forkScoped(updates.install);
        yield* Effect.promise(() => installing.promise);
        yield* TestClock.adjust("10 seconds");
        assert.equal(cancellations, 1);
        assert.equal((yield* Fiber.join(install)).state.errorContext, "install");
        assert.isFalse(yield* updates.isInstallActive);
      }),
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect("flags an install that did not apply and keeps the flag through checks", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).notAppliedVersion, "1.2.4");
        assert.isDefined(harness.previousInstallRecord());

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.notAppliedVersion, "1.2.4");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.downloadCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // regression: #52086 a launch while the Windows installer was still running flagged a failure
  it.effect("waits for a recent install to finish before flagging it as not applied", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      installRecord: JSON.stringify({
        fromVersion: "1.2.3",
        targetVersion: "1.2.4",
        startedAt: 1_000,
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(31_000);
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isUndefined((yield* updates.getState).notAppliedVersion);
        assert.isDefined(harness.previousInstallRecord());

        yield* TestClock.adjust("5 minutes");
        assert.equal((yield* updates.getState).notAppliedVersion, "1.2.4");
        assert.equal(harness.downloadCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  // regression: #19291 an install that did apply was still flagged as not applied
  it.effect("does not flag an install that applied", () => {
    const harness = makeHarness({
      installRecord: JSON.stringify({ fromVersion: "1.2.2", targetVersion: "1.2.3" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.isUndefined((yield* updates.getState).notAppliedVersion);
        assert.isUndefined(harness.previousInstallRecord());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("restores running backends and clears markers when an install is interrupted", () =>
    Effect.gen(function* () {
      const stopping = yield* Deferred.make<void>();
      const harness = makeHarness({
        stopBackend: Deferred.succeed(stopping, undefined).pipe(Effect.andThen(Effect.never)),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const pool = yield* DesktopBackendPool.DesktopBackendPool;
          const primary = yield* pool.primary;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;

          const installFiber = yield* updates.install.pipe(Effect.forkScoped);
          yield* Deferred.await(stopping);
          assert.isFalse((yield* primary.snapshot).desiredRunning);
          assert.equal(harness.updateRestartMarkers.size, 1);
          assert.isDefined(harness.updateInProgressMarker());

          yield* Fiber.interrupt(installFiber);
          assert.isTrue(harness.sentStates.at(-1)?.installRecovered);
          assert.isTrue((yield* primary.snapshot).desiredRunning);
          assert.isFalse(yield* updates.isActionActive);
          assert.equal(harness.updateRestartMarkers.size, 0);
          assert.isUndefined(harness.updateInProgressMarker());
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("keeps workspace apps open when Restart is cancelled", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      using _watched = vi.spyOn(Editors, "hasWatchedEditorWindows").mockReturnValue(true);
      using _guests = vi.spyOn(Guests, "hasWorkspaceGuests").mockReturnValue(true);
      using close = vi.spyOn(Guests, "closeWorkspaceGuests").mockResolvedValue(true);
      using prompt = vi.spyOn(Editors, "confirmUnsavedEditorsQuit").mockResolvedValue(false);
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      assert.isFalse((yield* updates.install).accepted);
      assert.lengthOf(prompt.mock.calls, 1);
      assert.lengthOf(close.mock.calls, 0);
      assert.isEmpty(harness.installSteps);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("leaves the backend running when a guest vetoes Restart", () => {
    const stop = vi.fn<() => void>();
    const harness = makeHarness({ stopBackend: Effect.sync(stop) });
    return Effect.gen(function* () {
      using _watched = vi.spyOn(Editors, "hasWatchedEditorWindows").mockReturnValue(true);
      const discard = vi.fn<() => void>();
      using prompt = vi
        .spyOn(Editors, "confirmUnsavedEditorsQuit")
        .mockImplementation((_, defer) => {
          defer?.(discard);
          return Promise.resolve(true);
        });
      using withdrawn = vi.spyOn(Editors, "withdrawQuit");
      using _guests = vi.spyOn(Guests, "hasWorkspaceGuests").mockReturnValue(true);
      using _veto = vi.spyOn(Guests, "closeWorkspaceGuests").mockResolvedValue(false);
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      assert.isFalse((yield* updates.install).accepted);
      assert.lengthOf(stop.mock.calls, 0);
      assert.lengthOf(prompt.mock.calls, 1);
      assert.lengthOf(withdrawn.mock.calls, 1);
      assert.lengthOf(discard.mock.calls, 0);
      assert.equal(harness.installRecords.size, 0);
      assert.isNull((yield* updates.getState).errorContext);
      assert.equal(harness.quitAndInstalls(), 0);
      assert.isFalse(yield* updates.isActionActive);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("leaves an ordinary quit in control if it starts during staging", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      const harness = makeHarness({
        prepareInstall: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(ready)),
        ),
      });
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const state = yield* DesktopState.DesktopState;
        yield* updates.configure;
        yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
        const install = yield* updates.install.pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Ref.set(state.quitting, true);
        yield* Deferred.succeed(ready, undefined);
        assert.isFalse((yield* Fiber.join(install)).accepted);
        assert.isTrue(yield* Ref.get(state.quitting));
        assert.isEmpty(harness.installSteps);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    }),
  );

  it.effect("never stops the backend when Squirrel rejects the archive", () => {
    const stop = vi.fn<() => void>();
    const harness = makeHarness({
      stopBackend: Effect.sync(stop),
      prepareInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("Squirrel rejected the archive"),
        }),
      ),
    });
    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      assert.equal((yield* updates.install).state.errorContext, "install");
      assert.lengthOf(stop.mock.calls, 0);
      assert.isEmpty(harness.installSteps);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("waits for backend stop to finish before recovering a forwarded installer error", () =>
    Effect.gen(function* () {
      const stopping = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const harness = makeHarness({
        stopBackend: Deferred.succeed(stopping, undefined).pipe(
          Effect.andThen(Deferred.await(stopped)),
        ),
      });
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
        const installing = yield* updates.install.pipe(Effect.forkChild);
        yield* Deferred.await(stopping);
        harness.emit("error", new Error("Installer failed"));
        assert.notInclude(harness.installSteps, "startBackend");
        yield* Deferred.succeed(stopped, undefined);
        yield* Fiber.join(installing);
        assert.deepEqual(harness.installSteps, ["closeSshTunnels", "startBackend"]);
        assert.equal((yield* updates.getState).errorContext, "install");
        assert.isUndefined(harness.updateInProgressMarker());
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    }),
  );

  it.effect("reports an installer error from a cancelled editor prompt on the next click", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      using _watched = vi.spyOn(Editors, "hasWatchedEditorWindows").mockReturnValue(true);
      using prompt = vi.spyOn(Editors, "confirmUnsavedEditorsQuit").mockImplementation(() => {
        harness.emit("error", new Error("Installer failed during confirmation"));
        return Promise.resolve(false);
      });
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      assert.isFalse((yield* updates.install).accepted);
      assert.isNull((yield* updates.getState).errorContext);
      assert.equal((yield* updates.install).state.errorContext, "install");
      assert.lengthOf(prompt.mock.calls, 1);
      assert.equal(harness.quitAndInstalls(), 0);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect.each(["darwin", "win32", "linux"] as const)(
    "allows a slow %s quit but restores the window and servers if it never exits",
    (platform) => {
      const harness = makeHarness({ platform, packageType: "deb", dpkgSearchFinds: true });
      return Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const state = yield* DesktopState.DesktopState;
        const restore = vi.fn<() => void>();
        yield* updates.configure;
        yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
        assert.isTrue((yield* updates.install).accepted);
        state.quit.phase = "allowed";
        yield* Ref.set(state.restoreAfterUpdateQuit, Effect.sync(restore));
        yield* TestClock.adjust("59 seconds");
        assert.notInclude(harness.installSteps, "startBackend");
        assert.lengthOf(restore.mock.calls, 0);
        assert.isTrue(yield* Ref.get(state.quitting));
        yield* TestClock.adjust("1 second");
        assert.include(harness.installSteps, "startBackend");
        assert.lengthOf(restore.mock.calls, 1);
        assert.isFalse(yield* Ref.get(state.quitting));
        assert.isFalse(yield* updates.isActionActive);
        assert.isTrue((yield* updates.getState).canRetry);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    },
  );

  it.effect("starts a fresh quit deadline after a two-minute confirmation", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      const state = yield* DesktopState.DesktopState;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      yield* updates.install;
      state.quit.phase = "checking";
      yield* TestClock.adjust("2 minutes");
      assert.notInclude(harness.installSteps, "startBackend");
      state.quit.phase = "waiting";
      yield* TestClock.adjust("10 seconds");
      state.quit.phase = "allowed";
      yield* TestClock.adjust("59 seconds");
      assert.notInclude(harness.installSteps, "startBackend");
      yield* TestClock.adjust("1 second");
      assert.include(harness.installSteps, "startBackend");
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("recovers a blocked quit and offers Restart again", () => {
    const shown = Promise.withResolvers<Electron.MessageBoxOptions>();
    const harness = makeHarness({ onDialog: shown.resolve });
    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
      yield* updates.install;
      yield* TestClock.adjust("8 seconds");
      assert.include(harness.installSteps, "startBackend");
      assert.isFalse(yield* updates.isActionActive);
      assert.isTrue((yield* updates.getState).canRetry);
      const dialog = yield* Effect.promise(() => shown.promise);
      assert.include(dialog.message, "Desktop stayed open");
      assert.include(dialog.buttons ?? [], "Try again");
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  // regression: #20103 Squirrel.Mac renamed the app on a channel switch and could not relaunch it
  it.effect("keeps the installed macOS app name when installing an update", () => {
    const harness = makeHarness({
      resourcesPath: "/Applications/Agent-Native (Alpha).app/Contents/Resources",
    });
    const statePath = `/tmp/t3-desktop-updates-home-${process.pid}/Library/Caches/com.agentnative.app.ShipIt/ShipItState.plist`;
    const staged = {
      targetBundleURL: "file:///Applications/Agent-Native%20(Alpha).app/",
      launchAfterInstallation: false,
    };
    const otherState = statePath.replace("com.agentnative.app", "com.t3tools.t3code");
    const contents = JSON.stringify({ ...staged, useUpdateBundleName: true });
    harness.files.set(statePath, contents);
    harness.files.set(otherState, contents);

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* updates.install;
        assert.equal(harness.quitAndInstalls(), 1);
        assert.equal(harness.files.get(otherState), contents);
        assert.isFalse(harness.files.has(`${statePath}.t3.tmp`));
        assert.deepEqual(JSON.parse(harness.files.get(statePath) ?? ""), {
          ...staged,
          useUpdateBundleName: false,
        });
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    ["darwin", "invalid JSON"],
    ["darwin", '{"targetBundleURL":"file:///Applications/Other.app/","useUpdateBundleName":true}'],
    [
      "win32",
      '{"targetBundleURL":"file:///Applications/Agent-Native.app/","useUpdateBundleName":true}',
    ],
  ] as const)(
    "leaves unrelated or unreadable installer state intact on %s (%s)",
    ([platform, contents]) => {
      const harness = makeHarness({
        platform,
        resourcesPath: "/Applications/Agent-Native.app/Contents/Resources",
      });
      const statePath = `/tmp/t3-desktop-updates-home-${process.pid}/Library/Caches/com.agentnative.app.ShipIt/ShipItState.plist`;
      harness.files.set(statePath, contents);
      return Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* nextPublishedState(() => harness.emit("update-downloaded", { version: "1.2.4" }));
        yield* updates.install;
        assert.equal(harness.quitAndInstalls(), 1);
        assert.equal(harness.files.get(statePath), contents);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    },
  );

  it.effect("keeps windows and restarts backends when quitAndInstall fails", () => {
    const harness = makeHarness({
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("installer refused"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const desktopState = yield* DesktopState.DesktopState;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.isTrue(result.state.canRetry);
        assert.isTrue(result.accepted);
        assert.equal(
          result.state.message,
          "Desktop couldn’t install the update. Please try again. Error: installer refused",
        );
        assert.isFalse(yield* Ref.get(desktopState.quitting));
        assert.deepEqual(harness.installSteps, [
          "closeSshTunnels",
          "quitAndInstall",
          "startBackend",
        ]);
        assert.equal(harness.updateRestartMarkers.size, 0);
        assert.isUndefined(harness.updateInProgressMarker());
        assert.deepEqual(
          [...harness.installRecords.values()].map((record) => JSON.parse(record)),
          [{ fromVersion: "1.2.3", targetVersion: "1.2.4" }],
        );
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("restores only desired-running instances after an installer error event", () => {
    const starts: string[] = [];
    const stops: string[] = [];
    const makeInstance = (id: DesktopBackendPool.BackendInstanceId, initiallyRunning: boolean) => {
      let desiredRunning = initiallyRunning;
      return {
        id,
        label: Effect.succeed(id),
        currentConfig: Effect.succeedNone,
        start: Effect.sync(() => {
          starts.push(id);
          desiredRunning = true;
        }),
        stop: () =>
          Effect.sync(() => {
            stops.push(id);
            desiredRunning = false;
          }),
        snapshot: Effect.sync(() => ({
          desiredRunning,
          ready: false,
          activePid: Option.none(),
          restartAttempt: 0,
          restartScheduled: false,
        })),
        waitForReady: () => Effect.succeed(true),
      } satisfies DesktopBackendPool.DesktopBackendInstance;
    };
    const primary = makeInstance(DesktopBackendPool.PRIMARY_INSTANCE_ID, false);
    const wsl = makeInstance(DesktopBackendPool.BackendInstanceId("wsl:default"), true);
    const harness = makeHarness({ backendInstances: [primary, wsl] });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        yield* updates.install;
        assert.sameMembers(stops, [primary.id, wsl.id]);
        assert.isFalse((yield* wsl.snapshot).desiredRunning);
        const { changes } = yield* updates.subscribe;
        const recovered = yield* Stream.runHead(changes).pipe(Effect.forkChild);
        yield* flushCallbacks;
        harness.emit(
          "error",
          new Error("native installer refused https://example.invalid/install\nprivate details"),
        );
        const failed = Option.getOrThrow(yield* Fiber.join(recovered));
        assert.equal(failed.errorContext, "install");
        assert.equal(
          failed.message,
          "Desktop couldn’t install the update. Please try again. Error: native installer refused [redacted URL]",
        );

        assert.deepEqual(starts, [wsl.id]);
        assert.isFalse((yield* primary.snapshot).desiredRunning);
        assert.isTrue((yield* wsl.snapshot).desiredRunning);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("persists channel changes through the settings service", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const state = yield* updates.setChannel("nightly");
        const persistedSettings = yield* settings.get;

        assert.equal(state.channel, "nightly");
        assert.equal(persistedSettings.updateChannel, "nightly");
        assert.equal(persistedSettings.updateChannelConfiguredByUser, true);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers older releases only to checks that leave the running build's track", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const before = harness.checkAllowedDowngrade.length;
        yield* updates.setChannel("nightly");
        yield* updates.setChannel("latest");
        yield* updates.check("remote-update", { allowDowngrade: true });

        // Back on its own Stable track the build never needs an older release.
        assert.deepEqual(harness.checkAllowedDowngrade.slice(before), [true, false, true]);
        assert.isFalse(harness.allowDowngrade());
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers nothing below a track switch's checked release", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      beforeSetUpdateChannel: Effect.void,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("latest", { minimumVersion: "1.2.3" });

        harness.emit("update-available", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).availableVersion);
        harness.emit("update-downloaded", { version: "1.2.2" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).downloadedVersion);

        harness.emit("update-available", { version: "1.2.3" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.3");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps a track switch's older release offered through later polls", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261027.1",
      alwaysOn: false,
      beforeSetUpdateChannel: Effect.void,
      // The updater offers an older release only while downgrades are allowed.
      checkForUpdates: Effect.sync(() => {
        if (harness.allowDowngrade()) harness.emit("update-available", { version: "1.2.3" });
        else harness.emit("update-not-available");
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        yield* updates.setChannel("latest", { minimumVersion: "1.2.3" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "1.2.3");

        const checks = harness.checkCount();
        yield* TestClock.adjust("15 minutes");
        assert.equal(harness.checkCount(), checks + 1);
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.3");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps a saved Nightly track across a restart without crossing on its own", () => {
    // A Stable build whose switch to Nightly was refused before the app quit; its floor is gone.
    const harness = makeHarness({ savedChannel: "nightly" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("startup");
        const state = yield* nextPublishedState(() =>
          harness.emit("update-available", { version: "1.2.4-nightly.20261027.1" }),
        );
        assert.equal(state.channel, "nightly");
        assert.isNull(state.availableVersion);
        assert.equal(state.status, "error");
        assert.equal(state.errorContext, "check");
        assert.isTrue(state.canRetry);
        assert.deepEqual(state.trackMismatch, { buildChannel: "latest" });
        assert.deepEqual(harness.checkAllowedDowngrade, [false]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("describeUpdateErrorCause", () => {
  it("removes URLs, credentials, response bodies, and headers from summaries", () => {
    const messages = [
      "Cannot download https://user:url-secret@example.com/update?token=query-secret, status 403",
      "Request failed: Bearer bearer-secret",
      "Request failed: Basic basic-secret",
      "Request failed: Authorization: Bearer header-secret",
      "Request failed: Cookie=session-secret",
      "Request failed: api_key=\"key-secret\" password='password-secret' access_token=token-secret",
      '404 Not Found\n{"body":"body-secret"}\nHeaders: cookie=header-secret',
      "Request failed\rHeaders: cookie=header-secret",
    ];

    for (const message of messages) {
      const summary = DesktopUpdates.describeUpdateErrorCause(new Error(message));
      assert.include(summary, "Error:");
      assert.notInclude(summary, "secret");
      assert.notInclude(summary, "https://");
      assert.notInclude(summary, "Headers:");
    }
    assert.equal(
      DesktopUpdates.describeUpdateErrorCause("404 Not Found\nbody-secret"),
      "404 Not Found",
    );
  });
});

describe("DesktopUpdates under a managed policy", () => {
  const message = "Example Corp manages Agent-Native updates.";
  const managed = (
    policy: Partial<DesktopUpdatePolicy.UpdatePolicy>,
  ): DesktopUpdatePolicy.UpdatePolicy => ({
    ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
    message,
    ...policy,
  });

  it.effect("never checks when updates are off", () => {
    const harness = makeHarness({ policy: managed({ mode: "off" }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const state = yield* updates.getState;
        assert.equal(state.status, "disabled");
        assert.equal(state.message, message);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.deepEqual(yield* updates.disabledReason, Option.some(message));
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.listenerCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("updates from the administrator's feed", () => {
    const harness = makeHarness({
      // Any user can set the mock flag; it must not redirect a managed feed.
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "true" },
      policy: managed({ feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.getState).status, "idle");
        assert.deepEqual(harness.feedUrls(), [
          { provider: "generic", url: "https://updates.example.com/t3code" },
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses the nightly channel without nightly", () => {
    const harness = makeHarness({ policy: managed({ allowNightly: false }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates.setChannel("nightly").pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelManagedError");
        assert.equal((yield* updates.getState).channel, "latest");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("holds a nightly install until its user switches to stable", () => {
    const harness = makeHarness({
      appVersion: "1.2.3-nightly.20261028.1",
      // A managed app ignores the mock feed, so give it a real one.
      policy: managed({ allowNightly: false, feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const held = yield* updates.getState;
        assert.equal(held.channel, "nightly");
        assert.equal(held.status, "disabled");
        assert.include(held.message ?? "", message);
        assert.isTrue(held.channelBlockedByPolicy);
        assert.isTrue((yield* encodeUpdateState(held)).channelBlockedByPolicy);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.equal(harness.checkCount(), 0);

        const stable = yield* updates.setChannel("latest");
        assert.equal(stable.channel, "latest");
        assert.isTrue(stable.enabled);
        assert.isUndefined(stable.channelBlockedByPolicy);
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("Windows update verification safety", () => {
  const unsignedAppUpdateYml = [
    "owner: BuilderIO",
    "repo: agent-native-desktop-releases",
    "provider: github",
    "releaseType: release",
    "updaterCacheDirName: t3code-updater",
    "",
  ].join("\n");

  const signedListAppUpdateYml = `${unsignedAppUpdateYml}publisherName:\n  - 'CN=Builder.io, Inc.'\n`;
  const signedScalarAppUpdateYml = `${unsignedAppUpdateYml}publisherName: CN=Builder.io, Inc.\n`;

  it("detects publisherName in YAML list, inline list, and scalar forms only when non-empty", () => {
    assert.isFalse(DesktopUpdates.hasWindowsPublisherName(unsignedAppUpdateYml));
    assert.isFalse(
      DesktopUpdates.hasWindowsPublisherName(`${unsignedAppUpdateYml}publisherName: []\n`),
    );
    assert.isFalse(
      DesktopUpdates.hasWindowsPublisherName(`${unsignedAppUpdateYml}publisherName: null\n`),
    );
    assert.isFalse(
      DesktopUpdates.hasWindowsPublisherName(`${unsignedAppUpdateYml}publisherName:\n  - ''\n`),
    );
    assert.isTrue(DesktopUpdates.hasWindowsPublisherName(signedListAppUpdateYml));
    assert.isTrue(DesktopUpdates.hasWindowsPublisherName(signedScalarAppUpdateYml));
    assert.isTrue(
      DesktopUpdates.hasWindowsPublisherName(
        `${unsignedAppUpdateYml}publisherName: ['CN=Builder.io, Inc.']\n`,
      ),
    );
  });

  it.effect(
    "disables Windows updates including manual checks when app-update.yml is absent",
    () => {
      const harness = makeHarness({
        platform: "win32",
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const state = yield* updates.getState;
          assert.isFalse(state.enabled);
          assert.equal(state.status, "disabled");
          assert.equal(
            state.message,
            "Automatic updates are not available because no update feed is configured.",
          );
          assert.isFalse((yield* updates.check("manual")).checked);
          assert.equal(harness.checkCount(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "enables user-confirmed checks and downloads on unsigned Windows without silent download, quit install, or idle auto-apply",
    () => {
      const harness = makeHarness({
        platform: "win32",
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
        appUpdateYml: unsignedAppUpdateYml,
        idleSeconds: 600,
        pauseBackends: Effect.succeed(true),
        checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
        downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          const configured = yield* updates.getState;
          assert.isTrue(configured.enabled);
          assert.equal(configured.status, "idle");
          assert.deepEqual(harness.autoDownloadValues(), [false]);
          assert.deepEqual(harness.autoInstallOnAppQuitValues(), [false]);

          const checkResult = yield* updates.check("manual");
          yield* flushCallbacks;
          assert.isTrue(checkResult.checked);
          assert.equal((yield* updates.getState).status, "available");
          assert.equal((yield* updates.getState).availableVersion, "1.2.4");
          assert.equal(harness.downloadCount(), 0);

          const downloadResult = yield* updates.download;
          yield* flushCallbacks;
          assert.isTrue(downloadResult.accepted);
          assert.isTrue(downloadResult.completed);
          assert.equal((yield* updates.getState).status, "downloaded");

          // Idle auto-apply must never silently execute an unsigned Windows update.
          yield* TestClock.adjust("5 minutes");
          assert.equal(harness.quitAndInstalls(), 0);

          // Explicit user confirmation installs visibly (isSilent: false).
          const installResult = yield* updates.installPrepared("1.2.4");
          assert.isTrue(installResult.accepted);
          assert.equal(harness.quitAndInstalls(), 1);
          assert.deepEqual(harness.quitAndInstallOptions(), [
            { isSilent: false, isForceRunAfter: true },
          ]);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect.each([
    { label: "YAML list publisherName", appUpdateYml: signedListAppUpdateYml },
    { label: "scalar publisherName", appUpdateYml: signedScalarAppUpdateYml },
  ])(
    "retains full silent auto-update when Windows app-update.yml has $label",
    ({ appUpdateYml }) => {
      const harness = makeHarness({
        platform: "win32",
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
        appUpdateYml,
        idleSeconds: 600,
        pauseBackends: Effect.succeed(true),
        checkForUpdates: Effect.sync(() => harness.emit("update-not-available")),
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          assert.deepEqual(harness.autoDownloadValues(), [true]);
          assert.deepEqual(harness.autoInstallOnAppQuitValues(), [true]);

          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          yield* TestClock.adjust("1 minute");
          assert.equal(harness.quitAndInstalls(), 1);
          assert.deepEqual(harness.quitAndInstallOptions(), [
            { isSilent: true, isForceRunAfter: true },
          ]);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );
});
