import { assert, describe, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopBackendPortSelection from "./DesktopBackendPortSelection.ts";

const netLayer = (taken: ReadonlySet<number>) =>
  Layer.succeed(NetService.NetService, {
    canListenOnHost: (port: number) => Effect.succeed(!taken.has(port)),
  } as unknown as NetService.NetService["Service"]);

describe("findFreeBackendPort", () => {
  it.effect("keeps 3773 for the real profile", () =>
    Effect.gen(function* () {
      const port = yield* DesktopBackendPortSelection.findFreeBackendPort();
      assert.deepEqual(port, Option.some(3773));
    }).pipe(Effect.provide(netLayer(new Set()))),
  );

  it.effect("starts different isolated homes at different ports on a clear machine", () =>
    Effect.gen(function* () {
      const a = yield* DesktopBackendPortSelection.findFreeBackendPort("/tmp/home-a/userdata");
      const b = yield* DesktopBackendPortSelection.findFreeBackendPort("/tmp/home-b/userdata");
      assert.notDeepEqual(a, b);
      assert.deepEqual(
        a,
        Option.some(DesktopBackendPortSelection.backendScanStart("/tmp/home-a/userdata")),
      );
    }).pipe(Effect.provide(netLayer(new Set()))),
  );

  it("derives the same slot for the same home and stays near the default", () => {
    const start = DesktopBackendPortSelection.backendScanStart("/tmp/home-a/userdata");
    assert.strictEqual(start, DesktopBackendPortSelection.backendScanStart("/tmp/home-a/userdata"));
    assert.isAtLeast(start, 3773);
    assert.isBelow(start, 3773 + 64);
  });
});
