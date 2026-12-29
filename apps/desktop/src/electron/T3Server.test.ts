// oxlint-disable effecttsgo/node-builtin-import -- Exercise the guest workspace on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { prepareT3BuildEnv } from "./T3Server.ts";

it("seeds the pinned T3 public configuration once and preserves local settings", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-env-"));
  const env = NodePath.join(root.path, ".env");
  const settings = "T3CODE_RELAY_URL=https://relay.example.test";
  await NodeFSP.writeFile(env + ".example", settings);
  await prepareT3BuildEnv(root.path);
  expect(await NodeFSP.readFile(env, "utf8")).toBe(settings);
  await NodeFSP.writeFile(env, "local");
  await prepareT3BuildEnv(root.path);
  expect(await NodeFSP.readFile(env, "utf8")).toBe("local");
});
