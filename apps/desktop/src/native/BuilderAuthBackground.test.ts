// @effect-diagnostics nodeBuiltinImport:off -- Pure argv/env classification; no Electron import.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  BUILDER_AUTH_BACKGROUND_FLAG,
  classifyBuilderAuthLaunch,
} from "./BuilderAuthBackground.ts";

const isolatedEnv = {
  AGENT_NATIVE_ISOLATED: "1",
  AGENT_NATIVE_PROFILE_ROOT:
    "/Users/qa/Applications/QA/proof/.agent-native-desktop-proof/qa-builder-auth",
} as const;
const isolated = [BUILDER_AUTH_BACKGROUND_FLAG, "--agent-native-proof-profile=qa-builder-auth"];

const classify = (argv: readonly string[], env: Readonly<Record<string, string | undefined>>) =>
  classifyBuilderAuthLaunch({ argv, env });

NodeTest.test("daily launches stay on the product path", () => {
  // Every shape the shipped app and its flagless relaunches actually have.
  for (const argv of [[], ["--agent-native-verify"], ["--use-mock-keychain"]])
    NodeAssert.deepEqual(classify(argv, {}), { kind: "product" });
  NodeAssert.deepEqual(
    classify([], {
      AGENT_NATIVE_ISOLATED: "1",
      AGENT_NATIVE_PROFILE_ROOT: isolatedEnv.AGENT_NATIVE_PROFILE_ROOT,
    }),
    { kind: "product" },
  );
  // A proof launch that did not ask for this route is still the ordinary product path.
  NodeAssert.deepEqual(
    classify(
      ["--agent-native-proof-profile=qa-builder-auth", "--agent-native-background-proof"],
      isolatedEnv,
    ),
    { kind: "product" },
  );
});

NodeTest.test("the route needs the dedicated flag", () => {
  const env = { ...isolatedEnv };
  NodeAssert.deepEqual(classify(["--agent-native-proof-profile=qa-builder-auth"], env), {
    kind: "product",
  });
  // No near-miss spelling enables it.
  for (const argv of [
    ["--agent-native-builder-auth-backgrounds"],
    ["--agent-native-builder-auth-background=1"],
    ["-agent-native-builder-auth-background"],
    ["agent-native-builder-auth-background"],
  ])
    NodeAssert.deepEqual(classify([...argv, "--agent-native-proof-profile=qa-builder-auth"], env), {
      kind: "product",
    });
});

NodeTest.test("the flag alone is refused without the isolation attestation", () => {
  NodeAssert.deepEqual(classify([BUILDER_AUTH_BACKGROUND_FLAG], {}), {
    kind: "refused",
    reason: "not_isolated",
  });
  // The marker alone is not an attestation: boot also has to have set it, and the value is exact.
  for (const value of ["0", "true", "", " 1"])
    NodeAssert.deepEqual(
      classify([BUILDER_AUTH_BACKGROUND_FLAG], {
        AGENT_NATIVE_ISOLATED: value,
        AGENT_NATIVE_PROFILE_ROOT: isolatedEnv.AGENT_NATIVE_PROFILE_ROOT,
      }),
      { kind: "refused", reason: "not_isolated" },
    );
  // A stray env var without boot's namespace remains refused, not accepted and not product.
  NodeAssert.deepEqual(classify([BUILDER_AUTH_BACKGROUND_FLAG], { AGENT_NATIVE_ISOLATED: "1" }), {
    kind: "refused",
    reason: "profile_root_invalid",
  });
});

NodeTest.test("the isolated profile root must be the verified absolute normalized shape", () => {
  for (const profileRoot of [
    undefined,
    "",
    "relative/profile",
    "/",
    "/Users/qa/profile/",
    "/Users/qa/../qa/profile",
    "/Users/qa/./profile",
    `/Users/qa/${"a".repeat(5000)}`,
  ])
    NodeAssert.deepEqual(
      classify([BUILDER_AUTH_BACKGROUND_FLAG, "--agent-native-proof-profile=qa"], {
        AGENT_NATIVE_ISOLATED: "1",
        ...(profileRoot === undefined ? {} : { AGENT_NATIVE_PROFILE_ROOT: profileRoot }),
      }),
      { kind: "refused", reason: "profile_root_invalid" },
    );
});

NodeTest.test(
  "the flag is refused when the proof profile is missing, duplicated or malformed",
  () => {
    NodeAssert.deepEqual(classify([BUILDER_AUTH_BACKGROUND_FLAG], isolatedEnv), {
      kind: "refused",
      reason: "proof_profile_missing",
    });
    for (const argv of [
      [...isolated, "--agent-native-proof-profile=qa-two"],
      [BUILDER_AUTH_BACKGROUND_FLAG, "--agent-native-proof-profile="],
      [BUILDER_AUTH_BACKGROUND_FLAG, "--agent-native-proof-profile=QA"],
      [BUILDER_AUTH_BACKGROUND_FLAG, "--agent-native-proof-profile=qa/../x"],
      [BUILDER_AUTH_BACKGROUND_FLAG, `--agent-native-proof-profile=${"a".repeat(49)}`],
    ])
      NodeAssert.deepEqual(classify(argv, isolatedEnv), {
        kind: "refused",
        reason: "proof_profile_invalid",
      });
  },
);

NodeTest.test("a duplicated flag is refused rather than counted once", () => {
  NodeAssert.deepEqual(classify([...isolated, BUILDER_AUTH_BACKGROUND_FLAG], isolatedEnv), {
    kind: "refused",
    reason: "flag_duplicated",
  });
});

NodeTest.test("a fully attested QA launch classifies as the background route", () => {
  NodeAssert.deepEqual(classify(isolated, isolatedEnv), { kind: "qa-background" });
  NodeAssert.deepEqual(
    classify([...isolated, "--agent-native-background-proof", "--use-mock-keychain"], isolatedEnv),
    { kind: "qa-background" },
  );
});

NodeTest.test("classification returns codes only, never a profile path", () => {
  const result = classify([BUILDER_AUTH_BACKGROUND_FLAG], {
    AGENT_NATIVE_ISOLATED: "1",
    AGENT_NATIVE_PROFILE_ROOT: "relative/profile",
  });
  NodeAssert.equal(JSON.stringify(result).includes("relative/profile"), false);
  NodeAssert.deepEqual(Object.keys(result).sort(), ["kind", "reason"]);
});
