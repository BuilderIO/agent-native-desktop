// oxlint-disable effecttsgo/node-builtin-import -- Unit tests drive a real git fixture in temp directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeSqlite from "node:sqlite";
import * as NodeNet from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  callMailspringReadTool,
  resolveMailspringAgentLink,
  type MailspringProbe,
} from "@t3tools/shared/mailspringLocalAgents";
import {
  createMailspringApp,
  MAILSPRING_RELEASE,
  readMailspringKeyboardModPackage,
  readMailspringModPackage,
  type MailspringRelease,
  type MailspringRunner,
} from "./MailspringApp.ts";
import { readModPackage } from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cleanup: string[] = [];

async function tempDir(name: string) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${name}-`));
  cleanup.push(dir);
  return dir;
}

const killers: Array<() => void> = [];

afterEach(async () => {
  for (const kill of killers.splice(0)) kill();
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

  const modsRoot = await tempDir("ms-mods");
  const mods = NodePath.join(modsRoot, "mailspring");
  await NodeFSP.mkdir(mods, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(mods, "001-standalone.patch"), patch);
  const pkg = NodePath.join(mods, "keyboard-triage");
  await NodeFSP.mkdir(NodePath.join(pkg, "assets"), { recursive: true });
  const iconSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>\n';
  await NodeFSP.writeFile(NodePath.join(pkg, "assets", "icon.svg"), iconSvg);
  await NodeFSP.writeFile(
    NodePath.join(pkg, "mod.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "keyboard-triage",
      app: "mailspring",
      title: "Keyboard palette",
      summary: "Find mail commands from your keyboard.",
      description: "Press Cmd+Shift+P to run mail commands.",
      base: commit,
      version: 1,
      defaultOn: false,
      icon: "assets/icon.svg",
      promoTile: "assets/icon.svg",
      screenshots: ["assets/icon.svg"],
      author: "Agent Native",
      kind: "extension",
      metadata: { packageVersion: "1.0.0" },
    }),
  );
  await NodeFSP.writeFile(NodePath.join(pkg, "README.md"), "# Keyboard palette\n\nFixture.\n");
  await NodeFSP.writeFile(
    NodePath.join(pkg, "changes.patch"),
    [
      "diff --git a/lib/main.js b/lib/main.js",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/lib/main.js",
      "@@ -0,0 +1,1 @@",
      "+exports.activate = () => {};",
      "diff --git a/package.json b/package.json",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/package.json",
      "@@ -0,0 +1,1 @@",
      '+{"name":"keyboard-triage"}',
      "",
    ].join("\n"),
  );
  const pkgInfo = readModPackage(pkg);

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
    supersededPatchSha256: [],
    modPackageDigest: pkgInfo.digest,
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

const REVIEWED_PATCH = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/mailspring/001-standalone.patch",
);
const REVIEWED_KEYBOARD_MOD = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/mailspring/keyboard-triage",
);
const REVIEWED_SMART_FOLLOWUPS_MOD = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/mailspring/mailspring-smart-followups",
);

describe("the reviewed Mailspring patch", () => {
  it("matches the checksum the launcher pins", async () => {
    expect(sha(await NodeFSP.readFile(REVIEWED_PATCH))).toBe(MAILSPRING_RELEASE.basePatchSha256);
  });

  it("validates the reviewed keyboard-triage unified mod package and matches its pinned digest", () => {
    const pkg = readMailspringKeyboardModPackage(REVIEWED_KEYBOARD_MOD, MAILSPRING_RELEASE);
    expect(pkg.manifest).toMatchObject({
      schemaVersion: 1,
      id: "keyboard-triage",
      app: "mailspring",
      base: MAILSPRING_RELEASE.commit,
      defaultOn: false,
      kind: "extension",
    });
    expect(pkg.digest).toBe(MAILSPRING_RELEASE.modPackageDigest);
    expect(pkg.manifest.screenshots).toHaveLength(2);
  });

  it("validates the reviewed mailspring-smart-followups unified mod package and matches its pinned digest", () => {
    const pkg = readMailspringModPackage(
      REVIEWED_SMART_FOLLOWUPS_MOD,
      "mailspring-smart-followups",
      MAILSPRING_RELEASE,
    );
    expect(pkg.manifest).toMatchObject({
      schemaVersion: 1,
      id: "mailspring-smart-followups",
      app: "mailspring",
      base: MAILSPRING_RELEASE.commit,
      defaultOn: false,
      kind: "extension",
    });
    expect(pkg.digest).toBe(MAILSPRING_RELEASE.smartFollowupsPackageDigest);
    expect(pkg.manifest.screenshots).toHaveLength(2);
  });

  it("keeps test emails, login items, link handlers and crash uploads off", async () => {
    const added = (await NodeFSP.readFile(REVIEWED_PATCH, "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .join("\n");
    expect(added).toContain("smtp_verification = 'login'");
    expect(added).toContain("never register this app as a login item");
    expect(added).toContain("} else if (process.platform !== 'darwin') {");
    const removed = (await NodeFSP.readFile(REVIEWED_PATCH, "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("-") && !line.startsWith("---"))
      .join("\n");
    expect(removed).toContain("this._startCrashReporter();");
  });
});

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

  it("turns the keyboard mod on and off by materializing and removing one package", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();

    const target = NodePath.join(app.profileDir, "packages", "keyboard-triage", "lib", "main.js");
    expect((await app.status()).modEnabled).toBe(false);
    expect((await app.status()).modVersion).toBe("1.0.0");
    expect((await app.setMod(true)).modEnabled).toBe(true);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("exports.activate = () => {};\n");
    expect((await app.setMod(false)).modEnabled).toBe(false);
    await expect(NodeFSP.stat(target)).rejects.toThrow();
  });

  it("materializes all six extension files from the real keyboard-triage package", async () => {
    const { release } = await makeFixture();
    const root = await tempDir("ms-root");
    const realModsDir = NodePath.dirname(REVIEWED_KEYBOARD_MOD);
    const { runner } = await makeRunner(realModsDir);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      commit: MAILSPRING_RELEASE.commit,
      modPackageDigest: MAILSPRING_RELEASE.modPackageDigest,
    });

    expect((await app.setMod(true)).modEnabled).toBe(true);
    const installedDir = NodePath.join(app.profileDir, "packages", "keyboard-triage");
    for (const rel of [
      "package.json",
      "keymaps/keyboard-triage.json",
      "lib/commands.js",
      "lib/main.js",
      "lib/palette.js",
      "styles/keyboard-triage.less",
    ]) {
      await expect(NodeFSP.stat(NodePath.join(installedDir, rel))).resolves.toBeTruthy();
    }
    const pkgJson = JSON.parse(
      await NodeFSP.readFile(NodePath.join(installedDir, "package.json"), "utf8"),
    ) as { name: string; version: string };
    expect(pkgJson.name).toBe("keyboard-triage");
    expect(pkgJson.version).toBe("2.0.0");
    const mainJs = await NodeFSP.readFile(NodePath.join(installedDir, "lib", "main.js"), "utf8");
    expect(mainJs).toContain('height: "auto"');
    const commandsMod = await import(NodePath.join(installedDir, "lib", "commands.js"));
    const liveKeymaps = {
      getBindingsForCommand: (cmd: string) =>
        ({
          "core:archive-item": ["e"],
          "application:new-message": ["c", "mod+n"],
          "core:snooze-item": [],
        })[cmd] ?? [],
    };
    const archive = commandsMod.COMMANDS.find(
      (c: { command: string }) => c.command === "core:archive-item",
    );
    const compose = commandsMod.COMMANDS.find(
      (c: { command: string }) => c.command === "keyboard-triage:compose",
    );
    const snooze = commandsMod.COMMANDS.find(
      (c: { command: string }) => c.command === "core:snooze-item",
    );
    expect(commandsMod.resolveShortcutKeys(archive, liveKeymaps, "darwin")).toEqual(["E"]);
    expect(commandsMod.resolveShortcutKeys(compose, liveKeymaps, "darwin")).toEqual(["C"]);
    expect(commandsMod.resolveShortcutKeys(snooze, liveKeymaps, "darwin")).toEqual([]);
    expect(commandsMod.formatKeystroke("mod+z", "darwin")).toEqual(["⌘Z"]);
    expect(commandsMod.formatKeystroke("g i", "darwin")).toEqual(["G", "I"]);
    await expect(NodeFSP.stat(NodePath.join(installedDir, "mod.json"))).rejects.toThrow();
    await expect(NodeFSP.stat(NodePath.join(installedDir, "changes.patch"))).rejects.toThrow();
  });

  it("materializes and cleanly removes mailspring-smart-followups without disturbing keyboard-triage", async () => {
    const { release } = await makeFixture();
    const root = await tempDir("ms-root");
    const realModsDir = NodePath.dirname(REVIEWED_SMART_FOLLOWUPS_MOD);
    const { runner } = await makeRunner(realModsDir);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      commit: MAILSPRING_RELEASE.commit,
      modPackageDigest: MAILSPRING_RELEASE.modPackageDigest,
      smartFollowupsPackageDigest: MAILSPRING_RELEASE.smartFollowupsPackageDigest,
    });

    const both = await app
      .setMod(true, "keyboard-triage")
      .then(() => app.setMod(true, "mailspring-smart-followups"));
    expect(both.modEnabled).toBe(true);
    expect(both.smartFollowupsEnabled).toBe(true);

    const installedDir = NodePath.join(app.profileDir, "packages", "mailspring-smart-followups");
    for (const rel of [
      "package.json",
      "lib/followup-engine.js",
      "lib/followup-header.js",
      "lib/main.js",
      "lib/thread-followup-pill.js",
      "styles/smart-followups.less",
    ]) {
      await expect(NodeFSP.stat(NodePath.join(installedDir, rel))).resolves.toBeTruthy();
    }

    const afterDisable = await app.setMod(false, "mailspring-smart-followups");
    expect(afterDisable.smartFollowupsEnabled).toBe(false);
    expect(afterDisable.modEnabled).toBe(true);
    await expect(NodeFSP.stat(installedDir)).rejects.toThrow();
  });

  it("splits only inbox conversations using the latest cached non-draft and stacks with all mods", async () => {
    const id = "mailspring-split-inbox";
    const { runner } = await makeRunner(NodePath.dirname(REVIEWED_PATCH));
    const app = createMailspringApp(await tempDir("ms-root"), true, runner);
    await app.setMod(true);
    await app.setMod(true, "mailspring-smart-followups");
    await app.setMod(true, "mailspring-check-recipients");
    expect((await app.setMod(true, id)).splitInboxEnabled).toBe(true);
    const { partition } = await import(
      NodePath.join(app.profileDir, "packages", id, "lib", "inbox.js")
    );
    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      db.exec(
        "CREATE TABLE Message(id INTEGER PRIMARY KEY, threadId TEXT, date INTEGER, draft INTEGER, data TEXT)",
      );
      const insert = db.prepare("INSERT INTO Message VALUES(NULL, ?, ?, ?, ?)");
      insert.run("newsletter", 1, 0, JSON.stringify({ hListUnsub: "<mailto:leave@example.org>" }));
      insert.run("newsletter", 2, 1, "{}");
      insert.run("reply", 1, 0, JSON.stringify({ headers: { Precedence: "list" } }));
      insert.run("reply", 2, 0, "{}");
      insert.run("bulk", 1, 0, JSON.stringify({ headers: { Precedence: " BULK " } }));
      insert.run("club", 1, 0, JSON.stringify({ headers: { "List-Id": "club.example" } }));
      insert.run(
        "unknown",
        1,
        0,
        JSON.stringify({ subject: "Newsletter", headers: { Precedence: "normal" } }),
      );
      insert.run("sent", 1, 0, JSON.stringify({ hListUnsub: "unsubscribe" }));
      const query = {
        clone: () => query,
        offset: () => query,
        limit: () => query,
        idsOnly: () => query,
        sql: () =>
          "SELECT DISTINCT threadId AS id FROM Message WHERE threadId != 'sent' UNION SELECT 'missing'",
      };
      const result = await partition(
        {
          _query: (sql: string) => {
            expect(sql.startsWith("SELECT")).toBe(true);
            return db.prepare(sql).all();
          },
        },
        query,
      );
      expect(result.total).toBe(6);
      expect(result.lists.sort()).toEqual(["bulk", "club", "newsletter"]);
    } finally {
      db.close();
    }
    expect(await app.setMod(false, id)).toMatchObject({
      splitInboxEnabled: false,
      modEnabled: true,
      smartFollowupsEnabled: true,
      checkRecipientsEnabled: true,
    });
  });

  it("checks the live Reply All audience and switches only the address fields", async () => {
    const id = "mailspring-check-recipients";
    const mods = NodePath.dirname(REVIEWED_PATCH);
    const pkg = readMailspringModPackage(NodePath.join(mods, id), id);
    expect(pkg.digest).toBe(MAILSPRING_RELEASE.checkRecipientsPackageDigest);

    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(await tempDir("ms-root"), true, runner);
    expect(await app.setMod(true, id)).toMatchObject({
      checkRecipientsEnabled: true,
      smartFollowupsEnabled: false,
      modEnabled: false,
    });
    const dir = NodePath.join(app.profileDir, "packages", id);
    const { replyGroup, senderOnly } = await import(NodePath.join(dir, "lib", "recipients.js"));
    const contact = (email: string) => ({ email, isMe: () => false });
    const sender = contact("reply@example.com");
    const to = [sender];
    const cc = ["a@example.com", "b@example.com", "c@example.com"].map(contact);
    const draft = { threadId: "thread", replyToHeaderMessageId: "parent", to, cc, bcc: [] };
    const parent = {
      threadId: draft.threadId,
      headerMessageId: draft.replyToHeaderMessageId,
      isFromMe: () => false,
      participantsForReply: () => ({ to, cc: [] }),
      participantsForReplyAll: () => ({ to, cc }),
    };
    expect(replyGroup(draft).size).toBe(4);
    expect(replyGroup({ ...draft, cc: [], bcc: [contact("REPLY@example.com")] })).toBeNull();
    expect(replyGroup({ ...draft, cc: cc.slice(0, 2) })).toBeNull();
    expect(replyGroup({ ...draft, replyToHeaderMessageId: null })).toBeNull();
    expect(replyGroup({ ...draft, forwardedHeaderMessageId: "forward" })).toBeNull();
    const mixed = { ...draft, cc: [contact("alex@studio.example")] };
    expect(replyGroup(mixed).size).toBe(2);
    expect(senderOnly(mixed, parent)).toBeNull();
    expect(senderOnly(mixed, { ...parent, participantsForReplyAll: () => mixed })).toEqual({
      to,
      cc: [],
      bcc: [],
    });
    expect(senderOnly(draft, { ...parent, headerMessageId: "stale" })).toBeNull();
    expect(senderOnly(draft, { ...parent, isFromMe: () => true })).toBeNull();
    expect(senderOnly(draft, { ...parent, participantsForReply: () => ({ to: cc }) })).toBeNull();
    const extra = { ...draft, bcc: [contact("team@studio.example")] };
    expect(replyGroup(extra).size).toBe(5);
    expect(senderOnly(extra, parent)).toEqual({ to, cc: [], bcc: [] });
    expect((await app.setMod(false, id)).checkRecipientsEnabled).toBe(false);
    await expect(NodeFSP.stat(dir)).rejects.toThrow();
  });

  it("refuses a tampered or mismatched keyboard mod package without touching an installed copy", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    await app.setMod(true);
    const target = NodePath.join(app.profileDir, "packages", "keyboard-triage", "lib", "main.js");
    expect(await NodeFSP.readFile(target, "utf8")).toBe("exports.activate = () => {};\n");

    const badDigest = createMailspringApp(root, true, runner, {
      ...release,
      modPackageDigest: "0".repeat(64),
    });
    await expect(badDigest.setMod(true)).rejects.toThrow(/reviewed checksum/);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("exports.activate = () => {};\n");

    const wrongBase = createMailspringApp(root, true, runner, {
      ...release,
      commit: "b".repeat(40),
      modPackageDigest: undefined,
    });
    await expect(wrongBase.setMod(true)).rejects.toThrow(/pinned Mailspring commit/);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("exports.activate = () => {};\n");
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
    await expect(app.setAgents(true)).rejects.toThrow(/Close Mailspring/);
  });

  async function readMcp(profileDir: string) {
    const config = JSON.parse(
      await NodeFSP.readFile(NodePath.join(profileDir, "config.json"), "utf8"),
    );
    return config["*"].core.mcp as Record<string, unknown>;
  }

  it("starts every launch on a fresh port and token and puts access back to read-only", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    let port = 41_000;
    const { runner } = await makeRunner(mods, { freePort: async () => (port += 1) });
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    await app.setAgents(true);
    const before = await readMcp(app.profileDir);

    const config = JSON.parse(
      await NodeFSP.readFile(NodePath.join(app.profileDir, "config.json"), "utf8"),
    );
    config["*"].core.mcp.accessLevel = "read-write-send";
    await NodeFSP.writeFile(NodePath.join(app.profileDir, "config.json"), JSON.stringify(config));

    await app.launch();
    const after = await readMcp(app.profileDir);
    expect(after.accessLevel).toBe("read-only");
    expect(after.port).not.toBe(before.port);
    expect(after.token).not.toBe(before.token);
    expect(after.enabled).toBe(true);
  });

  it("keeps the local agents choice in Desktop state so Mailspring rewriting its config cannot undo a disable", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    await app.setAgents(true);
    await app.launch();

    const off = await app.setAgents(false);
    expect(off.agentsEnabled).toBe(false);
    expect(off.restartNeeded).toBe(true);
    expect((await readMcp(app.profileDir)).enabled).toBe(false);
    const state = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, "mailspring", "state.json"), "utf8"),
    );
    expect(state.agentsEnabled).toBe(false);

    const config = JSON.parse(
      await NodeFSP.readFile(NodePath.join(app.profileDir, "config.json"), "utf8"),
    );
    config["*"].core.mcp.enabled = true;
    await NodeFSP.writeFile(NodePath.join(app.profileDir, "config.json"), JSON.stringify(config));
    expect((await app.status()).agentsEnabled).toBe(false);
  });

  it("is off by default and a removed build does not leave agent access on", async () => {
    const { mods, release } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    const app = createMailspringApp(root, true, runner, release);
    await app.install();
    expect((await app.status()).agentsEnabled).toBe(false);
    await app.setAgents(true);
    const staleToken = (await readMcp(app.profileDir)).token;

    const removed = await app.remove();
    expect(removed.agentsEnabled).toBe(false);
    const mcp = await readMcp(app.profileDir);
    expect(mcp.enabled).toBe(false);
    expect(mcp.token).not.toBe(staleToken);
    await app.install();
    expect((await app.status()).agentsEnabled).toBe(false);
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

  it("moves an untouched build of a superseded patch to the current patch when opened", async () => {
    const { mods, release, patch } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner, spawned } = await makeRunner(mods);
    await createMailspringApp(root, true, runner, release).install();

    const next = patch.replace("export const on = false;", "export const on = 0;");
    await NodeFSP.writeFile(NodePath.join(mods, "001-standalone.patch"), next);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      basePatchSha256: sha(next),
      supersededPatchSha256: [sha(patch.trim())],
    });
    const file = NodePath.join(app.sourceDir, "app", "src", "updater.ts");
    expect((await app.status()).sourceChanged).toBe(true);

    await app.launch();
    expect(spawned).toHaveLength(1);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("export const on = 0;\n");
  });

  it("leaves a build with the user's own edits alone when opened", async () => {
    const { mods, release, patch } = await makeFixture();
    const root = await tempDir("ms-root");
    const { runner } = await makeRunner(mods);
    await createMailspringApp(root, true, runner, release).install();
    const file = NodePath.join(root, "mailspring", "source", "app", "src", "updater.ts");
    await NodeFSP.writeFile(file, "export const on = 'mine';\n");

    const next = patch.replace("export const on = false;", "export const on = 0;");
    await NodeFSP.writeFile(NodePath.join(mods, "001-standalone.patch"), next);
    const app = createMailspringApp(root, true, runner, {
      ...release,
      basePatchSha256: sha(next),
      supersededPatchSha256: [sha(patch.trim())],
    });
    await app.launch();
    expect(await NodeFSP.readFile(file, "utf8")).toBe("export const on = 'mine';\n");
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

  describe("with a real loopback server standing in for Mailspring", () => {
    const probe: MailspringProbe = {
      join: (...parts) => NodePath.join(...parts),
      readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => undefined),
      exists: (path) =>
        NodeFSP.stat(path).then(
          () => true,
          () => false,
        ),
      run: (file, args) =>
        execFile(file.endsWith("/lsof") ? "lsof" : file, [...args]).then(
          (result) => result.stdout,
          () => undefined,
        ),
    };
    const lsofAvailable = NodeChildProcess.spawnSync("lsof", ["-v"]).error === undefined;
    // Reads its port and token from the profile on every request, as Mailspring does.
    const MAILSPRING = `
      const fs = require("node:fs");
      const http = require("node:http");
      const dir = process.argv[process.argv.length - 1];
      const mcp = () => JSON.parse(fs.readFileSync(dir + "/config.json", "utf8"))["*"].core.mcp;
      const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          if (req.headers.authorization !== "Bearer " + mcp().token) return res.writeHead(401).end("{}");
          if (req.method === "DELETE") return res.writeHead(200).end();
          const message = JSON.parse(body);
          const reply = (result) => res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
          if (message.method === "initialize") reply({ serverInfo: { name: "mailspring" } });
          else if (message.method === "tools/call") reply({ content: [{ type: "text", text: "synthetic " + message.params.name }] });
          else res.writeHead(202).end();
        });
      });
      server.listen(mcp().port, "127.0.0.1", () => console.log("READY"));
    `;

    async function freePort() {
      return new Promise<number>((resolve, reject) => {
        const server = NodeNet.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address() as NodeNet.AddressInfo;
          server.close(() => resolve(port));
        });
      });
    }

    async function launchWithLoopback() {
      const { mods, release } = await makeFixture();
      const root = await tempDir("ms-root");
      const made = await makeRunner(mods);
      let ready: Promise<void> = Promise.resolve();
      let child: NodeChildProcess.ChildProcess | undefined;
      const runner: MailspringRunner = {
        ...made.runner,
        freePort,
        execFile: (file, args, options) =>
          file === "/bin/ps" || file === "lsof" || file.endsWith("/lsof")
            ? probe.run(file, args).then((stdout) => ({ stdout: stdout ?? "", stderr: "" }))
            : made.runner.execFile(file, args, options),
        spawn: (file, args) => {
          const profile = args[args.indexOf("--config-dir-path") + 1] ?? "";
          child = NodeChildProcess.spawn(file, ["-e", MAILSPRING, profile], {
            stdio: ["ignore", "pipe", "ignore"],
          });
          ready = new Promise((resolve) => child?.stdout?.once("data", () => resolve()));
          killers.push(() => void child?.kill());
          return child;
        },
      };
      const app = createMailspringApp(root, true, runner, release);
      await app.install();
      const electronDir = NodePath.join(
        app.sourceDir,
        "node_modules",
        "electron",
        "dist",
        "Electron.app",
        "Contents",
        "MacOS",
      );
      await NodeFSP.rm(NodePath.join(electronDir, "Electron"), { force: true });
      await NodeFSP.symlink(process.execPath, NodePath.join(electronDir, "Electron"));
      return {
        app,
        base: NodePath.join(root, "mailspring"),
        launch: async () => {
          await app.launch();
          await ready;
          return app.status();
        },
        stop: async () => {
          const target = child;
          if (!target) return;
          target.kill();
          await new Promise((resolve) => target.once("exit", resolve));
        },
      };
    }

    it.skipIf(!lsofAvailable)(
      "connects only while on and open, reads read-only, and drops at once on disable and close",
      async () => {
        const { app, base, launch, stop } = await launchWithLoopback();
        expect((await resolveMailspringAgentLink(base, probe)).ok).toBe(false);

        await app.setAgents(true);
        const opened = await launch();
        const first = await resolveMailspringAgentLink(base, probe);
        expect(JSON.stringify(first)).toContain('"ok":true');
        expect(opened.agentsConnected).toBe(true);
        const link = await resolveMailspringAgentLink(base, probe);
        if (!link.ok) throw new Error(link.message);
        expect(await callMailspringReadTool(link, "get_selected_threads", {})).toEqual({
          isError: false,
          text: "synthetic get_selected_threads",
        });
        expect((await callMailspringReadTool(link, "send_draft", {})).isError).toBe(true);

        await app.setAgents(false);
        expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "off" });
        const config = JSON.parse(
          await NodeFSP.readFile(NodePath.join(app.profileDir, "config.json"), "utf8"),
        );
        config["*"].core.mcp.enabled = true;
        await NodeFSP.writeFile(
          NodePath.join(app.profileDir, "config.json"),
          JSON.stringify(config),
        );
        expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "off" });
        expect((await app.status()).agentsConnected).toBe(false);

        await stop();
        await app.setAgents(true);
        expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "closed" });
      },
    );
  });
});
