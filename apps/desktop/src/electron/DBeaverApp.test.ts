// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise temporary directories and a mock loopback bridge.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DBEAVER_ASSISTANT,
  DBEAVER_MERMAID,
  DBEAVER_COMPARE,
  DBEAVER_RELEASE,
  createDBeaverApp,
  readDBeaverPackage,
  type DBeaverRunner,
} from "./DBeaverApp.ts";

const REVIEWED_PACKAGE = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/dbeaver/dbeaver-assistant",
);
const REVIEWED_JAR = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/dbeaver/assistant.jar",
);
function sha256(data: Buffer | string) {
  return NodeCrypto.createHash("sha256").update(data).digest("hex");
}

const cleanupDirs: string[] = [];
const modsDir = NodePath.dirname(REVIEWED_PACKAGE);

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "dbeaver-app-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBundle(appPath: string, version = DBEAVER_RELEASE.version) {
  const eclipse = NodePath.join(appPath, "Contents", "Eclipse");
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.mkdir(
    NodePath.join(eclipse, "configuration", "org.eclipse.equinox.simpleconfigurator"),
    {
      recursive: true,
    },
  );
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", "dbeaver"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${DBEAVER_RELEASE.bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
  await NodeFSP.writeFile(
    NodePath.join(eclipse, "configuration", "config.ini"),
    "osgi.bundles.defaultStartLevel=4\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(
      eclipse,
      "configuration",
      "org.eclipse.equinox.simpleconfigurator",
      "bundles.info",
    ),
    "#version=1\ncom.google.gson,2.15.0,plugins/com.google.gson_2.15.0.jar,4,false\n",
  );
}

function makeRunner(overrides: Partial<DBeaverRunner> = {}): DBeaverRunner {
  return {
    execFile: async (file, args) => {
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
        };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: [],
    modsDir: () => modsDir,
    readyTimeoutMs: 20,
    settleStartup: async () => {},
    ...overrides,
  };
}

