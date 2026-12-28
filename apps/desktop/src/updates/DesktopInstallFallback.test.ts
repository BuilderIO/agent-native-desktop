import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { afterAll, beforeEach, vi } from "vite-plus/test";
import { MacUpdater } from "electron-updater";

import { trackLocalModWork } from "../electron/LocalModActivity.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

// MacUpdater loads Electron through require. Exercise the pinned implementation against a
// disposable native event emitter so a late download can never quit a real application.
const { native, restoreElectron } = vi.hoisted(() => {
  const { EventEmitter } = process.getBuiltinModule("node:events");
  const NodeModule = process.getBuiltinModule("node:module");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const autoUpdater = Object.assign(new EventEmitter(), { quitAndInstall: vi.fn<() => void>() });
  const stub = new NodeModule.Module(electronPath);
  stub.filename = electronPath;
  stub.loaded = true;
  stub.exports = { autoUpdater, app: { getVersion: () => "1.0.0", getName: () => "Test" } };
  const original = require.cache[electronPath];
  require.cache[electronPath] = stub;
  return {
    native: autoUpdater,
    restoreElectron: () => {
      if (require.cache[electronPath] !== stub) return;
      if (original) require.cache[electronPath] = original;
      else delete require.cache[electronPath];
    },
  };
});
afterAll(restoreElectron);
vi.mock("electron-updater", async (load) => {
  const lib = await load<typeof import("electron-updater")>();
  return {
    AppImageUpdater: lib.AppImageUpdater,
    DebUpdater: lib.DebUpdater,
    MacUpdater: lib.MacUpdater,
    get autoUpdater() {
      return updater;
    },
  };
});

let updater: MacUpdater;
beforeEach(() => {
  native.removeAllListeners();
  native.quitAndInstall.mockReset();
  updater = new MacUpdater();
  updater.logger = null;
});

const makeMacHarness = (checkForUpdates?: Effect.Effect<void>) =>
  makeHarness({
    platform: "darwin",
    ...(checkForUpdates ? { idleSeconds: 600, checkForUpdates } : {}),
    readyForAutomaticInstall: ElectronUpdater.make.readyForAutomaticInstall,
    pauseBackends: Effect.succeed(true),
    quitAndInstall: (options) =>
      ElectronUpdater.make
        .quitAndInstall(options)
        .pipe(Effect.provideService(HostProcess.Platform, "darwin")),
  });

const startInstall = (harness: ReturnType<typeof makeHarness>, ready = true) =>
  Effect.gen(function* () {
    if (ready) native.emit("update-downloaded");
    yield* ElectronUpdater.make.on("error", (error: Error) => harness.emit("error", error));
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.configure;
    harness.emit("update-downloaded", { version: "1.2.4" });
    yield* flushCallbacks;
    yield* updates.install;
    assert.equal(native.quitAndInstall.mock.calls.length, ready ? 1 : 0);
    return updates;
  });

it.effect(
  "ignores late native readiness after a failed handoff and allows a deliberate retry",
  () => {
    const harness = makeMacHarness();
    return Effect.gen(function* () {
      const updates = yield* startInstall(harness, false);
      native.emit("error", new Error("staging refused"));
      native.emit("update-downloaded");
      yield* flushCallbacks;
      assert.equal((yield* updates.getState).errorContext, "install");
      yield* TestClock.adjust("21 seconds");
      assert.equal(native.quitAndInstall.mock.calls.length, 0);
      yield* updates.install;
      assert.equal(native.quitAndInstall.mock.calls.length, 1);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  },
);

it.effect("withdraws a failed Mac stage before restart and allows a fresh download", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const adapter = yield* ElectronUpdater.ElectronUpdater;
    yield* adapter.on("error", (error: Error) => harness.emit("error", error));
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.configure;
    harness.emit("update-downloaded", { version: "1.2.4" });
    yield* flushCallbacks;
    harness.emit("error", new Error("unrelated feed error"));
    yield* flushCallbacks;
    assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
    const refusal = new Error("staging refused");
    native.emit("error", refusal);
    yield* flushCallbacks;
    const failed = yield* updates.getState;
    assert.isNull(failed.downloadedVersion);
    assert.equal(failed.status, "available");
    assert.equal(failed.availableVersion, "1.2.4");
    assert.equal(failed.errorContext, "download");
    assert.isTrue(failed.canRetry);
    assert.isFalse((yield* updates.install).accepted);
    assert.isEmpty(harness.installSteps);

    // A rejection before the proxy finishes is also forwarded by downloadUpdate.
    harness.emit("error", refusal);
    yield* flushCallbacks;
    assert.isTrue((yield* updates.download).accepted);
    harness.emit("update-downloaded", { version: "1.2.4" });
    native.emit("update-downloaded");
    yield* flushCallbacks;
    assert.isTrue((yield* updates.install).accepted);
    assert.equal(native.quitAndInstall.mock.calls.length, 1);
  }).pipe(
    Effect.scoped,
    Effect.provide(ElectronUpdater.layer),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Architecture, "arm64"),
    Effect.provide(harness.layer),
  );
});

