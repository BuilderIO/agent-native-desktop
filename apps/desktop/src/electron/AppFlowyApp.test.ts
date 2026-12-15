// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and a mock loopback bridge.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  APPFLOWY_BRIDGE,
  APPFLOWY_EDITION_BUNDLE_ID,
  APPFLOWY_RELEASE,
  createAppFlowyApp,
  type AppFlowyRunner,
} from "./AppFlowyApp.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "appflowy-app-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBundle(
  appPath: string,
  version: string = APPFLOWY_RELEASE.version,
  bundleId: string = APPFLOWY_RELEASE.bundleId,
) {
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", "AppFlowy"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
}

/** Stands in for macOS preferences so tests never touch the real defaults database. */
function fakeDefaults(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const calls: string[][] = [];
  const handle = (file: string, args: readonly string[]) => {
    if (file !== "/usr/bin/defaults") return undefined;
    calls.push([...args]);
    const [verb, domain] = args;
    if (verb === "read") {
      const value = store.get(domain!);
      if (value === undefined) throw new Error("does not exist");
      return { stdout: `${value}\n`, stderr: "" };
    }
    if (verb === "write") store.set(domain!, args[4]!);
    if (verb === "delete") store.delete(domain!);
    return { stdout: "", stderr: "" };
  };
  return { store, calls, handle };
}

