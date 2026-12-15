// @effect-diagnostics nodeBuiltinImport:off -- Unit tests drive a real git fixture in temp directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createMailspringApp,
  type MailspringRelease,
  type MailspringRunner,
} from "./MailspringApp.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cleanup: string[] = [];

async function tempDir(name: string) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${name}-`));
  cleanup.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

const sha = (text: string | Buffer) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const ENGINE = "fake-sync-engine";

async function git(cwd: string, ...args: string[]) {
  return (await execFile("git", args, { cwd })).stdout.trim();
}

async function makeFixture() {
  const upstream = await tempDir("ms-upstream");
  await git(upstream, "init", "-q", "-b", "main");
  await git(upstream, "config", "user.email", "t@example.test");
  await git(upstream, "config", "user.name", "t");
  await NodeFSP.mkdir(NodePath.join(upstream, "app", "src"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(upstream, "app", "internal_packages", "onboarding"), {
    recursive: true,
  });
  await NodeFSP.writeFile(
    NodePath.join(upstream, "app", "src", "updater.ts"),
    "export const on = true;\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(upstream, "app", "internal_packages", "onboarding", "store.ts"),
    "export {};\n",
  );
  await NodeFSP.mkdir(NodePath.join(upstream, "app", "dot-mailspring"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(upstream, "app", "dot-mailspring", "config.json"),
    JSON.stringify({ "*": { env: "production", core: { themes: ["ui-light"] } } }),
  );
  await NodeFSP.writeFile(NodePath.join(upstream, "app", "package-lock.json"), "{}\n");
  await NodeFSP.writeFile(NodePath.join(upstream, "package-lock.json"), "{}\n");
  await git(upstream, "add", "-A");
  await git(upstream, "commit", "-q", "-m", "init");
  await git(upstream, "tag", "9.9.9");
  const commit = await git(upstream, "rev-parse", "HEAD");

  const work = await tempDir("ms-patch-work");
  await execFile("git", ["clone", "-q", upstream, work]);
  await NodeFSP.writeFile(
    NodePath.join(work, "app", "src", "updater.ts"),
    "export const on = false;\n",
  );
  const patch = (await git(work, "diff")) + "\n";

  const mods = await tempDir("ms-mods");
  await NodeFSP.writeFile(NodePath.join(mods, "001-standalone.patch"), patch);
  const pkg = NodePath.join(mods, "keyboard-triage");
  await NodeFSP.mkdir(NodePath.join(pkg, "lib"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(pkg, "package.json"), '{"name":"keyboard-triage"}');
  await NodeFSP.writeFile(NodePath.join(pkg, "lib", "main.js"), "exports.activate = () => {};\n");

  const release: MailspringRelease = {
    version: "9.9.9",
    repo: upstream,
    commit,
    license: "GPL-3.0",
    electron: "0.0.0",
    syncRepo: "https://example.test/sync",
    syncCommit: "0".repeat(40),
    syncBinarySha256: sha(ENGINE),
    basePatchSha256: sha(patch),
  };
  return { upstream, mods, release, patch };
}

async function makeRunner(mods: string, overrides: Partial<MailspringRunner> = {}) {
  const nodeBin = await tempDir("ms-node");
  await NodeFSP.writeFile(NodePath.join(nodeBin, "node"), "");
  await NodeFSP.writeFile(NodePath.join(nodeBin, "npm"), "");
  const calls: string[] = [];
  const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  const runner: MailspringRunner = {
    execFile: async (file, args, options) => {
      calls.push(`${NodePath.basename(file)} ${args.join(" ")}`);
      if (file === "git") return execFile("git", [...args], { cwd: options?.cwd });
      if (file.endsWith("/node") && args[0] === "--version")
        return { stdout: "v22.24.0\n", stderr: "" };
      if (file.endsWith("/npm")) {
        const cwd = options?.cwd ?? "";
        await NodeFSP.writeFile(NodePath.join(cwd, "app", "mailsync"), ENGINE);
        await NodeFSP.mkdir(NodePath.join(cwd, "app", "node_modules"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(cwd, "package-lock.json"), '{"noise":true}\n');
        return { stdout: "", stderr: "" };
      }
      if (file.endsWith("/node")) {
        const cwd = options?.cwd ?? "";
        await NodeFSP.mkdir(
          NodePath.join(
            cwd,
            "node_modules",
            "electron",
            "dist",
            "Electron.app",
            "Contents",
            "MacOS",
          ),
          { recursive: true },
        );
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: (file, args, options) => {
      spawned.push({ file, args, env: options.env });
      return { pid: process.pid };
    },
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    nodeSearch: async () => [nodeBin],
    modsDir: () => mods,
    freePort: async () => 41_234,
    settleMs: 0,
    ...overrides,
  };
  return { runner, calls, spawned };
}

describe("MailspringApp", () => {
  it("builds from the pinned commit, applies the reviewed patch and verifies the engine", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner, calls } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);

    const before = await app.status();
    expect(before.installed).toBe(false);

    const status = await app.install();
    expect(status.installed).toBe(true);
    expect(status.engineVerified).toBe(true);
    expect(status.sourceChanged).toBe(false);
    expect(status.commit).toBe(release.commit);
    expect(
      await NodeFSP.readFile(NodePath.join(app.sourceDir, "app", "src", "updater.ts"), "utf8"),
    ).toBe("export const on = false;\n");
    expect(await NodeFSP.readFile(NodePath.join(app.sourceDir, "package-lock.json"), "utf8")).toBe(
      "{}\n",
    );
    expect(NodePath.relative(root, app.sourceDir)).toContain("mailspring");
    expect(calls.some((call) => call.startsWith("npm install"))).toBe(true);
  });

  it("refuses a checkout that is not the pinned commit and leaves nothing behind", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, { ...release, commit: "f".repeat(40) });

    await expect(app.install()).rejects.toThrow(/pinned release commit/);
    expect((await app.status()).installed).toBe(false);
    await expect(
      NodeFSP.stat(NodePath.join(root, "mailspring", "source-staging")),
    ).rejects.toThrow();
  });

  it("refuses a patch that does not match its reviewed checksum", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      basePatchSha256: "0".repeat(64),
    });
    await expect(app.install()).rejects.toThrow(/reviewed checksum/);
  });

  it("never builds stock Mailspring when the bundled patch or mod is missing", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const missing = await tempDir("ms-no-mods");
    const none = createMailspringApp(
      root,
      true,
      (await makeRunner(missing, { modsDir: () => undefined })).runner,
      release,
    );
    await expect(none.install()).rejects.toThrow(/patch is missing/);
    const empty = createMailspringApp(
      await tempDir("ms-root"),
      true,
      (await makeRunner(missing)).runner,
      release,
    );
    await expect(empty.install()).rejects.toThrow(/patch is missing/);
    expect((await empty.status()).installed).toBe(false);

    const app = createMailspringApp(
      await tempDir("ms-root"),
      true,
      (await makeRunner(mods)).runner,
      release,
    );
    await app.install();
    await NodeFSP.writeFile(
      NodePath.join(app.sourceDir, "app", "src", "updater.ts"),
      "local edit\n",
    );
    const gone = createMailspringApp(
      NodePath.dirname(NodePath.dirname(app.sourceDir)),
      true,
      (await makeRunner(missing)).runner,
      release,
    );
    await expect(gone.revertSource()).rejects.toThrow(/patch is missing/);
    expect(
      await NodeFSP.readFile(NodePath.join(app.sourceDir, "app", "src", "updater.ts"), "utf8"),
    ).toBe("local edit\n");
    await expect(gone.setMod(true)).rejects.toThrow(/mod is missing/);
  });

  it("refuses an engine binary that does not match the pin", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      syncBinarySha256: "1".repeat(64),
    });
    await expect(app.install()).rejects.toThrow(/sync engine did not match/);
    expect((await app.status()).installed).toBe(false);
  });

  it("turns the keyboard mod on and off by adding and removing one package", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();

    const target = NodePath.join(app.profileDir, "packages", "keyboard-triage", "lib", "main.js");
    expect((await app.status()).modEnabled).toBe(false);
    expect((await app.setMod(true)).modEnabled).toBe(true);
    await expect(NodeFSP.stat(target)).resolves.toBeTruthy();
    expect((await app.setMod(false)).modEnabled).toBe(false);
    await expect(NodeFSP.stat(target)).rejects.toThrow();
  });

  it("launches Electron against the private profile and flags a restart for later changes", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner, spawned } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();

    const status = await app.launch({ modEnabled: true });
    expect(spawned).toHaveLength(1);
    const launch = spawned[0]!;
    expect(launch.args).toEqual([
      NodePath.join(app.sourceDir, "app"),
      "--dev",
      "--config-dir-path",
      app.profileDir,
    ]);
    expect("ELECTRON_RUN_AS_NODE" in launch.env).toBe(false);
    expect(status.running).toBe(true);
    expect(status.modEnabled).toBe(true);
    expect(status.restartNeeded).toBe(false);

    expect((await app.setMod(false)).restartNeeded).toBe(true);
    await app.launch();
    expect(spawned).toHaveLength(1);
  });

  it("opens local agent access read-only on a loopback port and never reports the token", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();

    const status = await app.setAgents(true);
    expect(status.agentsEnabled).toBe(true);
    expect(status.agentsPort).toBe(41_234);
    const config = JSON.parse(
      await NodeFSP.readFile(NodePath.join(app.profileDir, "config.json"), "utf8"),
    );
    expect(config["*"].core.mcp).toMatchObject({
      enabled: true,
      accessLevel: "read-only",
      port: 41_234,
    });
    expect(config["*"].core.mcp.token).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(status)).not.toContain(config["*"].core.mcp.token);
    expect(config["*"].env).toBe("production");
    expect(config["*"].core.themes).toEqual(["ui-light"]);

    await app.launch();
    await expect(app.setAgents(false)).rejects.toThrow(/Close Mailspring/);
  });

  it("detects local source edits and reverts to the pinned source plus the patch", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();

    const file = NodePath.join(app.sourceDir, "app", "src", "updater.ts");
    await NodeFSP.writeFile(file, "export const on = 'edited';\n");
    await NodeFSP.writeFile(NodePath.join(app.sourceDir, "app", "src", "extra.ts"), "export {};\n");
    expect((await app.status()).sourceChanged).toBe(true);

    const reverted = await app.revertSource();
    expect(reverted.sourceChanged).toBe(false);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("export const on = false;\n");
    await expect(
      NodeFSP.stat(NodePath.join(app.sourceDir, "app", "src", "extra.ts")),
    ).rejects.toThrow();
  });

  it("removes the build but keeps the mail profile unless asked to delete it", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    await app.setMod(true);

    expect((await app.remove()).installed).toBe(false);
    await expect(NodeFSP.stat(NodePath.join(app.profileDir, "packages"))).resolves.toBeTruthy();
    await app.remove({ deleteData: true });
    await expect(NodeFSP.stat(app.profileDir)).rejects.toThrow();
  });

  it("removes only its own build directories and never follows symlinks out of them", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const outside = await tempDir("ms-outside");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    const keep = NodePath.join(outside, "keep.txt");
    await NodeFSP.writeFile(keep, "keep");
    await NodeFSP.symlink(outside, NodePath.join(app.sourceDir, "link-to-dir"));
    await NodeFSP.symlink(keep, NodePath.join(app.sourceDir, "link-to-file"));
    await NodeFSP.mkdir(NodePath.join(root, "mailspring", "source-staging"), { recursive: true });
    await NodeFSP.symlink(outside, NodePath.join(root, "mailspring", "source-staging", "link"));
    await NodeFSP.mkdir(app.profileDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(app.profileDir, "mail.sqlite"), "mail");

    await app.remove();

    await expect(NodeFSP.stat(app.sourceDir)).rejects.toThrow();
    await expect(
      NodeFSP.stat(NodePath.join(root, "mailspring", "source-staging")),
    ).rejects.toThrow();
    expect(await NodeFSP.readFile(keep, "utf8")).toBe("keep");
    expect(await NodeFSP.readFile(NodePath.join(app.profileDir, "mail.sqlite"), "utf8")).toBe(
      "mail",
    );
  });

  it("refuses to delete through a profile folder that is a symlink to elsewhere", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const outside = await tempDir("ms-outside");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    const keep = NodePath.join(outside, "keyboard-triage", "keep.txt");
    await NodeFSP.mkdir(NodePath.dirname(keep), { recursive: true });
    await NodeFSP.writeFile(keep, "keep");
    await NodeFSP.mkdir(app.profileDir, { recursive: true });
    await NodeFSP.symlink(outside, NodePath.join(app.profileDir, "packages"));

    await expect(app.setMod(false)).rejects.toThrow(/outside the Mailspring folder/);

    expect(await NodeFSP.readFile(keep, "utf8")).toBe("keep");
  });

  it("clears staging after a failed build and reports the build error", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const base = await makeRunner(mods);
    const runner: MailspringRunner = {
      ...base.runner,
      execFile: async (file, args, options) => {
        const result = await base.runner.execFile(file, args, options);
        if (file.endsWith("/npm")) throw new Error("npm exploded");
        return result;
      },
    };
    const app = createMailspringApp(root, true, runner, release);

    await expect(app.install()).rejects.toThrow(/npm exploded/);

    await expect(
      NodeFSP.stat(NodePath.join(root, "mailspring", "source-staging")),
    ).rejects.toThrow();
    expect((await app.status()).installed).toBe(false);
  });

  it("reports unsupported hosts and refuses to install there", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, false, runner, release);
    expect((await app.status()).supported).toBe(false);
    await expect(app.install()).rejects.toThrow(/Apple silicon/);
  });
});