it.effect("hands off once when native staging finishes during the wait", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    yield* startInstall(harness, false);
    yield* TestClock.adjust("15 seconds");
    assert.notInclude(harness.installSteps, "startBackend");
    native.emit("update-downloaded");
    yield* flushCallbacks;
    assert.equal(native.quitAndInstall.mock.calls.length, 1);
    native.emit("update-downloaded");
    yield* TestClock.adjust("20 seconds");
    assert.equal(native.quitAndInstall.mock.calls.length, 1);
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("resumes work if native staging never finishes and ignores a later download", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const updates = yield* startInstall(harness, false);
    const desktop = yield* DesktopState.DesktopState;
    yield* TestClock.adjust("21 seconds");
    assert.isFalse(yield* Ref.get(desktop.quitting));
    assert.equal((yield* updates.getState).errorContext, "install");
    assert.include(harness.installSteps, "startBackend");
    native.emit("update-downloaded");
    yield* flushCallbacks;
    assert.equal(native.quitAndInstall.mock.calls.length, 0);
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("cancels only the failed Mac handoff's fallback when the user retries", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const updates = yield* startInstall(harness);
    yield* TestClock.adjust("1 second");
    native.emit("error", new Error("installer refused"));
    yield* flushCallbacks;
    assert.equal((yield* updates.getState).errorContext, "install");
    yield* updates.install;
    yield* TestClock.adjust("2 seconds");
    assert.equal(native.quitAndInstall.mock.calls.length, 2);
    yield* TestClock.adjust("1 second");
    assert.equal(native.quitAndInstall.mock.calls.length, 3);
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("does not repeat the Mac install or restore work at 10 or 40 seconds into quit", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const updates = yield* startInstall(harness);
    const desktop = yield* DesktopState.DesktopState;
    desktop.quit.phase = "allowed";
    for (const interval of ["10 seconds", "30 seconds"] as const) {
      yield* TestClock.adjust(interval);
      assert.equal(native.quitAndInstall.mock.calls.length, 1);
      assert.notInclude(harness.installSteps, "startBackend");
      assert.isNull((yield* updates.getState).errorContext);
    }
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("ignores a Mac fallback error if the fallback itself started quitting", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const updates = yield* startInstall(harness);
    const desktop = yield* DesktopState.DesktopState;
    native.quitAndInstall.mockImplementationOnce(() => {
      desktop.quit.phase = "allowed";
      throw new Error("quit already started");
    });
    yield* TestClock.adjust("10 seconds");
    assert.equal(native.quitAndInstall.mock.calls.length, 2);
    assert.isNull((yield* updates.getState).errorContext);
    assert.notInclude(harness.installSteps, "startBackend");
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("restores the session when the Mac fallback throws", () => {
  const harness = makeMacHarness();
  return Effect.gen(function* () {
    const updates = yield* startInstall(harness);
    const desktop = yield* DesktopState.DesktopState;
    native.quitAndInstall.mockImplementationOnce(() => {
      throw new Error("fallback refused");
    });
    yield* TestClock.adjust("21 seconds");
    assert.equal(native.quitAndInstall.mock.calls.length, 2);
    assert.isFalse(yield* Ref.get(desktop.quitting));
    assert.equal((yield* updates.getState).errorContext, "install");
    assert.include(harness.installSteps, "startBackend");
    assert.isUndefined(harness.updateInProgressMarker());
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("waits for native staging and an idle turn before automatic restart", () => {
  let busy = false;
  const release = trackLocalModWork(() => busy);
  const harness = makeMacHarness(Effect.sync(() => harness.emit("update-not-available")));
  return Effect.gen(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.configure;
    harness.emit("update-downloaded", { version: "1.2.4" });
    yield* flushCallbacks;
    yield* TestClock.adjust("1 minute");
    busy = true;
    native.emit("update-downloaded");
    yield* flushCallbacks;
    assert.equal(native.quitAndInstall.mock.calls.length, 0);
    assert.notInclude(harness.installSteps, "closeSshTunnels");
    assert.equal(harness.updateRestartMarkers.size, 0);
    yield* TestClock.adjust("1 minute");
    assert.equal(native.quitAndInstall.mock.calls.length, 0);
    busy = false;
    yield* TestClock.adjust("1 minute");
    assert.equal(native.quitAndInstall.mock.calls.length, 1);
  }).pipe(Effect.ensuring(Effect.sync(release)), Effect.scoped, Effect.provide(harness.layer));
});
