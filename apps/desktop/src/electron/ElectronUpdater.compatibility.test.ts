import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { autoUpdater, type UpdateInfo } from "electron-updater";
import { vi } from "vite-plus/test";

import * as ElectronUpdater from "./ElectronUpdater.ts";
import { DesktopUpdates } from "../updates/DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "../updates/updatesTestHarness.ts";

const { app, supported } = vi.hoisted(() => ({
  app: { runningUnderARM64Translation: false },
  supported: (info: UpdateInfo) => info.minimumSystemVersion === undefined,
}));

vi.mock("electron", () => ({ app }));
vi.mock("electron-updater", () => ({
  autoUpdater: { isUpdateSupported: supported },
}));

const arm = "Agent-Native-1.5.0-arm64.zip";
const release = (...urls: string[]): UpdateInfo => ({
  version: "1.5.0",
  files: urls.map((url) => ({ url, sha512: "fixture" })),
  path: urls[0] ?? arm,
  sha512: "fixture",
  releaseDate: "2026-12-15T00:00:00Z",
});

const dual = {
  ...release("Agent-Native-1.6.0-arm64.zip", "Agent-Native-1.6.0-x64.zip"),
  version: "1.6.0",
};

const checkSupport = (info: UpdateInfo) =>
  Effect.promise(() => Promise.resolve(autoUpdater.isUpdateSupported(info)));

it.effect("Intel skips an ARM-only offer and accepts the next dual release", () =>
  Effect.gen(function* () {
    app.runningUnderARM64Translation = false;
    yield* Effect.gen(function* () {
      yield* ElectronUpdater.ElectronUpdater;
      assert.isFalse(yield* checkSupport(release(arm)));
      assert.isFalse(yield* checkSupport(release(arm + "?mirror=1", "Agent-Native-x64.dmg")));
      assert.isFalse(yield* checkSupport(release()));
      assert.isTrue(yield* checkSupport(dual));
      assert.isTrue(yield* checkSupport(release("Agent-Native.zip")));
      assert.isTrue(yield* checkSupport(release("Agent-Native-x64.zip")));
      assert.isFalse(yield* checkSupport({ ...dual, minimumSystemVersion: "99.0.0" }));
    }).pipe(
      Effect.provide(ElectronUpdater.layer),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Architecture, "x64"),
    );
    assert.equal(autoUpdater.isUpdateSupported, supported);
  }),
);

it.effect("an ARM-only recheck keeps the staged Intel version available for restart", () => {
  app.runningUnderARM64Translation = false;
  const info = release(arm);
  const harness = makeHarness({
    appVersion: "1.4.0",
    checkForUpdates: Effect.gen(function* () {
      yield* ElectronUpdater.ElectronUpdater;
      const available = yield* checkSupport(info);
      harness.emit(available ? "update-available" : "update-not-available", info);
      yield* flushCallbacks;
    }).pipe(
      Effect.provide(ElectronUpdater.layer),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Architecture, "x64"),
    ),
  });

  return Effect.gen(function* () {
    const updates = yield* DesktopUpdates;
    yield* updates.configure;
    harness.emit("update-downloaded", {
      version: "1.4.1",
      downloadedFile: "/cache/pending/Agent-Native-1.4.1-x64.zip",
    });
    yield* flushCallbacks;
    yield* updates.check("poll");
    const state = yield* updates.getState;
    assert.equal(state.status, "downloaded");
    assert.equal(state.downloadedVersion, "1.4.1");
    assert.isTrue((yield* updates.installPrepared("1.4.1")).accepted);
    assert.equal(harness.checkCount(), 2);
    assert.equal(harness.downloadCount(), 0);
    assert.equal(harness.quitAndInstalls(), 1);
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect.each([
  { host: "Apple silicon", platform: "darwin", arch: "arm64", translated: false },
  { host: "Rosetta", platform: "darwin", arch: "x64", translated: true },
  { host: "Windows", platform: "win32", arch: "x64", translated: false },
] as const)("$host retains the existing support check", ({ platform, arch, translated }) =>
  Effect.gen(function* () {
    app.runningUnderARM64Translation = translated;
    yield* Effect.gen(function* () {
      yield* ElectronUpdater.ElectronUpdater;
      assert.equal(autoUpdater.isUpdateSupported, supported);
      assert.isTrue(yield* checkSupport(release(arm)));
    }).pipe(
      Effect.provide(ElectronUpdater.layer),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.Architecture, arch),
    );
  }),
);
