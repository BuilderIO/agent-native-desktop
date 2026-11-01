// @effect-diagnostics nodeBuiltinImport:off - Exercises native path selection without Electron.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import { chromeProfileRoot } from "./ChromeProfileRoot.ts";

NodeTest.test("Chrome discovery uses host app-data and isolates proof runs", () => {
  const input = {
    platform: "darwin" as const,
    appData: "/host/app-data",
    stateDir: "/private/state",
    argv: [],
  };
  NodeAssert.equal(chromeProfileRoot(input), NodePath.join(input.appData, "Google", "Chrome"));
  for (const arg of ["--agent-native-proof-profile=qa", "--agent-native-verify"]) {
    NodeAssert.equal(
      chromeProfileRoot({ ...input, argv: [arg] }),
      NodePath.join(input.stateDir, "chrome-profile"),
    );
  }
  NodeAssert.equal(chromeProfileRoot({ ...input, platform: "linux" }), undefined);
  NodeAssert.equal(chromeProfileRoot({ ...input, appData: "relative" }), undefined);
});