async function startBridge(
  handler: (path: string, body: Record<string, unknown>) => Record<string, unknown>,
) {
  const received: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> =
    [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      received.push({ path: req.url ?? "", auth: req.headers.authorization, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(handler(req.url ?? "", body)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return {
    port: address.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function writeDescriptor(
  root: string,
  port: number,
  modVersion: string = DBEAVER_ASSISTANT.version,
) {
  const runtime = NodePath.join(root, "profile", "runtime");
  await NodeFSP.mkdir(runtime, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(runtime, "bridge.json"),
    JSON.stringify({ pid: process.pid, port, token: "t".repeat(40), modVersion }),
  );
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe("DBeaverApp", () => {
  it("pins the reviewed assistant jar and unified mod package to sha256 digests", async () => {
    expect(DBEAVER_ASSISTANT.jarSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(DBEAVER_ASSISTANT.packageDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(DBEAVER_RELEASE.sha256).toMatch(/^[a-f0-9]{64}$/);

    const pkg = readDBeaverPackage(REVIEWED_PACKAGE, DBEAVER_ASSISTANT);
    expect(pkg.manifest).toMatchObject({
      schemaVersion: 1,
      id: "dbeaver-assistant",
      app: "dbeaver",
      base: DBEAVER_RELEASE.sha256,
      defaultOn: false,
      kind: "compiled",
    });
    expect(pkg.digest).toBe(DBEAVER_ASSISTANT.packageDigest);
    expect(pkg.manifest.screenshots.length).toBeGreaterThanOrEqual(1);
    expect(sha256(await NodeFSP.readFile(REVIEWED_JAR))).toBe(DBEAVER_ASSISTANT.jarSha256);
  });

  it("is unsupported off Apple silicon and never installs or launches", async () => {
    const root = await makeTempDir();
    const app = createDBeaverApp(root, false, makeRunner());
    expect((await app.status()).supported).toBe(false);
    await expect(app.install()).rejects.toThrow(/Apple silicon/);
    await expect(app.launch()).rejects.toThrow(/Apple silicon/);
    await expect(app.action("claim_pending_mentions")).rejects.toThrow(/Apple silicon/);
  });

  it("finds a verified system app and refuses one with the wrong signer", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const verified = createDBeaverApp(
      NodePath.join(root, "a"),
      true,
      makeRunner({ systemSearchPaths: [systemApp] }),
    );
    const status = await verified.status();
    expect(status).toMatchObject({
      installed: true,
      source: "system",
      verified: true,
      teamId: DBEAVER_RELEASE.teamId,
    });

    const forged = createDBeaverApp(
      NodePath.join(root, "b"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          file === "/usr/bin/codesign" && args[0] === "-dv"
            ? {
                stdout: "",
                stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=EVIL000000\n`,
              }
            : { stdout: "", stderr: "" },
      }),
    );
    expect(await forged.status()).toMatchObject({ installed: false, verified: false });
    await expect(forged.launch()).rejects.toThrow(/Install DBeaver/);
  });

  it("launches plain DBeaver with an isolated workspace and no assistant by default", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          return { pid: 1 };
        },
      }),
    );
    expect((await app.status()).assistantEnabled).toBe(false);
    await app.launch();
    const [launch] = spawned;
    expect(launch?.file).toBe(NodePath.join(systemApp, "Contents", "MacOS", "dbeaver"));
    const workspace = NodePath.join(root, "data", "profile", "workspace");
    expect(launch?.args).toEqual([
      "-data",
      workspace,
      "-configuration",
      NodePath.join(root, "data", "profile", "configuration"),
      "-nosplash",
    ]);
    expect(launch?.env.AGENT_NATIVE_DBEAVER_TOKEN).toBeUndefined();
    expect(launch?.env.AGENT_NATIVE_DBEAVER_BRIDGE_FILE).toBeUndefined();
    const bundles = await NodeFSP.readFile(
      NodePath.join(
        root,
        "data",
        "profile",
        "configuration",
        "org.eclipse.equinox.simpleconfigurator",
        "bundles.info",
      ),
      "utf8",
    );
    expect(bundles).not.toContain(DBEAVER_ASSISTANT.id);
    // The signed bundle is never written to.
    await expect(
      NodeFSP.stat(
        NodePath.join(
          systemApp,
          "Contents",
          "Eclipse",
          "configuration",
          "org.eclipse.equinox.simpleconfigurator",
          "extra",
        ),
      ),
    ).rejects.toThrow();
  });

  it("writes a chat script into the workspace and opens it without running it", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const opened: Array<readonly string[]> = [];
    let spawns = 0;
    const workspace = NodePath.join(root, "data", "profile", "workspace");
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            return { stdout: spawns ? `dbeaver -data ${workspace} -nosplash\n` : "", stderr: "" };
          }
          if (file === "/usr/bin/open") opened.push(args);
          return { stdout: "", stderr: "" };
        },
        spawn: () => (spawns++, { pid: process.pid }),
      }),
    );
    const first = await app.action("writeScript", {
      name: "../../etc/Select 42.sql",
      sql: "SELECT 42",
    });
    const second = await app.action("writeScript", {
      name: "../../etc/Select 42.sql",
      sql: "SELECT 43",
    });
    const scripts = NodePath.join(app.workspaceDir, "General", "Scripts");
    // The name cannot leave the scripts folder, and a repeat never overwrites the first script.
    expect(first.path).toBe(NodePath.join(scripts, "etc-Select 42.sql"));
    expect(second.path).toBe(NodePath.join(scripts, "etc-Select 42-2.sql"));
    expect(await NodeFSP.readFile(String(first.path), "utf8")).toBe("SELECT 42\n");
    expect(opened.at(-1)).toEqual(["-a", systemApp, String(second.path)]);
    await expect(app.action("writeScript", { sql: "  " })).rejects.toThrow("Give the SQL");
  });

  it("opens a script from a cold start in the one managed launch, never with a second open", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const opened: Array<readonly string[]> = [];
    const spawned: Array<readonly string[]> = [];
    const workspaceDir = NodePath.join(root, "data", "profile", "workspace");
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            return {
              stdout: spawned.length ? `dbeaver -data ${workspaceDir} -nosplash\n` : "",
              stderr: "",
            };
          }
          if (file === "/usr/bin/open") opened.push(args);
          return { stdout: "", stderr: "" };
        },
        spawn: (_file, args) => {
          spawned.push(args);
          return { pid: process.pid };
        },
      }),
    );
    const cold = await app.action("writeScript", { sql: "SELECT 1" });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.slice(-2)).toEqual(["-f", String(cold.path)]);
    expect(spawned[0]).toContain(app.workspaceDir);
    expect(opened).toEqual([]);

    // Already running: the script opens straight away through the running app.
    const warm = await app.action("writeScript", { sql: "SELECT 2" });
    expect(spawned).toHaveLength(1);
    expect(opened.at(-1)).toEqual(["-a", systemApp, String(warm.path)]);
  });

  it("holds a second script until a still-starting cold launch is ready", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const opened: Array<readonly string[]> = [];
    const spawned: Array<readonly string[]> = [];
    const workspaceDir = NodePath.join(root, "data", "profile", "workspace");
    let psCalls = 0;
    let releaseReady = () => {};
    const ready = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        settleStartup: () => ready,
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            psCalls++;
            return {
              stdout: spawned.length ? `dbeaver -data ${workspaceDir} -nosplash\n` : "",
              stderr: "",
            };
          }
          if (file === "/usr/bin/open") opened.push(args);
          return { stdout: "", stderr: "" };
        },
        spawn: (_file, args) => {
          spawned.push(args);
          return { pid: process.pid };
        },
      }),
    );
    await app.action("writeScript", { sql: "SELECT 1" });
    expect(spawned).toHaveLength(1);

    // DBeaver is still starting: the second script must not open an unmanaged second instance yet.
    const psBefore = psCalls;
    const second = app.action("writeScript", { sql: "SELECT 2" });
    await vi.waitFor(() => expect(psCalls).toBeGreaterThan(psBefore));
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(opened).toEqual([]);
    releaseReady();
    const done = await second;
    expect(spawned).toHaveLength(1);
    expect(opened.at(-1)).toEqual(["-a", systemApp, String(done.path)]);

    // Once ready, another script opens with no wait.
    const third = await app.action("writeScript", { sql: "SELECT 3" });
    expect(opened.at(-1)).toEqual(["-a", systemApp, String(third.path)]);
  });

  describe("profile isolation", () => {
    const dataKeys = ["DBEAVER_DATA", "DBEAVER_WORKSPACE"] as const;
    const savedEnv = dataKeys.map((key) => [key, process.env[key]] as const);
    afterEach(() => {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    async function launchWith(kind: "managed" | "system" | "edition", seed?: string) {
      const root = await makeTempDir();
      const data = NodePath.join(root, "data");
      const secureFile = NodePath.join(
        data,
        "profile",
        "data",
        "DBeaverData",
        "secure",
        "secure_storage",
      );
      const bundle = NodePath.join(
        kind === "managed" ? data : NodePath.join(root, kind),
        "DBeaver.app",
      );
      await createFakeBundle(bundle);
      if (seed !== undefined) {
        await NodeFSP.mkdir(NodePath.dirname(secureFile), { recursive: true });
        await NodeFSP.writeFile(secureFile, seed);
      }
      const spawned: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv; existed: boolean }> =
        [];
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({
          systemSearchPaths: kind === "system" ? [bundle] : [],
          edition:
            kind === "edition"
              ? async () => ({ appPath: bundle, vm: "/tools/jdk/lib/libjli.dylib" })
              : undefined,
          spawn: (_file, args, env) => {
            spawned.push({ args, env, existed: NodeFS.existsSync(secureFile) });
            return { pid: 1 };
          },
        }),
      );
      await app.launch();
      return { root, data, secureFile, launch: spawned[0]! };
    }

    it.each(["managed", "system", "edition"] as const)(
      "gives the %s build its own data root and an existing, empty secure storage",
      async (kind) => {
        process.env.DBEAVER_DATA = "/Users/someone/elsewhere";
        process.env.DBEAVER_WORKSPACE = "/Users/someone/workspace";
        const { data, secureFile, launch } = await launchWith(kind);
        expect(launch.env.DBEAVER_DATA).toBe(NodePath.join(data, "profile", "data"));
        expect(NodePath.isAbsolute(launch.env.DBEAVER_DATA!)).toBe(true);
        expect(launch.env.DBEAVER_WORKSPACE).toBeUndefined();
        expect(launch.existed).toBe(true);
        expect((await NodeFSP.stat(secureFile)).size).toBe(0);
        expect((await NodeFSP.stat(secureFile)).mode & 0o777).toBe(0o600);
        expect((await NodeFSP.stat(NodePath.dirname(secureFile))).mode & 0o777).toBe(0o700);
        const joined = launch.args.join(" ");
        expect(joined).not.toContain("-eclipse.keyring");
        expect(joined).not.toContain("-vmargs");
        expect(joined).not.toContain("user.home");
        expect(launch.args.includes("-vm")).toBe(kind === "edition");
        expect(
          launch.args.slice(launch.args.indexOf("-data"), launch.args.indexOf("-data") + 2),
        ).toEqual(["-data", NodePath.join(data, "profile", "workspace")]);
      },
    );

    it("keeps passwords the profile already saved when it launches again", async () => {
      const { secureFile, launch } = await launchWith("system", "saved-by-this-profile");
      expect(launch.existed).toBe(true);
      expect(await NodeFSP.readFile(secureFile, "utf8")).toBe("saved-by-this-profile");
    });

    it("refuses a secure storage that is a link", async () => {
      const root = await makeTempDir();
      const data = NodePath.join(root, "data");
      const systemApp = NodePath.join(root, "System", "DBeaver.app");
      await createFakeBundle(systemApp);
      const secureDir = NodePath.join(data, "profile", "data", "DBeaverData", "secure");
      const target = NodePath.join(root, "elsewhere");
      await NodeFSP.mkdir(secureDir, { recursive: true });
      await NodeFSP.writeFile(target, "outside");
      await NodeFSP.symlink(target, NodePath.join(secureDir, "secure_storage"));
      const spawned: unknown[] = [];
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          spawn: () => (spawned.push(1), { pid: 1 }),
        }),
      );
      await expect(app.launch()).rejects.toThrow();
      expect(spawned).toHaveLength(0);
      expect(await NodeFSP.readFile(target, "utf8")).toBe("outside");
    });

    it("remove keeps the data root with the workspace", async () => {
      const { data, secureFile } = await launchWith("system", "kept");
      const systemApp = NodePath.join(data, "..", "system", "DBeaver.app");
      const app = createDBeaverApp(data, true, makeRunner({ systemSearchPaths: [systemApp] }));
      await app.remove();
      expect(await NodeFSP.readFile(secureFile, "utf8")).toBe("kept");
    });
  });

  it("does not start a second DBeaver on the private workspace while one is running", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const workspace = NodePath.join(root, "data", "profile", "workspace");
    let alive = true;
    const opened: string[][] = [];
    const spawned: string[] = [];
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            return { stdout: alive ? `dbeaver -data ${workspace} -nosplash\n` : "", stderr: "" };
          }
          if (file === "/usr/bin/open") opened.push([...args]);
          return { stdout: "", stderr: "" };
        },
        spawn: (file) => {
          spawned.push(file);
          return { pid: process.pid };
        },
      }),
    );
    await app.launch();
    const configMarker = NodePath.join(root, "data", "profile", "configuration", "in-use.marker");
    await NodeFSP.writeFile(configMarker, "the running DBeaver reads this folder");

    await app.launch();
    await expect(app.launch({ assistantEnabled: true })).rejects.toThrow(/Quit DBeaver/);
    await app.launch({ assistantEnabled: false });
    expect(spawned).toHaveLength(1);
    expect(opened).toEqual([
      ["-a", systemApp],
      ["-a", systemApp],
      ["-a", systemApp],
    ]);
    await expect(NodeFSP.readFile(configMarker, "utf8")).resolves.toContain("running DBeaver");

    expect((await app.setStudio(true)).studioRestartRequired).toBe(true);
    expect((await app.setStudio(false)).studioRestartRequired).toBe(false);
    await app.setStudio(true);

    // Once that process is gone (or the pid belongs to something else) Launch starts a fresh one.
    alive = false;
    await app.launch({ assistantEnabled: false });
    expect(spawned).toHaveLength(2);
    expect((await app.status()).studioRestartRequired).toBe(false);
    alive = true;
    expect((await app.setStudio(false)).studioRestartRequired).toBe(true);
  });

  it("will not swap editions under a running DBeaver", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    const edition = NodePath.join(root, "edition", "DBeaver.app");
    await createFakeBundle(systemApp);
    await createFakeBundle(edition);
    const workspace = NodePath.join(root, "data", "profile", "workspace");
    let spawns = 0;
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        previewEdition: async () => ({ appPath: edition, vm: "/tools/jdk/lib/libjli.dylib" }),
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${DBEAVER_RELEASE.bundleId}\nTeamIdentifier=${DBEAVER_RELEASE.teamId}\n`,
            };
          }
          if (file === "/bin/ps") return { stdout: `dbeaver -data ${workspace}\n`, stderr: "" };
          return { stdout: "", stderr: "" };
        },
        spawn: () => {
          spawns += 1;
          return { pid: process.pid };
        },
      }),
    );
    await app.launch();
    await expect(app.launch({ preview: true })).rejects.toThrow(/Quit DBeaver/);
    expect(spawns).toBe(1);
  });

  it("refuses to load an assistant jar or package that does not match the reviewed hash", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const dir = NodePath.join(root, "mods", "dbeaver");
    await NodeFSP.cp(modsDir, dir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(dir, "assistant.jar"), "tampered");
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        modsDir: () => dir,
      }),
    );
    await app.setAssistant(true);
    await expect(app.launch()).rejects.toThrow(/reviewed version/);

    const tamperedPkgDir = NodePath.join(dir, "dbeaver-assistant");
    await NodeFSP.appendFile(NodePath.join(tamperedPkgDir, "README.md"), "\ntampered\n");
    const tampered = createDBeaverApp(
      NodePath.join(root, "data-tampered"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        modsDir: () => dir,
      }),
    );
    await tampered.setAssistant(true);
    await expect(tampered.launch()).rejects.toThrow(/reviewed checksum/);

    const missing = createDBeaverApp(
      NodePath.join(root, "data-missing"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        modsDir: () => undefined,
      }),
    );
    await missing.setAssistant(true);
    await expect(missing.launch()).rejects.toThrow(/package is missing/);
  });

  it("opts in per launch: token and bridge file in the environment, verified package and assistant jar in the configuration", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const spawned: Array<{ env: NodeJS.ProcessEnv }> = [];
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        spawn: (_file, _args, env) => {
          spawned.push({ env });
          return { pid: 1 };
        },
      }),
    );
    await app.setAssistant(true);
    await app.launch();
    const env = spawned[0]?.env;
    expect(env?.AGENT_NATIVE_DBEAVER_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(env?.AGENT_NATIVE_DBEAVER_BRIDGE_FILE).toBe(
      NodePath.join(root, "data", "profile", "runtime", "bridge.json"),
    );
    const bundles = await NodeFSP.readFile(
      NodePath.join(
        root,
        "data",
        "profile",
        "configuration",
        "org.eclipse.equinox.simpleconfigurator",
        "bundles.info",
      ),
      "utf8",
    );
    expect(bundles).toContain(`${DBEAVER_ASSISTANT.id},${DBEAVER_ASSISTANT.version},file:`);
    expect(bundles).toContain("com.google.gson");
  });

  it("loads Copy Mermaid independently, stacks with the assistant and removes only its own entry", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "DBeaver.app");
    await createFakeBundle(systemApp);
    const runner = makeRunner({ systemSearchPaths: [systemApp], spawn: () => ({}) });
    const app = createDBeaverApp(root, true, runner);
    const bundles = () =>
      NodeFSP.readFile(
        NodePath.join(
          root,
          "profile",
          "configuration",
          "org.eclipse.equinox.simpleconfigurator",
          "bundles.info",
        ),
        "utf8",
      );
    expect((await app.status()).mermaidEnabled).toBe(false);
    await app.setMermaid(true);
    expect((await createDBeaverApp(root, true, runner).launch()).mermaidEnabled).toBe(true);
    expect(await bundles()).toContain(DBEAVER_MERMAID.id);
    expect(await bundles()).not.toContain(DBEAVER_ASSISTANT.id);
    await app.launch({ assistantEnabled: true });
    expect(await bundles()).toContain(DBEAVER_MERMAID.id);
    expect(await bundles()).toContain(DBEAVER_ASSISTANT.id);
    expect((await app.status()).compareEnabled).toBe(false);
    await app.setStudio(true);
    await app.setCompare(true);
    const stacked = await app.launch();
    expect(stacked.compareEnabled).toBe(true);
    expect(stacked.studioEnabled).toBe(true);
    expect(await bundles()).toContain(DBEAVER_COMPARE.id);
    expect(await bundles()).toContain(DBEAVER_MERMAID.id);
    expect(await bundles()).toContain(DBEAVER_ASSISTANT.id);
    await app.setCompare(false);
    expect((await app.launch()).studioEnabled).toBe(true);
    expect(await bundles()).not.toContain(DBEAVER_COMPARE.id);
    expect(await bundles()).toContain(DBEAVER_MERMAID.id);
    expect(await bundles()).toContain(DBEAVER_ASSISTANT.id);
    await app.setMermaid(false);
    await app.launch();
    expect(await bundles()).not.toContain(DBEAVER_MERMAID.id);
    expect(await bundles()).toContain(DBEAVER_ASSISTANT.id);
  });

  it("launches a kept source edition with its own Java runtime", async () => {
    const root = await makeTempDir();
    const edition = NodePath.join(root, "edition", "DBeaver.app");
    await createFakeBundle(edition);
    const spawned: Array<{ args: readonly string[] }> = [];
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        edition: async () => ({
          appPath: edition,
          vm: "/tools/jdk/Contents/Home/lib/libjli.dylib",
        }),
        spawn: (_file, args) => {
          spawned.push({ args });
          return { pid: 1 };
        },
      }),
    );
    expect(await app.status()).toMatchObject({
      source: "edition",
      installed: true,
      verified: false,
    });
    await app.launch();
    expect(spawned[0]?.args.slice(0, 2)).toEqual([
      "-vm",
      "/tools/jdk/Contents/Home/lib/libjli.dylib",
    ]);
    await expect(app.launch({ preview: true })).rejects.toThrow(/preview/);
  });

  it("reads status and forwards only allow-listed actions through the verified bridge", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const bridge = await startBridge((path, body) =>
      path === "/health"
        ? {
            ok: true,
            modVersion: DBEAVER_ASSISTANT.version,
            pendingMentionCount: 1,
            assistants: [],
          }
        : { ok: true, echoed: body.action },
    );
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port);
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          fetchImpl: fetch,
        }),
      );
      await app.setAssistant(true);
      expect(await app.status()).toMatchObject({
        running: true,
        bridge: { pendingMentionCount: 1 },
      });
      expect(await app.action("claim_pending_mentions")).toMatchObject({
        echoed: "claim_pending_mentions",
      });
      expect(bridge.received.at(-1)?.auth).toBe(`Bearer ${"t".repeat(40)}`);
      await expect(app.action("run_sql")).rejects.toThrow(/not available/);
      await expect(app.action("execute")).rejects.toThrow(/not available/);
      expect(bridge.received.some((entry) => entry.body.action === "run_sql")).toBe(false);
    } finally {
      await bridge.close();
    }
  });

  it("turns the open plugin off at once, refuses further actions, and turns it back on without a relaunch", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    let pluginOn = true;
    const bridge = await startBridge((path, body) => {
      if (body.action === "set_enabled") {
        pluginOn = body.enabled === true;
        return { ok: true };
      }
      return path === "/health"
        ? { ok: true, modVersion: DBEAVER_ASSISTANT.version, enabled: pluginOn }
        : { ok: true, mentions: [] };
    });
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port);
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({ systemSearchPaths: [systemApp], fetchImpl: fetch }),
      );
      await app.setAssistant(true);
      expect((await app.status()).running).toBe(true);

      expect((await app.setAssistant(false)).running).toBe(false);
      expect(pluginOn).toBe(false);
      expect(
        await NodeFSP.stat(NodePath.join(data, "profile", "runtime", "bridge.json")),
      ).toBeTruthy();
      const before = bridge.received.length;
      await expect(app.action("claim_pending_mentions")).rejects.toThrow(/turned off/);
      await expect(app.action("sync_assistants")).rejects.toThrow(/turned off/);
      expect(bridge.received).toHaveLength(before);

      expect((await app.setAssistant(true)).running).toBe(true);
      expect(pluginOn).toBe(true);
      await app.action("claim_pending_mentions");
    } finally {
      await bridge.close();
    }
  });

  it("says so when the open plugin will not turn off, and brings a disagreeing plugin back in line", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    let refuse = true;
    let pluginOn = true;
    const bridge = await startBridge((path, body) => {
      if (body.action === "set_enabled") {
        if (refuse) return { ok: false, error: "no" };
        pluginOn = body.enabled === true;
        return { ok: true };
      }
      return { ok: true, modVersion: DBEAVER_ASSISTANT.version, enabled: pluginOn };
    });
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port);
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({ systemSearchPaths: [systemApp], fetchImpl: fetch }),
      );
      await expect(app.setAssistant(false)).rejects.toThrow(/Quit DBeaver/);
      await expect(app.action("claim_pending_mentions")).rejects.toThrow(/turned off/);
      refuse = false;
      expect((await app.status()).running).toBe(false);
      expect(pluginOn).toBe(false);
    } finally {
      await bridge.close();
    }
  });

  it("never turns the plugin back on because a status check read the choice before it changed", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const data = NodePath.join(root, "data");
    const turnedOn: unknown[] = [];
    const bridge = await startBridge((path, body) => {
      if (body.action === "set_enabled") {
        turnedOn.push(body.enabled);
        return { ok: true };
      }
      // The user opts out while this probe is in flight.
      NodeFS.writeFileSync(
        NodePath.join(data, "state.json"),
        JSON.stringify({ assistantEnabled: false }),
      );
      return { ok: true, modVersion: DBEAVER_ASSISTANT.version, enabled: false };
    });
    try {
      await writeDescriptor(data, bridge.port);
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({ systemSearchPaths: [systemApp], fetchImpl: fetch }),
      );
      await app.setAssistant(true);
      await app.status();
      expect(turnedOn).not.toContain(true);
    } finally {
      await bridge.close();
    }
  });

  it("turns the assistant off without a word when DBeaver is not running", async () => {
    const data = await makeTempDir();
    const app = createDBeaverApp(data, true, makeRunner());
    await app.setAssistant(true);
    expect((await app.setAssistant(false)).assistantEnabled).toBe(false);
  });

  it("ignores a bridge from another assistant version", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "DBeaver.app");
    await createFakeBundle(systemApp);
    const bridge = await startBridge(() => ({ ok: true, modVersion: "0.0.1" }));
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port, "0.0.1");
      const app = createDBeaverApp(
        data,
        true,
        makeRunner({ systemSearchPaths: [systemApp], fetchImpl: fetch }),
      );
      await app.setAssistant(true);
      expect((await app.status()).running).toBe(false);
      expect(bridge.received).toHaveLength(0);
      await expect(app.action("claim_pending_mentions")).rejects.toThrow(/not connected/);
    } finally {
      await bridge.close();
    }
  });

  it("installs from a hash-checked download and refuses a mismatched one", async () => {
    const root = await makeTempDir();
    const calls: string[] = [];
    const bad = createDBeaverApp(
      NodePath.join(root, "bad"),
      true,
      makeRunner({
        execFile: async (file, args) => {
          calls.push(`${file} ${args[0]}`);
          return { stdout: "", stderr: "" };
        },
        fetchImpl: async () => new Response("not the release", { status: 200 }),
      }),
    );
    await expect(bad.install()).rejects.toThrow(/SHA-256 mismatch/);
    expect(calls.some((call) => call.includes("hdiutil"))).toBe(false);
    expect((await bad.status()).installed).toBe(false);
  });

  it("remove keeps the user's workspace", async () => {
    const root = await makeTempDir();
    const data = NodePath.join(root, "data");
    await createFakeBundle(NodePath.join(data, "DBeaver.app"));
    await NodeFSP.mkdir(NodePath.join(data, "profile", "workspace", "General"), {
      recursive: true,
    });
    await NodeFSP.writeFile(
      NodePath.join(data, "profile", "workspace", "General", "script.sql"),
      "select 1;",
    );
    const app = createDBeaverApp(data, true, makeRunner());
    expect((await app.status()).installed).toBe(true);
    await app.remove();
    expect((await app.status()).installed).toBe(false);
    expect(
      await NodeFSP.readFile(
        NodePath.join(data, "profile", "workspace", "General", "script.sql"),
        "utf8",
      ),
    ).toBe("select 1;");
  });
  describe("query studio", () => {
    async function studioApp() {
      const root = await makeTempDir();
      const data = NodePath.join(root, "data");
      await createFakeBundle(NodePath.join(data, "DBeaver.app"));
      const settings = NodePath.join(
        data,
        "profile",
        "workspace",
        ".metadata",
        ".plugins",
        "org.eclipse.core.runtime",
        ".settings",
      );
      return { app: createDBeaverApp(data, true, makeRunner()), settings, data };
    }

    it("keeps the workspace theme and removes the compact grid and editor settings on uninstall", async () => {
      const { app, settings } = await studioApp();
      await NodeFSP.mkdir(settings, { recursive: true });
      const themeFile = NodePath.join(settings, "org.eclipse.e4.ui.css.swt.theme.prefs");
      await NodeFSP.writeFile(
        themeFile,
        "eclipse.preferences.version=1\nthemeid=org.eclipse.e4.ui.css.theme.e4_default\n",
      );
      expect((await app.status()).studioEnabled).toBe(false);
      expect((await app.setStudio(true)).studioEnabled).toBe(true);
      const theme = await NodeFSP.readFile(themeFile, "utf8");
      expect(theme).toBe(
        "eclipse.preferences.version=1\nthemeid=org.eclipse.e4.ui.css.theme.e4_default\n",
      );
      const core = await NodeFSP.readFile(
        NodePath.join(settings, "org.jkiss.dbeaver.core.prefs"),
        "utf8",
      );
      expect(core).toContain("resultset.show.oddRows=true");
      expect(core).toContain("resultset.show.filterPanel=false");
      expect(core).toContain("resultset.show.rightJustifyNumbers=true");
      expect(core).toContain("ui.statusBar.show.statusLine=false");
      expect(core).not.toContain("resultset.automatic.row.count");
      const fonts = await NodeFSP.readFile(
        NodePath.join(settings, "org.eclipse.ui.workbench.prefs"),
        "utf8",
      );
      expect(fonts).toContain("org.eclipse.jface.textfont=1|Menlo|13.0|0|COCOA|1|");
      expect(fonts).toContain("org.jkiss.dbeaver.sql.resultset.font=1|Menlo|12.0|0|COCOA|1|");

      expect((await app.setStudio(false)).studioEnabled).toBe(false);
      expect(await NodeFSP.readFile(themeFile, "utf8")).toBe(
        "eclipse.preferences.version=1\nthemeid=org.eclipse.e4.ui.css.theme.e4_default\n",
      );
      await expect(
        NodeFSP.stat(NodePath.join(settings, "org.jkiss.dbeaver.core.prefs")),
      ).rejects.toThrow();
      await expect(
        NodeFSP.stat(NodePath.join(settings, "org.eclipse.ui.workbench.prefs")),
      ).rejects.toThrow();
    });

    it("retains an older studio theme until uninstall and releases automatic row counting", async () => {
      const { app, settings, data } = await studioApp();
      const node = "org.eclipse.e4.ui.css.swt.theme";
      const theme = NodePath.join(settings, node + ".prefs");
      const core = NodePath.join(settings, "org.jkiss.dbeaver.core.prefs");
      const dark = "org.eclipse.e4.ui.css.theme.e4_dark";
      const previous = "org.eclipse.e4.ui.css.theme.e4_default";
      await NodeFSP.mkdir(settings, { recursive: true });
      await NodeFSP.writeFile(theme, `themeid=${dark}\n`);
      await NodeFSP.writeFile(core, "resultset.automatic.row.count=true\n");
      await NodeFSP.writeFile(
        NodePath.join(data, "state.json"),
        JSON.stringify({
          studioEnabled: true,
          managedPrefs: {
            [node]: { themeid: { value: dark, hadPrevious: true, previous } },
            "org.jkiss.dbeaver.core": {
              "resultset.automatic.row.count": { value: "true", hadPrevious: false },
            },
          },
        }),
      );
      await app.launch();
      expect(await NodeFSP.readFile(theme, "utf8")).toContain(`themeid=${dark}`);
      expect(await NodeFSP.readFile(core, "utf8")).not.toContain("resultset.automatic.row.count");
      await app.setStudio(false);
      expect(await NodeFSP.readFile(theme, "utf8")).toContain(`themeid=${previous}`);
    });

    it("restores custom toolbar settings and keeps changes made while using the studio", async () => {
      const { app, settings } = await studioApp();
      await NodeFSP.mkdir(settings, { recursive: true });
      const core = NodePath.join(settings, "org.jkiss.dbeaver.core.prefs");
      const next =
        "org.jkiss.dbeaver.toolBarConfiguration.toolbars.[resultsetViewer.bottom].items.[org.jkiss.dbeaver.core.resultset.row.next]";
      const initial = `eclipse.preferences.version=1\n${next}.isSet=true\n${next}.visibility=true\n`;
      await NodeFSP.writeFile(core, initial);
      await app.setStudio(true);
      const applied = await NodeFSP.readFile(core, "utf8");
      expect(applied).toContain(`${next}.visibility=false`);
      expect(applied).toContain("row.first].isSet=true");
      await NodeFSP.writeFile(core, applied.replace("filterPanel=false", "filterPanel=true"));
      await app.setStudio(true);
      await app.setStudio(false);
      expect(await NodeFSP.readFile(core, "utf8")).toBe(
        initial + "resultset.show.filterPanel=true\n",
      );
    });

    it("applies the choice at launch and leaves a value the person changed alone when it turns off", async () => {
      const { app, settings } = await studioApp();
      await app.setStudio(true);
      const editors = NodePath.join(settings, "org.eclipse.ui.editors.prefs");
      await NodeFSP.writeFile(
        editors,
        (await NodeFSP.readFile(editors, "utf8")).replace("printMargin=false", "printMargin=true"),
      );
      await app.launch();
      await app.setStudio(false);
      const after = await NodeFSP.readFile(editors, "utf8").catch(() => "");
      expect(after).toContain("printMargin=true");
      expect(after).not.toContain("lineNumberRuler");
    });
  });
});
