// @effect-diagnostics nodeBuiltinImport:off - Exercises native path selection without Electron.
import { expect, it } from "vite-plus/test";
import * as NodePath from "node:path";
import { chromeProfileRoot } from "./ChromeProfileRoot.ts";

it("Chrome discovery uses host app-data and isolates proof runs", () => {
  const input = {
    platform: "darwin" as const,
    appData: "/host/app-data",
    stateDir: "/private/state",
    argv: [],
  };
  expect(chromeProfileRoot(input)).toBe(NodePath.join(input.appData, "Google", "Chrome"));
  for (const arg of ["--agent-native-proof-profile=qa", "--agent-native-verify"]) {
    expect(chromeProfileRoot({ ...input, argv: [arg] })).toBe(
      NodePath.join(input.stateDir, "chrome-profile"),
    );
  }
  expect(chromeProfileRoot({ ...input, platform: "linux" })).toBe(undefined);
  expect(chromeProfileRoot({ ...input, appData: "relative" })).toBe(undefined);
});
