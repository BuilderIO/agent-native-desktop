// @effect-diagnostics nodeBuiltinImport:off -- Isolated old an-mod installs with real filesystem links and published refs.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createCliApps } from "./CliApps.ts";

const { join } = NodePath;

async function install(home: string, parent = "my apps") {
  const root = join(home, parent, "canvas");
  const dir = join(home, ".agent-native/mods/apps");
  const key = NodeCrypto.hash("sha256", join(home, parent) + "\ncanvas");
  const file = join(dir, key + ".json");
  const data = { base: "a".repeat(40), recipe: [] };
  const git = join(root, ".git");
  const operations = join(git, "agent-native/operations");
  await NodeFSP.mkdir(operations, { recursive: true });
  await NodeFSP.writeFile(join(git, "agent-native/base.json"), JSON.stringify(data));
  await NodeFSP.writeFile(join(git, "HEAD"), "ref: refs/heads/main\n");
  await NodeFSP.mkdir(dir, { recursive: true });
  const app = {
    id: "canvas",
    name: "Canvas",
    root,
    ...data,
    launch: ["npm", "run", "dev"],
    setup: ["npm", "install", "--ignore-scripts"],
  };
  await NodeFSP.writeFile(file, JSON.stringify(app));
  return { file, git, app, operations, id: "cli-" + key };
}

it("reads only published receipts from the correct branch and follows rollback without migrating", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
  const home = await NodeFSP.realpath(temp.path);
  const { git, operations, app, id, file } = await install(home);
  const cli = createCliApps(home);
  const ref = "refs/heads/agent-native/mods/" + NodeCrypto.hash("sha256", "main").slice(0, 16);
  const result = "b".repeat(40);
  const receipt = { id: "grid", intent: "Snap to grid", commit: "c".repeat(40) };
  const job = { root: app.root, ref, result, stack: { schemaVersion: 1, mods: [receipt] } };
  await NodeFSP.writeFile(join(operations, NodeCrypto.randomUUID() + ".json"), JSON.stringify(job));
  expect(await cli.list()).toMatchObject([{ id, cliMods: [] }]);
  await NodeFSP.writeFile(join(git, "packed-refs"), result + " " + ref + "\n");
  expect(await cli.list()).toMatchObject([{ id, cliMods: [{ id: "grid", name: "Snap to grid" }] }]);
  await NodeFSP.mkdir(join(git, "refs/heads/agent-native/mods"), { recursive: true });
  await NodeFSP.writeFile(join(git, ref), "d".repeat(40));
  expect(await cli.list()).toMatchObject([{ id, cliMods: [] }]);
  expect(await NodeFSP.readFile(file, "utf8")).toBe(JSON.stringify(app));
});

it("keeps same-slug copies distinct and refuses forged, redirected or changed launches", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
  const home = await NodeFSP.realpath(temp.path);
  const cli = createCliApps(home);
  const one = await install(home);
  const two = await install(home, "other");
  await install(home, "launcher-packages");
  expect((await cli.list()).map((app) => app.id).sort()).toEqual([one.id, two.id].sort());
  expect(await cli.open(one.id, async () => false)).toBe(false);
  await expect(
    cli.open(one.id, async (_, folder) => {
      expect(folder).toBe(one.app.root);
      await NodeFSP.writeFile(one.file, JSON.stringify({ ...one.app, name: "Replaced" }));
      return true;
    }),
  ).rejects.toThrow("changed");
  await NodeFSP.writeFile(one.file, JSON.stringify({ ...one.app, launch: ["sh", "-c", "exit"] }));
  await NodeFSP.rename(two.git, two.git + "-moved");
  await NodeFSP.symlink(two.git + "-moved", two.git);
  expect(await cli.list()).toEqual([]);
  await expect(cli.open(two.id, async () => true)).rejects.toThrow("no longer available");
  await expect(cli.open("../canvas", async () => true)).rejects.toThrow("no longer available");
});
