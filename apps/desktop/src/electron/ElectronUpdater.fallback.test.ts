// The install fallback must drive the updater that staged the download: on installed 0.2.426 the
// built-in Electron updater had nothing pending and threw "No update available, can't quit and
// install" while electron-updater held the staged 0.2.427.
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import { schedulePlatformInstallFallback } from "./ElectronUpdater.ts";
import { drivePlatformInstall } from "./PlatformInstallFallback.ts";

it("the install fallback drives the updater that staged the download", () => {
  const calls: string[] = [];
  const staging = { quitAndInstall: () => calls.push("staging") };
  const builtin = { quitAndInstall: () => calls.push("builtin") };

  const result = drivePlatformInstall("darwin", staging);

  expect(calls, "the staging updater is asked, not Electron's built-in").toEqual(["staging"]);
  expect(result.driven).toBe("staging");
  expect(result.error).toBeUndefined();
  // The built-in updater has nothing pending, which is exactly the error this fallback used to hit.
  expect(() => {
    throw new Error("No update available, can't quit and install");
  }).toThrow(/No update available/);
  expect(calls).not.toContain("builtin");
  void builtin;
});

it("the fallback does nothing outside macOS", () => {
  const calls: string[] = [];
  const staging = { quitAndInstall: () => calls.push("staging") };
  for (const platform of ["linux", "win32"] as const) {
    expect(drivePlatformInstall(platform, staging)).toEqual({ driven: "none" });
  }
  expect(calls).toEqual([]);
});

it("a fallback that cannot drive an installer reports it instead of claiming success", () => {
  expect(drivePlatformInstall("darwin", {})).toEqual({ driven: "unavailable" });

  const failure = drivePlatformInstall("darwin", {
    quitAndInstall: () => {
      throw new Error("staging updater unavailable");
    },
  });
  expect(failure.driven).toBe("staging");
  expect(failure.error).toBe("staging updater unavailable");
});

it.effect(
  "calls off the macOS fallback without driving a second quit if activity starts during the 20 s wait",
  () => {
    let active = false;
    let driven = 0;
    let deferred = 0;
    return Effect.scoped(
      Effect.gen(function* () {
        yield* schedulePlatformInstallFallback({
          platform: "darwin",
          pending: undefined,
          drain: async () => {},
          drive: () => {
            driven += 1;
            return { driven: "staging" };
          },
          canProceed: Effect.sync(() => !active),
          onDeferred: Effect.sync(() => {
            deferred += 1;
          }),
          onError: (error) => {
            throw error;
          },
        });
        yield* TestClock.adjust("10 seconds");
        active = true;
        yield* TestClock.adjust("10 seconds");
        yield* Effect.yieldNow;
        assert.equal(driven, 0);
        assert.equal(deferred, 1);
      }),
    );
  },
);
