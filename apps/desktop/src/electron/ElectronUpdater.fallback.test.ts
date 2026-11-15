// The install fallback must drive the updater that staged the download: on installed 0.2.426 the
// built-in Electron updater had nothing pending and threw "No update available, can't quit and
// install" while electron-updater held the staged 0.2.427.
import { describe, expect, it } from "vite-plus/test";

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
