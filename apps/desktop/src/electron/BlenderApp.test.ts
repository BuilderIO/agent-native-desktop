// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and mock bridges to verify containment and v1.0.4 safety.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { BLENDER_RELEASE, createBlenderApp, type BlenderRunner } from "./BlenderApp.ts";
import { BLENDER_MOD, activeModScriptPath, hasActiveBlenderMod } from "./BlenderMod.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "blender-safe-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBlenderBundle(appPath: string, version = BLENDER_RELEASE.version) {
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", "Blender"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${BLENDER_RELEASE.bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
}

function makeRunner(overrides: Partial<BlenderRunner> = {}): BlenderRunner {
  return {
    execFile: async (file, args) => {
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${BLENDER_RELEASE.bundleId}\nTeamIdentifier=${BLENDER_RELEASE.teamId}\n`,
        };
      }
      if (file === "/usr/bin/codesign" && args[0] === "--verify") {
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: [],
    allowRepairedMod: false,
    ...overrides,
  };
}

async function startMockBridge(
  handler: (
    req: NodeHttp.IncomingMessage,
    body: Record<string, unknown>,
  ) => Record<string, unknown>,
) {
  const received: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      received.push({ method: req.method ?? "GET", url: req.url ?? "/", body: parsed });
      const payload = handler(req, parsed);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
  return {
    port: addr.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("BlenderApp production default-off containment", () => {
  it("eagerly purges legacy v1.0.0 add-ons before status and never contacts a running legacy bridge", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    await NodeFSP.mkdir(launcherDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(launcherDir, "state.json"),
      JSON.stringify({ modEnabled: true, modVersion: "1.0.3", source: "system", version: "5.3.1" }),
    );
    const legacyScript = activeModScriptPath(launcherDir);
    await NodeFSP.mkdir(NodePath.dirname(legacyScript), { recursive: true });
    await NodeFSP.writeFile(legacyScript, "# legacy unsafe v1.0.0 script\n");
    expect(await hasActiveBlenderMod(launcherDir)).toBe(true);

    const token = NodeCrypto.randomBytes(16).toString("hex");
    const bridge = await startMockBridge(() => ({ ok: true, modVersion: "1.0.0" }));

    try {
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(launcherDir, "runtime", "bridge.json"),
        JSON.stringify({ pid: process.pid, port: bridge.port, token }),
      );

      const spawnedArgs: Array<readonly string[]> = [];
      const spawnedEnvs: NodeJS.ProcessEnv[] = [];
      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          spawn: (_file, args, env) => {
            spawnedArgs.push([...args]);
            spawnedEnvs.push({ ...env });
            return { pid: process.pid };
          },
          fetchImpl: fetch,
        }),
      );

      // Eager startup purge removes legacy files even before status() is called.
      await vi.waitFor(async () => {
        expect(await hasActiveBlenderMod(launcherDir)).toBe(false);
        expect(
          await NodeFSP.stat(NodePath.join(launcherDir, "runtime", "bridge.json")).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
      });

      const st = await blender.status();
      expect(st.installed).toBe(true);
      expect(st.verified).toBe(true);
      expect(st.modAvailable).toBe(false);
      expect(st.modEnabled).toBe(false);
      expect(st.running).toBe(false);
      expect(st.bridge).toBeNull();

      await expect(blender.setMod(true)).rejects.toThrow(/temporarily disabled/);
      await expect(blender.setMod(false)).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("apply_studio_showcase")).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("revert_changes")).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("revert_and_unregister")).rejects.toThrow(/temporarily disabled/);

      await blender.launch({ modEnabled: true });
      expect(spawnedEnvs).toHaveLength(1);
      expect(spawnedArgs[0]).toEqual([
        "--python-expr",
        "import sys; sys.dont_write_bytecode = True",
      ]);
      expect(spawnedEnvs[0]?.BLENDER_USER_SCRIPTS).toBeUndefined();
      expect(spawnedEnvs[0]?.AGENT_NATIVE_BLENDER_TOKEN).toBeUndefined();
      expect(spawnedEnvs[0]?.AGENT_NATIVE_BLENDER_BRIDGE_FILE).toBeUndefined();
      expect(spawnedEnvs[0]?.PYTHONDONTWRITEBYTECODE).toBe("1");
      expect(spawnedEnvs[0]?.PYTHONPYCACHEPREFIX).toContain("pycache");

      await blender.remove();
      expect(
        await NodeFSP.stat(systemApp).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(true);
      expect(bridge.received).toHaveLength(0);
    } finally {
      await bridge.close();
    }
  });

  it("still rejects untrusted Apple Team IDs and bad SHA-256 downloads", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const untrusted = createBlenderApp(
      NodePath.join(root, "u"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          file === "/usr/bin/codesign" && args[0] === "-dv"
            ? {
                stdout: "",
                stderr: `Identifier=${BLENDER_RELEASE.bundleId}\nTeamIdentifier=BAD999\n`,
              }
            : { stdout: "", stderr: "" },
      }),
    );
    expect((await untrusted.status()).verified).toBe(false);

    const badHash = createBlenderApp(
      NodePath.join(root, "h"),
      true,
      makeRunner({
        fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
      }),
    );
    await expect(badHash.install()).rejects.toThrow(/SHA-256 mismatch/);
  });
});

describe("BlenderApp opt-in v1.0.4 safe repair preview", () => {
  it("stays default off on legacy state.json, cleans stale bridges, and rejects previously running legacy 1.0.0 instances", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    // Legacy 0.2.862 state.json without modVersion must NOT auto-enable v1.0.4.
    await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(launcherDir, "state.json"),
      JSON.stringify({ modEnabled: true, source: "system", version: "5.3.1" }),
    );
    // Stale bridge.json with dead PID is cleaned up on status.
    const bridgeFile = NodePath.join(launcherDir, "runtime", "bridge.json");
    await NodeFSP.writeFile(
      bridgeFile,
      JSON.stringify({
        pid: 99999999,
        port: 54321,
        token: "stale",
        modVersion: BLENDER_MOD.version,
      }),
    );

    const legacyBridge = await startMockBridge(() => ({
      ok: true,
      modVersion: "1.0.0",
      scene: "Scene",
    }));

    try {
      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          fetchImpl: fetch,
          allowRepairedMod: true,
        }),
      );

      const st0 = await blender.status();
      expect(st0.modAvailable).toBe(true);
      expect(st0.modEnabled).toBe(false);
      expect(st0.running).toBe(false);
      expect(
        await NodeFSP.stat(bridgeFile).then(
          () => true,
          () => false,
        ),
      ).toBe(false);

      // Previously running legacy 1.0.0 bridge descriptor receives zero contact.
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: legacyBridge.port,
          token: "legacy-token",
          modVersion: "1.0.0",
        }),
      );
      expect((await blender.status()).running).toBe(false);
      await expect(blender.action("revert_changes")).rejects.toThrow(/verified v1\.0\.4/);
      expect(legacyBridge.received).toHaveLength(0);

      // Even if bridge.json claims 1.0.1, a live /health reporting 1.0.0 blocks /action completely.
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: legacyBridge.port,
          token: "legacy-token",
          modVersion: BLENDER_MOD.version,
        }),
      );
      expect((await blender.status()).running).toBe(false);
      await expect(blender.action("apply_studio_showcase")).rejects.toThrow(/verified v1\.0\.4/);
      expect(legacyBridge.received.every((entry) => entry.url === "/health")).toBe(true);
    } finally {
      await legacyBridge.close();
    }
  });

  it("writes bytecode-safe v1.0.4 script on opt-in, sends only unregister_only on disable, and never contacts bridge on remove", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const token = NodeCrypto.randomBytes(16).toString("hex");
    const bridge = await startMockBridge((req, body) => {
      if (req.url === "/health") {
        return { ok: true, modId: BLENDER_MOD.id, modVersion: BLENDER_MOD.version, objectCount: 3 };
      }
      return { ok: true, action: body.action, noop: body.action === "unregister_only" };
    });

    try {
      const spawnedArgs: Array<readonly string[]> = [];
      const spawnedEnvs: NodeJS.ProcessEnv[] = [];
      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          spawn: (_file, args, env) => {
            spawnedArgs.push([...args]);
            spawnedEnvs.push({ ...env });
            return { pid: process.pid };
          },
          fetchImpl: fetch,
          allowRepairedMod: true,
        }),
      );

      const enabledStatus = await blender.setMod(true);
      expect(enabledStatus.modEnabled).toBe(true);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(true);
      const writtenScript = await NodeFSP.readFile(activeModScriptPath(launcherDir), "utf8");
      expect(writtenScript.indexOf("sys.dont_write_bytecode = True")).toBeGreaterThan(-1);
      expect(writtenScript.indexOf("sys.dont_write_bytecode = True")).toBeLessThan(
        writtenScript.indexOf("import http.server"),
      );
      expect(writtenScript).not.toContain("revert_and_unregister");
      expect(writtenScript).not.toContain("agent_native_managed");

      // Wire live verified v1.0.4 bridge and test actions + non-mutating disable.
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      const bridgeFile = NodePath.join(launcherDir, "runtime", "bridge.json");
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: bridge.port,
          token,
          modVersion: BLENDER_MOD.version,
        }),
      );

      const live = await blender.status();
      expect(live.running).toBe(true);

      const applyRes = await blender.action("apply_studio_showcase", { accentHex: "#2563EB" });
      expect(applyRes.ok).toBe(true);

      await blender.setMod(false);
      const actionCalls = bridge.received
        .filter((entry) => entry.url === "/action")
        .map((entry) => entry.body.action);
      expect(actionCalls).toEqual(["apply_studio_showcase", "unregister_only"]);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(false);

      // Re-attach bridge file and prove remove() makes ZERO bridge calls and preserves system app.
      const beforeRemoveCount = bridge.received.length;
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: bridge.port,
          token,
          modVersion: BLENDER_MOD.version,
        }),
      );
      await blender.remove();
      expect(bridge.received.length).toBe(beforeRemoveCount);
      expect(
        await NodeFSP.stat(systemApp).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(true);
    } finally {
      await bridge.close();
    }
  });
});
