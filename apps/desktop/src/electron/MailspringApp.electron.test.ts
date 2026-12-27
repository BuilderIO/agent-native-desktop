// oxlint-disable effecttsgo/node-builtin-import -- Drives the real Electron runtime against temp directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const electronBinary = (() => {
  try {
    const path = NodeModule.createRequire(import.meta.url)("electron") as unknown;
    return typeof path === "string" && NodeFS.existsSync(path) ? path : null;
  } catch {
    return null;
  }
})();

const moduleUrl = new URL("./MailspringApp.ts", import.meta.url).href;
const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

/** A minimal real asar archive: Chromium pickles holding the JSON header, then the file bytes. */
function tinyAsar() {
  const content = Buffer.from("hi\n");
  const json = Buffer.from(
    JSON.stringify({ files: { "a.txt": { size: content.length, offset: "0" } } }),
  );
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4);
  json.copy(padded);
  const header = Buffer.alloc(8 + padded.length);
  header.writeUInt32LE(4 + padded.length, 0);
  header.writeUInt32LE(json.length, 4);
  padded.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header, content]);
}

const ELECTRON_APP = ["node_modules", "electron", "dist", "Electron.app"];
const ASAR = [...ELECTRON_APP, "Contents", "Resources", "default_app.asar"];

async function put(dir: string, parts: readonly string[], data: string | Buffer = "x") {
  const file = NodePath.join(dir, ...parts);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFSP.writeFile(file, data);
  return file;
}

async function present(path: string) {
  return NodeFSP.lstat(path).then(
    () => true,
    () => false,
  );
}

async function makeWorld() {
  const world = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ms-electron-"));
  cleanup.push(world);
  const root = NodePath.join(world, "root");
  const base = NodePath.join(root, "mailspring");
  const outside = NodePath.join(world, "outside");
  const asarFile = NodePath.join(world, "default_app.asar");
  await NodeFSP.writeFile(asarFile, tinyAsar());
  await NodeFSP.mkdir(base, { recursive: true });
  await NodeFSP.mkdir(outside, { recursive: true });
  return { world, root, base, outside, asarFile };
}

/**
 * Runs inside Electron as a plain Node (`ELECTRON_RUN_AS_NODE`), where the asar-aware fs is
 * active. It imports the production module and drives `createMailspringApp` with a fake runner
 * that stands in for git, npm and codesign.
 */
const DRIVER = `
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const input = JSON.parse(process.env.MS_CASE);
const { createMailspringApp } = await import(input.moduleUrl);
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const ENGINE = "fake-sync-engine";
const nodeBin = await fs.mkdtemp(path.join(os.tmpdir(), "ms-driver-node-"));
await fs.writeFile(path.join(nodeBin, "node"), "");
await fs.writeFile(path.join(nodeBin, "npm"), "");
const mods = await fs.mkdtemp(path.join(os.tmpdir(), "ms-driver-mods-"));
await fs.writeFile(path.join(mods, "001-standalone.patch"), "");
const release = {
  version: "9.9.9", repo: "unused", commit: "c".repeat(40), license: "GPL-3.0", electron: "0",
  syncRepo: "unused", syncCommit: "0".repeat(40), syncBinarySha256: sha(ENGINE), basePatchSha256: sha(""),
};
const plain = process.getBuiltinModule("node:original-fs").promises;
const asarCopy = (to) => plain.mkdir(path.dirname(to), { recursive: true }).then(() => plain.copyFile(input.asar, to));
const asarPath = (dir) => path.join(dir, ...input.asarParts);
const runner = {
  execFile: async (file, args, options) => {
    const name = path.basename(file);
    if (name === "git" && args[0] === "clone") await fs.mkdir(args.at(-1), { recursive: true });
    if (name === "git" && args[0] === "rev-parse") return { stdout: release.commit + "\\n", stderr: "" };
    if (name === "node" && args[0] === "--version") return { stdout: "v22.24.0\\n", stderr: "" };
    if (name === "npm") {
      const cwd = options.cwd;
      await fs.mkdir(path.join(cwd, "app", "node_modules"), { recursive: true });
      await fs.writeFile(path.join(cwd, "app", "mailsync"), ENGINE);
      await asarCopy(asarPath(cwd));
      if (input.failBuild) throw new Error("npm exploded");
    }
    return { stdout: "", stderr: "" };
  },
  spawn: () => ({ pid: undefined }),
  fetchImpl: async () => new Response("unused", { status: 500 }),
  nodeSearch: async () => [nodeBin],
  modsDir: () => mods,
  freePort: async () => 41234,
  settleMs: 0,
};
const app = createMailspringApp(input.root, true, runner, release);
const result = { steps: [] };
for (const step of input.steps) {
  try {
    if (step.op === "control") {
      await fs.rm(step.path, { recursive: true, force: true });
      result.steps.push({ op: step.op, ok: true });
    } else {
      const status = await (step.op === "remove" ? app.remove({ deleteData: step.deleteData === true }) : app[step.op]());
      result.steps.push({ op: step.op, ok: true, installed: status.installed });
    }
  } catch (error) {
    result.steps.push({ op: step.op, ok: false, code: error.code, message: String(error.message).slice(0, 300) });
  }
}
console.log("MS_RESULT " + JSON.stringify(result));
await fs.rm(nodeBin, { recursive: true, force: true });
await fs.rm(mods, { recursive: true, force: true });
`;

