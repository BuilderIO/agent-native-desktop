// @effect-diagnostics nodeBuiltinImport:off - Node's test runner verifies packaging policy without invoking signing tools.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { localMacSigningOptions } from "./local-mac-signing.ts";

const fingerprint = "0123456789ABCDEF0123456789ABCDEF01234567";
const input = {
  platform: "mac",
  target: "dir",
  identity: fingerprint,
  signed: false,
} as const;

NodeTest.test("local mac signing uses a stable certificate identity without notarization", () => {
  const options = localMacSigningOptions(input);
  NodeAssert.deepEqual(options, {
    identity: fingerprint,
    forceCodeSigning: true,
    notarize: false,
    hardenedRuntime: true,
  });
  NodeAssert.equal(Object.isFrozen(options), true);
});

NodeTest.test("local mac signing stays unavailable when no public identity is configured", () => {
  NodeAssert.equal(
    localMacSigningOptions({ platform: "mac", target: "dir", signed: false }),
    undefined,
  );
});

NodeTest.test("local mac signing accepts only a 40-character hexadecimal fingerprint", () => {
  for (const identity of [
    "",
    fingerprint.slice(1),
    `${fingerprint}0`,
    "Developer ID Application: T3",
  ]) {
    NodeAssert.throws(
      () => localMacSigningOptions({ ...input, identity }),
      /40-character certificate fingerprint/u,
    );
  }
});

NodeTest.test("local mac signing rejects non-dir, non-mac, and already signed packaging", () => {
  for (const invalid of [
    { ...input, target: "dmg" },
    { ...input, platform: "win" },
    { ...input, platform: "linux" },
    { ...input, signed: true },
  ]) {
    NodeAssert.throws(
      () => localMacSigningOptions(invalid),
      /only available for unsigned macOS dir packaging/u,
    );
  }
});
