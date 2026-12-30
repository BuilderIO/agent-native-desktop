// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv, relayBundleGuard } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("drops inherited and dotenv Connect settings before creating aliases", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env"), "T3CODE_CLERK_JWT_TEMPLATE=fixture");
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "VITE_RELAY_URL=https://example.test",
    );
    const baseEnv: Record<string, string> = { APP_VARIANT: "preview" };
    for (const prefix of [
      "T3CODE_",
      "VITE_",
      "VITE_T3CODE_",
      "EXPO_PUBLIC_",
      "EXPO_PUBLIC_T3CODE_",
    ]) {
      for (const key of [
        "RELAY_URL",
        "CLERK_PUBLISHABLE_KEY",
        "CLERK_CLI_OAUTH_CLIENT_ID",
        "CLERK_JWT_TEMPLATE",
        "OTLP_TRACES_TOKEN",
      ]) {
        baseEnv[prefix + key] = "fixture";
      }
    }
    expect(loadRepoEnv({ baseEnv, repoRoot })).toEqual({ APP_VARIANT: "preview" });
  });

  it("rejects upstream relay even with explicit opt-in and checks emitted chunks", () => {
    const repoRoot = makeTemporaryDirectory();
    const url = "https://RELAY.t3.codes:443/v1/mobile/observe";
    expect(() =>
      loadRepoEnv({
        repoRoot,
        baseEnv: { AGENT_NATIVE_ENABLE_CONNECT: "1", T3CODE_RELAY_URL: url },
      }),
    ).toThrow("upstream relay");
    const guard = relayBundleGuard();
    expect(() => guard.generateBundle({}, { main: { code: JSON.stringify(url) } })).toThrow(
      "upstream relay",
    );
    expect(() => guard.generateBundle({}, { config: { source: url } })).toThrow("upstream relay");
    expect(() =>
      guard.generateBundle({}, { main: { code: "https://relay.example.test" } }),
    ).not.toThrow();
  });

  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_root\nT3CODE_CLERK_JWT_TEMPLATE=template_root\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nT3CODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_local\nT3CODE_CLERK_JWT_TEMPLATE=template_local\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nT3CODE_RELAY_URL=https://local.example.test\n",
    );

    expect(
      loadRepoEnv({ baseEnv: { AGENT_NATIVE_ENABLE_CONNECT: "1" }, repoRoot }).T3CODE_RELAY_URL,
    ).toBe("https://local.example.test");
    expect(
      loadRepoEnv({
        baseEnv: {
          AGENT_NATIVE_ENABLE_CONNECT: "1",
          T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
          T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          T3CODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      T3CODE_RELAY_URL: "https://ci.example.test",
      VITE_T3CODE_RELAY_URL: "https://ci.example.test",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
