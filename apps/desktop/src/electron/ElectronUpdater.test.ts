// The install fallback must drive the updater that staged the download: on installed 0.2.426 the
// built-in Electron updater had nothing pending and threw "No update available, can't quit and
// install" while electron-updater held the staged 0.2.427.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { drivePlatformInstall } from "./PlatformInstallFallback.ts";

NodeTest.test("the install fallback drives the updater that staged the download", () => {
  const calls: string[] = [];
  const staging = { quitAndInstall: () => calls.push("staging") };
  const builtin = { quitAndInstall: () => calls.push("builtin") };

  const result = drivePlatformInstall("darwin", staging);

  NodeAssert.deepEqual(calls, ["staging"], "the staging updater is asked, not Electron's built-in");
  NodeAssert.equal(result.driven, "staging");
  NodeAssert.equal(result.error, undefined);
  // The built-in updater has nothing pending, which is exactly the error this fallback used to hit.
  NodeAssert.throws(() => {
    throw new Error("No update available, can't quit and install");
  }, /No update available/);
  NodeAssert.ok(!calls.includes("builtin"));
  void builtin;
});

NodeTest.test("the fallback does nothing outside macOS", () => {
  const calls: string[] = [];
  const staging = { quitAndInstall: () => calls.push("staging") };
  for (const platform of ["linux", "win32"] as const) {
    NodeAssert.deepEqual(drivePlatformInstall(platform, staging), { driven: "none" });
  }
  NodeAssert.deepEqual(calls, []);
});

NodeTest.test(
  "a fallback that cannot drive an installer reports it instead of claiming success",
  () => {
    NodeAssert.deepEqual(drivePlatformInstall("darwin", {}), { driven: "unavailable" });

    const failure = drivePlatformInstall("darwin", {
      quitAndInstall: () => {
        throw new Error("staging updater unavailable");
      },
    });
    NodeAssert.equal(failure.driven, "staging");
    NodeAssert.equal(failure.error, "staging updater unavailable");
  },
);