function makeRunner(overrides: Partial<AppFlowyRunner> = {}): AppFlowyRunner {
  const defaults = fakeDefaults();
  return {
    execFile: async (file, args) => {
      const handled = defaults.handle(file, args);
      if (handled) return handled;
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
        };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: [],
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
  modVersion: string = APPFLOWY_BRIDGE.version,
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

describe("AppFlowyApp", () => {
  it("pins the official release to a sha256, a signer and the corresponding source commit", () => {
    expect(APPFLOWY_RELEASE.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(APPFLOWY_RELEASE.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(APPFLOWY_RELEASE.license).toBe("AGPL-3.0");
  });

  it("is unsupported off Apple silicon and never installs or launches", async () => {
    const root = await makeTempDir();
    const app = createAppFlowyApp(root, false, makeRunner());
    expect((await app.status()).supported).toBe(false);
    await expect(app.install()).rejects.toThrow(/Apple silicon/);
    await expect(app.launch()).rejects.toThrow(/Apple silicon/);
    await expect(app.action("claim_pending_mentions")).rejects.toThrow(/Apple silicon/);
  });

  it("finds a verified system app and refuses one with the wrong signer", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const verified = createAppFlowyApp(
      NodePath.join(root, "a"),
      true,
      makeRunner({ systemSearchPaths: [systemApp] }),
    );
    expect(await verified.status()).toMatchObject({
      installed: true,
      source: "system",
      verified: true,
      teamId: APPFLOWY_RELEASE.teamId,
      assistantAvailable: false,
    });

    const forged = createAppFlowyApp(
      NodePath.join(root, "b"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          file === "/usr/bin/codesign" && args[0] === "-dv"
            ? {
                stdout: "",
                stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=EVIL000000\n`,
              }
            : { stdout: "", stderr: "" },
      }),
    );
    expect(await forged.status()).toMatchObject({ installed: false, verified: false });
    await expect(forged.launch()).rejects.toThrow(/Install AppFlowy/);
  });

  it("launches the signed app in a private home with local mode and no bridge", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const defaults = fakeDefaults();
    const app = createAppFlowyApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          defaults.handle(file, args) ?? {
            stdout: "",
            stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
          },
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          return { pid: 1 };
        },
      }),
    );
    await app.launch({ assistantEnabled: true });
    const [launch] = spawned;
    expect(launch?.file).toBe(NodePath.join(systemApp, "Contents", "MacOS", "AppFlowy"));
    expect(launch?.args).toEqual([]);
    expect(launch?.env.CFFIXED_USER_HOME).toBe(NodePath.join(root, "data", "profile", "home"));
    // The signed release has no bridge, so the opt-in is ignored rather than half-applied.
    expect(launch?.env.AGENT_NATIVE_APPFLOWY_TOKEN).toBeUndefined();
    expect(defaults.store.get(APPFLOWY_RELEASE.bundleId)).toBe("0");
    // The signed bundle is never written to.
    expect(await NodeFSP.readdir(NodePath.join(systemApp, "Contents"))).toEqual([
      "Info.plist",
      "MacOS",
    ]);
  });

  it("never changes an AppFlowy that already uses an account and removes only what it seeded", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const withAccount = fakeDefaults({ [APPFLOWY_RELEASE.bundleId]: "2" });
    let spawns = 0;
    const accountApp = createAppFlowyApp(
      NodePath.join(root, "a"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          withAccount.handle(file, args) ?? {
            stdout: "",
            stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
          },
        spawn: () => {
          spawns += 1;
          return { pid: 1 };
        },
      }),
    );
    await expect(accountApp.launch()).rejects.toThrow(/already set up with an account/);
    expect(spawns).toBe(0);
    expect(withAccount.calls.some((call) => call[0] === "write" || call[0] === "delete")).toBe(
      false,
    );

    const fresh = fakeDefaults();
    const data = NodePath.join(root, "b");
    const freshApp = createAppFlowyApp(
      data,
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          fresh.handle(file, args) ?? {
            stdout: "",
            stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
          },
      }),
    );
    await freshApp.launch();
    expect(fresh.store.has(APPFLOWY_RELEASE.bundleId)).toBe(true);
    await freshApp.remove();
    expect(fresh.store.has(APPFLOWY_RELEASE.bundleId)).toBe(false);
  });

  it("launches a kept source edition under its own bundle id with an opt-in bridge", async () => {
    const root = await makeTempDir();
    const edition = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(edition, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    const spawned: Array<{ env: NodeJS.ProcessEnv }> = [];
    const defaults = fakeDefaults();
    const app = createAppFlowyApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        edition: async () => ({ appPath: edition }),
        execFile: async (file, args) => defaults.handle(file, args) ?? { stdout: "", stderr: "" },
        spawn: (_file, _args, env) => {
          spawned.push({ env });
          return { pid: 1 };
        },
      }),
    );
    expect(await app.status()).toMatchObject({
      source: "edition",
      installed: true,
      verified: false,
      assistantAvailable: true,
    });
    await app.launch({ assistantEnabled: true });
    expect(spawned[0]?.env.AGENT_NATIVE_APPFLOWY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(spawned[0]?.env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE).toBe(
      NodePath.join(root, "data", "profile", "runtime", "bridge.json"),
    );
    expect(defaults.store.has(APPFLOWY_EDITION_BUNDLE_ID)).toBe(true);
    expect(defaults.store.has(APPFLOWY_RELEASE.bundleId)).toBe(false);
    await expect(app.launch({ preview: true })).rejects.toThrow(/preview/);
  });

  it("reads status and forwards only allow-listed actions through the verified bridge", async () => {
    const root = await makeTempDir();
    const bridge = await startBridge((path, body) =>
      path === "/health"
        ? { ok: true, modVersion: APPFLOWY_BRIDGE.version, pendingMentionCount: 1, assistants: [] }
        : { ok: true, echoed: body.action },
    );
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port);
      const app = createAppFlowyApp(data, true, makeRunner({ fetchImpl: fetch }));
      await app.setAssistant(true);
      expect(await app.status()).toMatchObject({
        running: true,
        bridge: { pendingMentionCount: 1 },
      });
      expect(await app.action("claim_pending_mentions")).toMatchObject({
        echoed: "claim_pending_mentions",
      });
      expect(bridge.received.at(-1)?.auth).toBe(`Bearer ${"t".repeat(40)}`);
      await expect(app.action("read_page")).rejects.toThrow(/not available/);
      await expect(app.action("execute")).rejects.toThrow(/not available/);
      expect(bridge.received.some((entry) => entry.body.action === "read_page")).toBe(false);
    } finally {
      await bridge.close();
    }
  });

  it("ignores a bridge from another version", async () => {
    const root = await makeTempDir();
    const bridge = await startBridge(() => ({ ok: true, modVersion: "0.0.1" }));
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port, "0.0.1");
      const app = createAppFlowyApp(data, true, makeRunner({ fetchImpl: fetch }));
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
    const bad = createAppFlowyApp(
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

  it("remove keeps the user's pages", async () => {
    const root = await makeTempDir();
    const data = NodePath.join(root, "data");
    await createFakeBundle(NodePath.join(data, "AppFlowy.app"));
    const pages = NodePath.join(data, "profile", "home", "Library", "Application Support");
    await NodeFSP.mkdir(pages, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(pages, "note.md"), "my page");
    const app = createAppFlowyApp(data, true, makeRunner());
    expect((await app.status()).installed).toBe(true);
    await app.remove();
    expect((await app.status()).installed).toBe(false);
    expect(await NodeFSP.readFile(NodePath.join(pages, "note.md"), "utf8")).toBe("my page");
  });
});
