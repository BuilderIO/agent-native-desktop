import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import { getComputerUsePermissions, requestComputerUsePermission } from "./computerUse.ts";

const layer = (permissions: { accessibility: boolean; screenRecording: boolean } | undefined) => {
  const setups: string[] = [];
  return {
    setups,
    layer: Layer.mergeAll(
      Layer.succeed(ElectronWindow.ElectronWindow, {
        main: Effect.succeedSome({ webContents: { id: 7 } }),
      } as ElectronWindow.ElectronWindow["Service"]),
      Layer.succeed(DesktopSnapShot.DesktopSnapShot, {
        macPermissions: Effect.succeed(permissions),
        setup: (action: string) =>
          Effect.sync(() => {
            setups.push(action);
          }),
      } as unknown as DesktopSnapShot.DesktopSnapShot["Service"]),
    ),
  };
};

describe("computer use IPC", () => {
  it.effect("reads permissions and routes each request to the matching mac setup", () => {
    const harness = layer({ accessibility: true, screenRecording: false });
    return Effect.gen(function* () {
      assert.deepEqual(yield* getComputerUsePermissions.handler(undefined, { sender: { id: 7 } }), {
        accessibility: true,
        screenRecording: false,
      });
      yield* requestComputerUsePermission.handler("accessibility", { sender: { id: 7 } });
      yield* requestComputerUsePermission.handler("screen-recording", { sender: { id: 7 } });
      assert.deepEqual(harness.setups, ["allow-accessibility", "allow-screen-recording"]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rejects untrusted senders and non-mac platforms without touching setup", () => {
    const mac = layer({ accessibility: true, screenRecording: true });
    const other = layer(undefined);
    return Effect.gen(function* () {
      const untrusted = yield* Effect.exit(
        requestComputerUsePermission
          .handler("accessibility", { sender: { id: 8 } })
          .pipe(Effect.provide(mac.layer)),
      );
      assert(Exit.isFailure(untrusted));
      const unsupportedRead = yield* Effect.exit(
        getComputerUsePermissions
          .handler(undefined, { sender: { id: 7 } })
          .pipe(Effect.provide(other.layer)),
      );
      const unsupportedRequest = yield* Effect.exit(
        requestComputerUsePermission
          .handler("screen-recording", { sender: { id: 7 } })
          .pipe(Effect.provide(other.layer)),
      );
      assert(Exit.isFailure(unsupportedRead));
      assert(Exit.isFailure(unsupportedRequest));
      assert.deepEqual([...mac.setups, ...other.setups], []);
    });
  });
});
