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

NodeTest.test(
  "daily launches share the persistent profile without enabling verification endpoints",
  async () => {
    const first = await boot([]);
    const second = await boot([]);
    NodeAssert.equal(first.env.HOME, second.env.HOME);
    NodeAssert.ok(first.env.HOME?.endsWith("/daily-driver"));
    NodeAssert.equal(first.env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(first.harness, false);
  },
);

NodeTest.test("verification is opt-in and keeps the daily profile", async () => {
  const daily = await boot([]);
  const verification = await boot(["--agent-native-verify"]);
  NodeAssert.equal(verification.env.HOME, daily.env.HOME);
  NodeAssert.equal(verification.harness, true);
});