interface Step {
  readonly op: "install" | "remove" | "control";
  readonly deleteData?: boolean;
  readonly path?: string;
}

interface StepResult {
  readonly op: string;
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly installed?: boolean;
}

async function drive(
  world: Awaited<ReturnType<typeof makeWorld>>,
  steps: readonly Step[],
  options: { failBuild?: boolean } = {},
) {
  if (!electronBinary) throw new Error("Electron is not installed.");
  const { stdout } = await execFile(electronBinary, ["--input-type=module", "-e", DRIVER], {
    timeout: 60_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: world.world,
      TMPDIR: world.world,
      ELECTRON_RUN_AS_NODE: "1",
      MS_CASE: JSON.stringify({
        moduleUrl,
        root: world.root,
        asar: world.asarFile,
        asarParts: ASAR,
        steps,
        failBuild: options.failBuild === true,
      }),
    },
  });
  const line = stdout.split("\n").find((entry) => entry.startsWith("MS_RESULT "));
  if (!line) throw new Error(`Driver printed no result: ${stdout.slice(0, 500)}`);
  return (JSON.parse(line.slice("MS_RESULT ".length)) as { steps: StepResult[] }).steps;
}

// Mailspring installs on Apple silicon Macs only, and CI's Linux runner has no Electron GUI libraries.
// oxlint-disable-next-line t3code/no-global-process-runtime -- Test gate on the host OS, outside Effect.
describe.skipIf(!electronBinary || NodeOS.platform() !== "darwin")(
  "MailspringApp in the real Electron runtime",
  () => {
    it("shows the problem: Electron's own fs cannot delete a tree holding an asar", async () => {
      const world = await makeWorld();
      const tree = NodePath.join(world.base, "control");
      await put(tree, ["Contents", "Resources", "default_app.asar"], tinyAsar());
      const [step] = await drive(world, [{ op: "control", path: tree }]);
      expect(step).toMatchObject({ ok: false, code: "ENOTEMPTY" });
    });

    it("removes managed Mac bundles, backups and staging with real app.asar files", async () => {
      if (!electronBinary) throw new Error("Electron is not installed.");
      const { world, root } = await makeWorld();
      const paths = ["OpenWhispr.app", "OpenWhispr.app.prev-test", ".install-test"].map((name) =>
        NodePath.join(root, name),
      );
      for (const path of paths) await put(path, ["Contents", "Resources", "app.asar"], tinyAsar());
      const bundleModule = new URL("./NativeBundle.ts", import.meta.url).href;
      const script = `
        import { uninstallBundle, removeBundleTree } from ${JSON.stringify(bundleModule)};
        const [app, backup, staging] = ${JSON.stringify(paths)};
        await uninstallBundle(app);
        await uninstallBundle(app);
        await removeBundleTree(backup);
        await removeBundleTree(staging);
      `;
      await execFile(electronBinary, ["--input-type=module", "-e", script], {
        env: { HOME: world, TMPDIR: world, ELECTRON_RUN_AS_NODE: "1" },
      });
      expect(await NodeFSP.readdir(root)).toEqual(["mailspring"]);
    });

    it("removes a source build holding default_app.asar and keeps the profile", async () => {
      const world = await makeWorld();
      const source = NodePath.join(world.base, "source");
      const staging = NodePath.join(world.base, "source-staging");
      await put(source, ASAR, tinyAsar());
      await put(source, ["app", "mailsync"]);
      await put(staging, ASAR, tinyAsar());
      const sentinel = await put(world.base, ["profile", "mail.sqlite"], "mail");

      const [step] = await drive(world, [{ op: "remove" }]);

      expect(step).toMatchObject({ ok: true, installed: false });
      expect(await present(source)).toBe(false);
      expect(await present(staging)).toBe(false);
      expect(await NodeFSP.readFile(sentinel, "utf8")).toBe("mail");
    });

    it("deletes the profile only when asked", async () => {
      const world = await makeWorld();
      await put(world.base, ["source", ...ASAR], tinyAsar());
      const sentinel = await put(world.base, ["profile", "mail.sqlite"], "mail");

      await drive(world, [{ op: "remove", deleteData: true }]);

      expect(await present(sentinel)).toBe(false);
      expect(await present(NodePath.join(world.base, "profile"))).toBe(false);
    });

    it("installs, removes and reinstalls without leftovers or profile loss", async () => {
      const world = await makeWorld();
      const sentinel = await put(world.base, ["profile", "mail.sqlite"], "mail");

      const steps = await drive(world, [
        { op: "install" },
        { op: "remove" },
        { op: "install" },
        { op: "install" },
        { op: "remove" },
      ]);

      expect(steps.map((step) => [step.op, step.ok, step.installed])).toEqual([
        ["install", true, true],
        ["remove", true, false],
        ["install", true, true],
        ["install", true, true],
        ["remove", true, false],
      ]);
      expect(await present(NodePath.join(world.base, "source"))).toBe(false);
      expect(await present(NodePath.join(world.base, "source-staging"))).toBe(false);
      expect(await NodeFSP.readFile(sentinel, "utf8")).toBe("mail");
    });

    it("reinstalls over a broken source left behind by the old removal", async () => {
      const world = await makeWorld();
      const source = NodePath.join(world.base, "source");
      await put(source, ASAR, tinyAsar());
      await put(world.base, ["source-staging", ...ASAR], tinyAsar());
      const sentinel = await put(world.base, ["profile", "mail.sqlite"], "mail");

      const [step] = await drive(world, [{ op: "install" }]);

      expect(step).toMatchObject({ ok: true, installed: true });
      expect(await present(NodePath.join(source, "app", "mailsync"))).toBe(true);
      expect(await present(NodePath.join(world.base, "source-staging"))).toBe(false);
      expect(await NodeFSP.readFile(sentinel, "utf8")).toBe("mail");
    });

    it("cleans a failed staging build and reports the build error, not the cleanup", async () => {
      const world = await makeWorld();
      const sentinel = await put(world.base, ["profile", "mail.sqlite"], "mail");

      const [step] = await drive(world, [{ op: "install" }], { failBuild: true });

      expect(step?.ok).toBe(false);
      expect(step?.message).toContain("npm exploded");
      expect(await present(NodePath.join(world.base, "source-staging"))).toBe(false);
      expect(await present(NodePath.join(world.base, "source"))).toBe(false);
      expect(await NodeFSP.readFile(sentinel, "utf8")).toBe("mail");
    });

    it("never follows symlinks out of the build directories", async () => {
      const world = await makeWorld();
      const outsideFile = await put(world.outside, ["keep.txt"], "keep");
      const outsideAsar = await put(world.outside, ["outside.asar"], tinyAsar());
      const source = NodePath.join(world.base, "source");
      await put(source, ASAR, tinyAsar());
      await NodeFSP.symlink(world.outside, NodePath.join(source, "link-to-dir"));
      await NodeFSP.symlink(outsideAsar, NodePath.join(source, "link-to.asar"));
      await NodeFSP.symlink(outsideFile, NodePath.join(source, "link-to-file"));
      const staging = NodePath.join(world.base, "source-staging");
      await NodeFSP.mkdir(staging, { recursive: true });
      await NodeFSP.symlink(world.outside, NodePath.join(staging, "link-to-dir"));

      const [step] = await drive(world, [{ op: "remove" }]);

      expect(step?.ok).toBe(true);
      expect(await present(source)).toBe(false);
      expect(await present(staging)).toBe(false);
      expect(await NodeFSP.readFile(outsideFile, "utf8")).toBe("keep");
      expect(NodeFS.readFileSync(outsideAsar).length).toBe(tinyAsar().length);
    });

    it("unlinks a source directory that is itself a symlink and leaves its target alone", async () => {
      const world = await makeWorld();
      const target = NodePath.join(world.outside, "elsewhere");
      const targetFile = await put(target, ["app", "mailsync"], "keep");
      await put(target, ASAR, tinyAsar());
      await NodeFSP.symlink(target, NodePath.join(world.base, "source"));

      const [step] = await drive(world, [{ op: "remove" }]);

      expect(step?.ok).toBe(true);
      expect(await present(NodePath.join(world.base, "source"))).toBe(false);
      expect(await NodeFSP.readFile(targetFile, "utf8")).toBe("keep");
      expect(await present(NodePath.join(target, ...ASAR))).toBe(true);
    });
  },
);
