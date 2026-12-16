// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories, a mock loopback bridge and local javac reproducibility.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamConsumers from "node:stream/consumers";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Yauzl from "yauzl";
import {
  DBEAVER_ASSISTANT,
  DBEAVER_RELEASE,
  createDBeaverApp,
  readDBeaverAssistantPackage,
  type DBeaverRunner,
} from "./DBeaverApp.ts";

const REVIEWED_PACKAGE = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/mods/dbeaver/dbeaver-assistant",
);
const REVIEWED_JAR = NodePath.join(
  import.meta.dirname,
  "../../../../agent-native/mods/dbeaver/assistant.jar",
);
const BUILD_SCRIPT = NodePath.join(
  import.meta.dirname,
  "../../../../native/dbeaver-assistant/build.ts",
);

async function inspectAssistantJar(path: string) {
  const zip = await Yauzl.openPromise(path, { autoClose: false });
  try {
    const entries: string[] = [];
    let payload: Buffer | undefined;
    for await (const entry of zip.eachEntry()) {
      entries.push(entry.fileName);
      if (entry.fileName === "com/agentnative/dbeaver/assistant/Payload.class") {
        payload = await NodeStreamConsumers.buffer(await zip.openReadStreamPromise(entry));
      }
    }
    if (!payload) throw new Error(`Missing Payload.class in ${path}`);
    return { entries: entries.sort(), payload };
  } finally {
    zip.close();
  }
}

function findLocalJdk(): string | null {
  const candidates = [
    // The reviewed JAR was built with JDK 25. The Linux runner defaults to 17.
    process.env.JAVA_HOME_25_X64,
    process.env.JAVA_HOME_21_X64,
    process.env.JAVA_HOME,
    "/opt/homebrew/opt/openjdk",
    "/opt/homebrew/opt/openjdk@21",
    "/usr/local/opt/openjdk",
  ].filter((dir): dir is string => Boolean(dir));
  for (const home of candidates) {
    const javac = NodePath.join(home, "bin", "javac");
    const jar = NodePath.join(home, "bin", "jar");
    if (!NodeFS.existsSync(javac) || !NodeFS.existsSync(jar)) continue;
    const probe = NodeChildProcess.spawnSync(javac, ["-version"], { encoding: "utf8" });
    if (probe.status === 0 && Number(/^javac (\d+)/.exec(probe.stdout)?.[1]) >= 21) return home;
  }
  return null;
}

function sha256(data: Buffer | string) {
  return NodeCrypto.createHash("sha256").update(data).digest("hex");
}

