import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeVM from "node:vm";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

async function boot(argv: string[]) {
  const source = await NodeFSP.readFile(
    new URL("../../apps/desktop/src/boot.ts", import.meta.url),
    "utf8",
  );
  const code = NodeModule.stripTypeScriptTypes(source);
  const env: Record<string, string> = { PATH: "/usr/bin", PRIVATE_TEST_VALUE: "discard" };
  let harness = false;
  NodeVM.runInNewContext(code, {
    process: { argv, env },
    require(id: string) {
      if (id === "node:path") return NodePath;
      if (id === "node:os") return { userInfo: () => ({ homedir: "/private/test-user" }) };
      if (id === "node:fs") return { mkdirSync() {}, realpathSync: (path: string) => path };
      if (id.includes("mainHarness"))
        return {
          installMainHarness: () => {
            harness = true;
          },
        };
      return {};
    },
  });
  return { env, harness };
}

NodeTest.test("shipped launches keep the real home so the keychain resolves", async () => {
  const { env, harness } = await boot([]);
  NodeAssert.equal(env.HOME, undefined);
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, "discard");
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
  NodeAssert.equal(env.T3CODE_HOME, "/private/test-user/.agent-native-desktop");
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "1");
  NodeAssert.equal(harness, false);
});

NodeTest.test("verification is opt-in and isolated in the daily profile", async () => {
  const { env, harness } = await boot(["--agent-native-verify"]);
  NodeAssert.equal(env.HOME, "/private/test-user/.agent-native-desktop-proof/daily-driver");
  NodeAssert.equal(env.PATH, "/usr/bin");
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
  NodeAssert.equal(harness, true);
});
