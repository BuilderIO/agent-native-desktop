// oxlint-disable effecttsgo/node-builtin-import -- Isolated old an-mod installs with real filesystem links and published refs.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createCliApps } from "./CliApps.ts";
import { createCommunitySafety } from "./CommunitySafety.ts";

const { join } = NodePath;

async function install(home: string, parent = "my apps", slug = "canvas") {
  const root = join(home, parent, slug);
  const dir = join(home, ".agent-native/mods/apps");
  const key = NodeCrypto.hash("sha256", join(home, parent) + "\n" + slug);
  const file = join(dir, key + ".json");
  const data = { base: "a".repeat(40), recipe: [] };
  const git = join(root, ".git");
  const operations = join(git, "agent-native/operations");
  await NodeFSP.mkdir(operations, { recursive: true });
  await NodeFSP.writeFile(join(git, "agent-native/base.json"), JSON.stringify(data));
  await NodeFSP.writeFile(join(git, "HEAD"), "ref: refs/heads/main\n");
  await NodeFSP.mkdir(dir, { recursive: true });
  const app = {
    id: slug,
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
  const decline = vi.fn(async () => false);
  await expect(cli.remove(id, ["--dir"], decline)).rejects.toThrow();
  await expect(cli.remove(id, ["other"], decline)).rejects.toThrow();
  expect(decline).not.toHaveBeenCalled();
  expect(await cli.remove(id, ["grid"], decline)).toBe(false);
  expect(decline).toHaveBeenCalledWith("Canvas", app.root);
  await expect(
    cli.remove(id, ["grid"], async () => {
      await NodeFSP.writeFile(join(git, ref), "d".repeat(40));
      return true;
    }),
  ).rejects.toThrow("changed");
  expect(await cli.list()).toMatchObject([{ id, cliMods: [] }]);
  expect(await NodeFSP.readFile(file, "utf8")).toBe(JSON.stringify(app));
});

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "checks the published GitHub revision and patch before handing a saved app to a legacy CLI",
  async () => {
    await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
    const home = await NodeFSP.realpath(temp.path);
    const { git, operations, app, id } = await install(home);
    const ref = "refs/heads/agent-native/mods/" + NodeCrypto.hash("sha256", "main").slice(0, 16);
    const result = "b".repeat(40);
    const revision = "d".repeat(40);
    const digest = "e".repeat(64);
    const mod = {
      id: "grid",
      commit: "c".repeat(40),
      source: "example/mods/grid@" + revision.toUpperCase(),
      digest: digest.toUpperCase(),
    };
    const job = { root: app.root, ref, result, stack: { schemaVersion: 1, mods: [mod] } };
    const file = join(operations, NodeCrypto.randomUUID() + ".json");
    await NodeFSP.writeFile(file, JSON.stringify(job));
    await NodeFSP.writeFile(join(git, "packed-refs"), result + " " + ref + "\n");
    await NodeFSP.writeFile(
      join(home, "an-mod"),
      `#!/bin/sh
echo started > "$HOME/launched"
echo '{"state":"started"}'
`,
      { mode: 0o700 },
    );
    let revoked: string[] = [];
    const safety = createCommunitySafety(home, async () => ({ status: 200, json: { revoked } }));
    const cli = createCliApps(home, safety);
    vi.stubEnv("PATH", home);
    try {
      for (const token of [revision, digest]) {
        revoked = [];
        await expect(
          cli.open(id, async () => {
            revoked = [token];
            return true;
          }),
        ).rejects.toThrow("A mod was blocked");
      }
      await expect(NodeFSP.stat(join(home, "launched"))).rejects.toMatchObject({ code: "ENOENT" });
      revoked = [mod.commit]; // The local Git commit isn't the publisher's revision.
      expect(await cli.open(id, async () => true)).toBe(true);
      await NodeFSP.writeFile(file, "null");
      await expect(cli.open(id, async () => true)).rejects.toThrow("installed mods");
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("keeps same-slug copies distinct and refuses forged, redirected or changed launches", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
  const home = await NodeFSP.realpath(temp.path);
  const cli = createCliApps(home);
  const one = await install(home);
  const two = await install(home, "other");
  await install(home, "launcher-packages");
  await install(home, "host", "agent-native-desktop");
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

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "falls back to cached npx on a denied CLI launch but never retries a started command",
  async () => {
    await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
    const home = await NodeFSP.realpath(temp.path);
    const { id } = await install(home);
    const cli = createCliApps(home);
    const bin = join(home, "an-mod");
    const args = join(home, "args");
    await NodeFSP.writeFile(bin, "#!/bin/sh\nexit 1\n", { mode: 0o600 });
    await NodeFSP.writeFile(
      join(home, "npx"),
      `#!/bin/sh
if [ "$3" != "an-mods" ]; then
  echo 'npm error code ENOTCACHED' >&2
  exit 1
fi
printf '%s\\n' "$@" > "$HOME/args"
echo '{"state":"started"}'
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", home);
    try {
      expect(await cli.open(id, async () => true)).toBe(true);
      expect((await NodeFSP.readFile(args, "utf8")).trim().split("\n")).toEqual([
        "--offline",
        "--yes",
        "an-mods",
        "open",
        "canvas",
        "--dir",
        join(home, "my apps"),
        "--json",
      ]);
      await NodeFSP.chmod(bin, 0o700);
      await expect(cli.open(id, async () => true)).rejects.toThrow("Could not open");
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
