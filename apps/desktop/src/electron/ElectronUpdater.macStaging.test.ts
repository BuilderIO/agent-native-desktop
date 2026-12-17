import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { autoUpdater } from "electron-updater";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively, outside vi.mock's reach, and MacUpdater reads
// Electron's native Squirrel.Mac updater in its constructor.
const { native, app } = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const app = { quits: 0, onQuit: () => {} };
  // MacUpdater quits through Squirrel's native updater when it relaunches after the install.
  const native = Object.assign(new NodeEvents.EventEmitter(), {
    quitAndInstall: () => {
      app.quits += 1;
      app.onQuit();
    },
  });
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: { getVersion: () => "1.0.0", getName: () => "T3 Code", isPackaged: true },
    autoUpdater: native,
  };
  require.cache[electronPath] = electronModule;
  return { native, app };
});

vi.mock("electron-updater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("electron-updater")>();
  const mac = new actual.MacUpdater(undefined, {
    version: "1.0.0",
    name: "test",
    isPackaged: true,
    appUpdateConfigPath: "/unused/app-update.yml",
    userDataPath: "/unused/userdata",
    baseCachePath: "/unused/cache",
    whenReady: () => Promise.resolve(),
    relaunch: () => {},
    quit: () => {
      app.quits += 1;
      app.onQuit();
    },
    onQuit: () => {},
  });
  mac.logger = null;
  return { ...actual, autoUpdater: mac };
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

const mac = autoUpdater as unknown as { squirrelDownloadedUpdate: boolean };

// electron-updater announces a download, then Squirrel.Mac unzips and validates it on its own
// clock and reports through the native updater.
const handToSquirrel = (version: string) =>
  Effect.sync(() => autoUpdater.emit("update-downloaded", { version } as never));
const squirrelStaged = Effect.sync(() => native.emit("update-downloaded"));

const withMac = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(ElectronUpdater.layer),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Architecture, "arm64"),
  );

it.effect(
  "a later download in the same session waits for Squirrel to stage it before quitting",
  () =>
    withMac(
      Effect.gen(function* () {
        // On M5 a second download resolved before Squirrel had replaced the first staged bundle,
        // the install quit 92ms later, and the old ShipIt relaunched the old version.
        app.quits = 0;
        autoUpdater.autoInstallOnAppQuit = true;
        const updater = yield* ElectronUpdater.ElectronUpdater;

        yield* handToSquirrel("1.0.1");
        yield* squirrelStaged;
        assert.isTrue(mac.squirrelDownloadedUpdate);
        assert.isTrue(yield* updater.readyForAutomaticInstall("darwin"));

        yield* handToSquirrel("1.0.2");
        assert.isFalse(mac.squirrelDownloadedUpdate);
        assert.isFalse(yield* updater.readyForAutomaticInstall("darwin"));

        const quit = yield* Deferred.make<void>();
        app.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);
        const waiting = yield* Deferred.make<void>();
        native.on("newListener", (name: string) => {
          // Node emits newListener before it adds the listener.
          if (name === "update-downloaded") {
            queueMicrotask(() => Deferred.doneUnsafe(waiting, Effect.void));
          }
        });
        yield* updater.quitAndInstall({ isSilent: true, isForceRunAfter: false });
        yield* Deferred.await(waiting);
        assert.equal(app.quits, 0, "no quit while Squirrel is still staging the second download");

        yield* squirrelStaged;
        yield* Deferred.await(quit).pipe(Effect.timeout(Duration.seconds(5)));
        assert.equal(app.quits, 1);
        assert.isTrue(mac.squirrelDownloadedUpdate);
      }).pipe(Effect.scoped),
    ),
);

it.effect("the restaging listener is removed with the layer", () =>
  Effect.gen(function* () {
    const before = autoUpdater.listenerCount("update-downloaded");
    yield* withMac(
      Effect.gen(function* () {
        yield* ElectronUpdater.ElectronUpdater;
        assert.equal(autoUpdater.listenerCount("update-downloaded"), before + 1);
      }),
    );
    assert.equal(autoUpdater.listenerCount("update-downloaded"), before);
  }),
);