const cleanupDirs: string[] = [];
const jarBytes = Buffer.from("reviewed jar");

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
    readAssistantJar: async () => jarBytes,
    readyTimeoutMs: 20,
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

    const pkg = readDBeaverAssistantPackage(REVIEWED_PACKAGE);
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

    // Once that process is gone (or the pid belongs to something else) Launch starts a fresh one.
    alive = false;
    await app.launch({ assistantEnabled: false });
    expect(spawned).toHaveLength(2);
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
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        readAssistantJar: async () => Buffer.from("tampered"),
      }),
    );
    await app.setAssistant(true);
    await expect(app.launch()).rejects.toThrow(/reviewed version/);

    const tamperedPkgDir = NodePath.join(root, "mods", "dbeaver", "dbeaver-assistant");
    await NodeFSP.cp(REVIEWED_PACKAGE, tamperedPkgDir, { recursive: true });
    await NodeFSP.appendFile(NodePath.join(tamperedPkgDir, "README.md"), "\ntampered\n");
    const realJar = await NodeFSP.readFile(REVIEWED_JAR);
    const tampered = createDBeaverApp(
      NodePath.join(root, "data-tampered"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        readAssistantJar: async () => realJar,
        assistantPackageDir: () => tamperedPkgDir,
      }),
    );
    await tampered.setAssistant(true);
    await expect(tampered.launch()).rejects.toThrow(/reviewed checksum/);

    const missing = createDBeaverApp(
      NodePath.join(root, "data-missing"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        readAssistantJar: async () => realJar,
        assistantPackageDir: () => undefined,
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
    const realJar = await NodeFSP.readFile(REVIEWED_JAR);
    const app = createDBeaverApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        readAssistantJar: async () => realJar,
        assistantPackageDir: () => REVIEWED_PACKAGE,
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

  const localJdk = findLocalJdk();
  it.skipIf(!localJdk && process.env.RUNNER_OS !== "Linux")(
    "reproducibly compiles the unified package changes.patch with build.ts and matches committed Payload.class",
    async () => {
      if (!localJdk) throw new Error("DBeaver package verification requires JDK 21 or newer.");
      const jdk = localJdk;
      const root = await makeTempDir();
      const stubSrc = NodePath.join(root, "stubs-src");
      const stubCls = NodePath.join(root, "stubs-cls");
      const fakeEclipse = NodePath.join(root, "Eclipse");
      const pluginsDir = NodePath.join(fakeEclipse, "plugins");
      await NodeFSP.mkdir(stubCls, { recursive: true });
      await NodeFSP.mkdir(pluginsDir, { recursive: true });

      const stubs: Record<string, string> = {
        "org/eclipse/core/runtime/Platform.java": `
          package org.eclipse.core.runtime;
          public class Platform {
            public interface Bundle { Object getVersion(); }
            public interface Product { Bundle getDefiningBundle(); }
            public static Product getProduct() { return null; }
          }
        `,
        "org/eclipse/ui/IStartup.java": `
          package org.eclipse.ui;
          public interface IStartup { void earlyStartup(); }
        `,
        "org/eclipse/core/commands/ExecutionEvent.java": `
          package org.eclipse.core.commands;
          public class ExecutionEvent {}
        `,
        "org/eclipse/core/commands/AbstractHandler.java": `
          package org.eclipse.core.commands;
          public abstract class AbstractHandler {
            protected void setBaseEnabled(boolean b) {}
            public boolean isEnabled() { return true; }
            public abstract Object execute(ExecutionEvent e);
          }
        `,
        "org/eclipse/swt/SWT.java": `
          package org.eclipse.swt;
          public class SWT {
            public static final int BORDER = 1, READ_ONLY = 2, MULTI = 4, V_SCROLL = 8, H_SCROLL = 16, DROP_DOWN = 32, SINGLE = 64, WRAP = 128;
          }
        `,
        "org/eclipse/swt/widgets/Display.java": `
          package org.eclipse.swt.widgets;
          public class Display {
            public static Display getDefault() { return null; }
            public boolean isDisposed() { return false; }
            public void asyncExec(Runnable r) {}
            public void timerExec(int ms, Runnable r) {}
          }
        `,
        "org/eclipse/swt/widgets/Control.java": `
          package org.eclipse.swt.widgets;
          public class Control {
            public boolean isDisposed() { return false; }
            public Display getDisplay() { return null; }
            public void setLayoutData(Object d) {}
            public void setEnabled(boolean b) {}
          }
        `,
        "org/eclipse/swt/widgets/Composite.java": `
          package org.eclipse.swt.widgets;
          public class Composite extends Control {}
        `,
        "org/eclipse/swt/widgets/Shell.java": `
          package org.eclipse.swt.widgets;
          public class Shell extends Composite {}
        `,
        "org/eclipse/swt/widgets/Button.java": `
          package org.eclipse.swt.widgets;
          public class Button extends Control {}
        `,
        "org/eclipse/swt/widgets/Combo.java": `
          package org.eclipse.swt.widgets;
          public class Combo extends Control {
            public Combo(Composite p, int s) {}
            public void add(String s) {}
            public void select(int i) {}
            public int getSelectionIndex() { return 0; }
          }
        `,
        "org/eclipse/swt/widgets/Text.java": `
          package org.eclipse.swt.widgets;
          public class Text extends Control {
            public Text(Composite p, int s) {}
            public void setText(String s) {}
            public String getText() { return ""; }
            public void setTextLimit(int n) {}
          }
        `,
        "org/eclipse/swt/layout/GridData.java": `
          package org.eclipse.swt.layout;
          public class GridData {
            public static final int FILL_BOTH = 1, FILL_HORIZONTAL = 2;
            public int heightHint, widthHint;
            public GridData(int s) {}
          }
        `,
        "org/eclipse/swt/dnd/Transfer.java": `
          package org.eclipse.swt.dnd;
          public abstract class Transfer {}
        `,
        "org/eclipse/swt/dnd/TextTransfer.java": `
          package org.eclipse.swt.dnd;
          public class TextTransfer extends Transfer {
            public static TextTransfer getInstance() { return new TextTransfer(); }
          }
        `,
        "org/eclipse/swt/dnd/Clipboard.java": `
          package org.eclipse.swt.dnd;
          import org.eclipse.swt.widgets.Display;
          public class Clipboard {
            public Clipboard(Display d) {}
            public void setContents(Object[] data, Transfer[] transfers) {}
            public void dispose() {}
          }
        `,
        "org/eclipse/jface/dialogs/IDialogConstants.java": `
          package org.eclipse.jface.dialogs;
          public interface IDialogConstants { int CLIENT_ID = 1024; int CLOSE_ID = 12; }
        `,
        "org/eclipse/jface/dialogs/MessageDialog.java": `
          package org.eclipse.jface.dialogs;
          import org.eclipse.swt.widgets.Shell;
          public class MessageDialog {
            public static void openInformation(Shell s, String t, String m) {}
          }
        `,
        "org/eclipse/jface/viewers/ISelection.java": `
          package org.eclipse.jface.viewers;
          public interface ISelection {}
        `,
        "org/eclipse/jface/viewers/ISelectionProvider.java": `
          package org.eclipse.jface.viewers;
          public interface ISelectionProvider { ISelection getSelection(); }
        `,
        "org/eclipse/jface/text/ITextSelection.java": `
          package org.eclipse.jface.text;
          import org.eclipse.jface.viewers.ISelection;
          public interface ITextSelection extends ISelection { String getText(); int getOffset(); int getLength(); }
        `,
        "org/eclipse/jface/text/BadLocationException.java": `
          package org.eclipse.jface.text;
          public class BadLocationException extends Exception { private static final long serialVersionUID = 1L; }
        `,
        "org/eclipse/jface/text/IDocument.java": `
          package org.eclipse.jface.text;
          public interface IDocument { int getLength(); void replace(int o, int l, String t) throws BadLocationException; }
        `,
        "org/eclipse/ui/IEditorPart.java": `
          package org.eclipse.ui;
          public interface IEditorPart { Object getEditorInput(); }
        `,
        "org/eclipse/ui/texteditor/IDocumentProvider.java": `
          package org.eclipse.ui.texteditor;
          import org.eclipse.jface.text.IDocument;
          public interface IDocumentProvider { IDocument getDocument(Object element); }
        `,
        "org/eclipse/ui/texteditor/ITextEditor.java": `
          package org.eclipse.ui.texteditor;
          import org.eclipse.jface.viewers.ISelectionProvider;
          import org.eclipse.ui.IEditorPart;
          public interface ITextEditor extends IEditorPart {
            ISelectionProvider getSelectionProvider();
            IDocumentProvider getDocumentProvider();
          }
        `,
        "org/eclipse/ui/handlers/HandlerUtil.java": `
          package org.eclipse.ui.handlers;
          import org.eclipse.core.commands.ExecutionEvent;
          import org.eclipse.swt.widgets.Shell;
          import org.eclipse.ui.IEditorPart;
          public class HandlerUtil {
            public static Shell getActiveShell(ExecutionEvent e) { return null; }
            public static IEditorPart getActiveEditor(ExecutionEvent e) { return null; }
          }
        `,
        "org/jkiss/dbeaver/ui/UIUtils.java": `
          package org.jkiss.dbeaver.ui;
          import org.eclipse.swt.widgets.Composite;
          public class UIUtils {
            public static Composite createPlaceholder(Composite p, int c) { return p; }
            public static void createControlLabel(Composite p, String l) {}
            public static void createInfoLabel(Composite p, String l) {}
          }
        `,
        "org/jkiss/dbeaver/ui/dialogs/BaseDialog.java": `
          package org.jkiss.dbeaver.ui.dialogs;
          import org.eclipse.swt.widgets.Button;
          import org.eclipse.swt.widgets.Composite;
          import org.eclipse.swt.widgets.Shell;
          public abstract class BaseDialog {
            protected BaseDialog(Shell s, String t, Object i) {}
            protected boolean isResizable() { return false; }
            protected Composite createDialogArea(Composite p) { return p; }
            protected void createButtonsForButtonBar(Composite p) {}
            protected Button createButton(Composite p, int id, String l, boolean d) { return new Button(); }
            protected Button getButton(int id) { return new Button(); }
            protected Shell getShell() { return null; }
            protected void buttonPressed(int id) {}
            public boolean close() { return true; }
            public int open() { return 0; }
          }
        `,
        "org/jkiss/dbeaver/ui/editors/sql/SQLEditorBase.java": `
          package org.jkiss.dbeaver.ui.editors.sql;
          import org.eclipse.ui.texteditor.ITextEditor;
          public abstract class SQLEditorBase implements ITextEditor {
            public interface Dialect { String getDialectId(); }
            public Dialect getSQLDialect() { return null; }
          }
        `,
        "com/google/gson/JsonParseException.java": `
          package com.google.gson;
          public class JsonParseException extends RuntimeException { private static final long serialVersionUID = 1L; }
        `,
        "com/google/gson/JsonElement.java": `
          package com.google.gson;
          public abstract class JsonElement {
            public boolean isJsonObject() { return false; }
            public JsonObject getAsJsonObject() { return null; }
            public boolean isJsonArray() { return false; }
            public JsonArray getAsJsonArray() { return null; }
            public boolean isJsonPrimitive() { return false; }
            public JsonPrimitive getAsJsonPrimitive() { return null; }
            public boolean getAsBoolean() { return false; }
            public String getAsString() { return ""; }
          }
        `,
        "com/google/gson/JsonPrimitive.java": `
          package com.google.gson;
          public class JsonPrimitive extends JsonElement {
            public boolean isBoolean() { return false; }
            public boolean getAsBoolean() { return false; }
            public boolean isString() { return false; }
            public String getAsString() { return ""; }
          }
        `,
        "com/google/gson/JsonArray.java": `
          package com.google.gson;
          import java.util.ArrayList;
          import java.util.Iterator;
          import java.util.List;
          public class JsonArray extends JsonElement implements Iterable<JsonElement> {
            private final List<JsonElement> items = new ArrayList<>();
            public void add(JsonElement e) { items.add(e); }
            public Iterator<JsonElement> iterator() { return items.iterator(); }
          }
        `,
        "com/google/gson/JsonObject.java": `
          package com.google.gson;
          public class JsonObject extends JsonElement {
            public void addProperty(String k, String v) {}
            public void addProperty(String k, Number v) {}
            public void addProperty(String k, Boolean v) {}
            public void add(String k, JsonElement v) {}
            public JsonElement get(String k) { return null; }
            public boolean has(String k) { return false; }
          }
        `,
        "com/google/gson/Gson.java": `
          package com.google.gson;
          public class Gson {
            public String toJson(JsonElement e) { return "{}"; }
            public <T> T fromJson(String s, Class<T> c) { return null; }
          }
        `,
      };

      const stubFiles: string[] = [];
      for (const [rel, code] of Object.entries(stubs)) {
        const abs = NodePath.join(stubSrc, rel);
        await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
        await NodeFSP.writeFile(abs, code);
        stubFiles.push(abs);
      }
      const javac = NodePath.join(jdk, "bin", "javac");
      const jarBin = NodePath.join(jdk, "bin", "jar");
      // These short-lived compilers spend most of their CPU optimizing javac itself on shared CI.
      // Limit JIT work in the fixture JVMs only. Both builds still target Java 21.
      const env = {
        ...process.env,
        JAVA_TOOL_OPTIONS: [process.env.JAVA_TOOL_OPTIONS, "-XX:TieredStopAtLevel=1"]
          .filter(Boolean)
          .join(" "),
      };
      NodeChildProcess.execFileSync(javac, ["--release", "21", "-d", stubCls, ...stubFiles], {
        env,
      });
      NodeChildProcess.execFileSync(jarBin, [
        "--create",
        "--file",
        NodePath.join(pluginsDir, "stubs.jar"),
        "-C",
        stubCls,
        ".",
      ]);

      const out1 = NodePath.join(root, "built-1.jar");
      const out2 = NodePath.join(root, "built-2.jar");
      for (const out of [out1, out2]) {
        NodeChildProcess.execFileSync(
          process.execPath,
          [
            BUILD_SCRIPT,
            "--jdk",
            jdk,
            "--dbeaver",
            fakeEclipse,
            "--package",
            REVIEWED_PACKAGE,
            "--skip-tests",
            "--out",
            out,
          ],
          { env },
        );
      }

      const bytes1 = await NodeFSP.readFile(out1);
      const bytes2 = await NodeFSP.readFile(out2);
      expect(sha256(bytes1)).toBe(sha256(bytes2));

      const [built, reviewed] = await Promise.all([out1, REVIEWED_JAR].map(inspectAssistantJar));
      expect(built).toEqual(reviewed);
    },
  );
});
