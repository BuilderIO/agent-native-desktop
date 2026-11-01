import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { configureAdHocSigningEnvironment } from "./local-mac-signing.ts";
NodeTest.test("unattended builds discard inherited signing and notarization configuration", () => {
  const env = {
    PATH: "/usr/bin:/bin",
    CSC_NAME: "unused",
    CSC_LINK: "unused",
    CSC_KEY_PASSWORD: "unused",
    CSC_KEYCHAIN: "unused",
    APPLE_SIGNING_IDENTITY: "unused",
    APPLE_API_KEY: "unused",
    CODESIGN_IDENTITY: "unused",
  };
  NodeAssert.deepEqual(configureAdHocSigningEnvironment(env), {
    PATH: "/usr/bin:/bin",
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
  });
});
NodeTest.test("ad-hoc configuration is idempotent and preserves unrelated build settings", () => {
  const env = { CI: "1" };
  configureAdHocSigningEnvironment(env);
  configureAdHocSigningEnvironment(env);
  NodeAssert.deepEqual(env, { CI: "1", CSC_IDENTITY_AUTO_DISCOVERY: "false" });
});
