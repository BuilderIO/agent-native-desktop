// @effect-diagnostics nodeBuiltinImport:off -- Native desktop app verification and isolated launch run inside Electron main.
// @effect-diagnostics globalDate:off -- Imperative Electron process launch polls local readiness.
// @effect-diagnostics globalTimers:off -- Imperative Electron process launch polls local readiness.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import {
  BLENDER_MOD,
  activeModScriptsRoot,
  hasActiveBlenderMod,
  syncBlenderModFiles,
} from "./BlenderMod.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const BLENDER_RELEASE = {
  version: "5.3.1",
  sha256: "06033f8b57a87dc29cd93ad0046cb9b8aabfdcc7f03414bf31d652670da7288f",
  bundleId: "org.blenderfoundation.blender",
  teamId: "68UA947AUU",
  license: "GPL-3.0-or-later",
  mirrors: [
    "https://mirrors.ocf.berkeley.edu/blender/release/Blender5.3/blender-5.3.1-macos-arm64.dmg",
    "https://ftp.nluug.nl/pub/graphics/blender/release/Blender5.3/blender-5.3.1-macos-arm64.dmg",
    "https://mirror.clarkson.edu/blender/release/Blender5.3/blender-5.3.1-macos-arm64.dmg",
  ],
} as const;

const maxDownloadBytes = 600 * 1024 * 1024;

export interface BlenderBridgeContext {
  readonly ok: boolean;
  readonly blenderVersion?: string;
  readonly modId?: string;
  readonly modVersion?: string;
  readonly scene?: string;
  readonly renderEngine?: string;
  readonly activeObject?: string | null;
  readonly selectedObjects?: readonly string[];
  readonly objectCount?: number;
  readonly studioApplied?: boolean;
  readonly commentCount?: number;
  readonly comments?: ReadonlyArray<{
    readonly id: string;
    readonly agent: string;
    readonly text: string;
    readonly target?: string | null;
    readonly markerObject?: string;
  }>;
}

export interface BlenderStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly modEnabled: boolean;
  readonly modId: string;
  readonly modName: string;
  readonly running: boolean;
  readonly bridge: BlenderBridgeContext | null;
}

interface StoredState {
  modEnabled: boolean;
  installedAt?: number | undefined;
  source?: "managed" | "system" | undefined;
  version?: string | undefined;
}

interface BridgeDescriptor {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly blenderVersion?: string;
  readonly startedAt?: number;
}

export interface BlenderRunner {
  readonly execFile: (
    file: string,
    args: readonly string[],
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
  readonly spawn: (
    file: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ) => { readonly pid?: number | undefined };
  readonly fetchImpl: typeof fetch;
  readonly systemSearchPaths: readonly string[];
}

const defaultRunner: BlenderRunner = {
  execFile: (file, args) =>
    execFileAsync(file, [...args], {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 120_000,
    }),
  spawn: (file, args, env) => {
    const child = NodeChildProcess.spawn(file, [...args], {
      detached: true,
      stdio: "ignore",
      env,
    });
    child.unref();
    return child;
  },
  fetchImpl: fetch,
  systemSearchPaths: [
    "/Applications/Blender.app",
    NodePath.join(NodeOS.homedir(), "Applications", "Blender.app"),
  ],
};

function parsePlistValue(plist: string, key: string): string | null {
  const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`).exec(plist);
  return match?.[1]?.trim() ?? null;
}

async function readAppMetadata(appPath: string) {
  const execPath = NodePath.join(appPath, "Contents", "MacOS", "Blender");
  const plistPath = NodePath.join(appPath, "Contents", "Info.plist");
  const [execStat, plist] = await Promise.all([
    NodeFSP.stat(execPath).catch(() => undefined),
    NodeFSP.readFile(plistPath, "utf8").catch(() => undefined),
  ]);
  if (!execStat?.isFile() || !plist) return null;
  const bundleId = parsePlistValue(plist, "CFBundleIdentifier");
  const version = parsePlistValue(plist, "CFBundleShortVersionString");
  return { execPath, bundleId, version, mtimeMs: execStat.mtimeMs };
}

async function verifyCodeSignature(appPath: string, runner: BlenderRunner) {
  try {
    const detail = await runner.execFile("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    const combined = `${detail.stdout}\n${detail.stderr}`;
    const id = /^Identifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    const teamId = /^TeamIdentifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    if (id !== BLENDER_RELEASE.bundleId || teamId !== BLENDER_RELEASE.teamId) {
      return { verified: false, teamId };
    }
    await runner.execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
    return { verified: true, teamId };
  } catch {
    return { verified: false, teamId: null };
  }
}

async function sha256File(filePath: string) {
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(filePath), hash);
  return hash.digest("hex");
}

function isProcessAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function createBlenderApp(
  root: string,
  supported: boolean,
  runner: BlenderRunner = defaultRunner,
) {
  const base = NodePath.resolve(root);
  const managedAppPath = NodePath.join(base, "Blender.app");
  const statePath = NodePath.join(base, "state.json");
  const runtimeDir = NodePath.join(base, "runtime");
  const bridgeFilePath = NodePath.join(runtimeDir, "bridge.json");
  const signatureCache = new Map<
    string,
    { mtimeMs: number; verified: boolean; teamId: string | null }
  >();
  let busy: Promise<unknown> | null = null;

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    busy = task;
    try {
      return await task;
    } finally {
      if (busy === task) busy = null;
    }
  }

  async function readState(): Promise<StoredState> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<StoredState>;
      return {
        modEnabled: parsed.modEnabled !== false,
        installedAt: parsed.installedAt,
        source: parsed.source,
        version: parsed.version,
      };
    } catch {
      return { modEnabled: true };
    }
  }

  async function writeState(next: StoredState) {
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(base, `.state-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, statePath);
  }

  async function verifyCached(appPath: string, mtimeMs: number) {
    const cached = signatureCache.get(appPath);
    if (cached && cached.mtimeMs === mtimeMs) return cached;
    const result = await verifyCodeSignature(appPath, runner);
    const entry = { mtimeMs, ...result };
    signatureCache.set(appPath, entry);
    return entry;
  }

  async function detectInstall() {
    const candidates: Array<{ source: "managed" | "system"; path: string }> = [
      { source: "managed", path: managedAppPath },
      ...runner.systemSearchPaths.map((path) => ({ source: "system" as const, path })),
    ];
    for (const candidate of candidates) {
      const meta = await readAppMetadata(candidate.path);
      if (!meta || meta.bundleId !== BLENDER_RELEASE.bundleId) continue;
      const sig = await verifyCached(candidate.path, meta.mtimeMs);
      if (sig.verified) {
        return {
          source: candidate.source,
          appPath: candidate.path,
          execPath: meta.execPath,
          version: meta.version,
          verified: true,
          teamId: sig.teamId,
        };
      }
    }
    return null;
  }

  async function readBridgeDescriptor(): Promise<BridgeDescriptor | null> {
    try {
      const parsed = JSON.parse(
        await NodeFSP.readFile(bridgeFilePath, "utf8"),
      ) as Partial<BridgeDescriptor>;
      if (
        typeof parsed.pid !== "number" ||
        typeof parsed.port !== "number" ||
        typeof parsed.token !== "string" ||
        !parsed.token ||
        parsed.port < 1024 ||
        parsed.port > 65535
      ) {
        return null;
      }
      if (!isProcessAlive(parsed.pid)) {
        await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
        return null;
      }
      return parsed as BridgeDescriptor;
    } catch {
      return null;
    }
  }

  async function queryBridge(
    method: "GET" | "POST",
    path: "/health" | "/context" | "/action",
    body?: Record<string, unknown>,
    timeoutMs = 1500,
  ) {
    const desc = await readBridgeDescriptor();
    if (!desc) return null;
    try {
      const response = await runner.fetchImpl(`http://127.0.0.1:${desc.port}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${desc.token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return null;
      return (await response.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async function status(): Promise<BlenderStatus> {
    const [detected, state, bridgeHealth] = await Promise.all([
      supported ? detectInstall() : Promise.resolve(null),
      readState(),
      supported ? queryBridge("GET", "/health", undefined, 900) : Promise.resolve(null),
    ]);
    const running = Boolean(bridgeHealth?.ok);
    return {
      supported,
      installed: Boolean(detected),
      source: detected?.source ?? null,
      appPath: detected?.appPath ?? null,
      version: detected?.version ?? null,
      verified: detected?.verified ?? false,
      teamId: detected?.teamId ?? null,
      modEnabled: state.modEnabled,
      modId: BLENDER_MOD.id,
      modName: BLENDER_MOD.name,
      running,
      bridge: running ? (bridgeHealth as unknown as BlenderBridgeContext) : null,
    };
  }

  async function downloadVerifiedDmg(tempDmgPath: string) {
    let lastError: unknown;
    for (const mirrorUrl of BLENDER_RELEASE.mirrors) {
      try {
        await NodeFSP.rm(tempDmgPath, { force: true }).catch(() => {});
        const response = await runner.fetchImpl(mirrorUrl, {
          credentials: "omit",
          signal: AbortSignal.timeout(300_000),
        });
        if (!response.ok || !response.body) {
          throw new Error(`Mirror ${mirrorUrl} returned HTTP ${response.status}`);
        }
        let downloaded = 0;
        await NodeStreamPromises.pipeline(
          response.body,
          async function* (stream) {
            for await (const chunk of stream) {
              downloaded += chunk.byteLength;
              if (downloaded > maxDownloadBytes)
                throw new Error("Blender installer exceeds size limit.");
              yield chunk;
            }
          },
          NodeFS.createWriteStream(tempDmgPath, { flags: "wx", mode: 0o600 }),
        );
        const digest = await sha256File(tempDmgPath);
        if (digest !== BLENDER_RELEASE.sha256) {
          throw new Error(
            `Blender SHA-256 mismatch (expected ${BLENDER_RELEASE.sha256}, got ${digest}).`,
          );
        }
        return mirrorUrl;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Could not download verified Blender installer.");
  }

  async function install(): Promise<BlenderStatus> {
    if (!supported) throw new Error("Blender desktop installation requires an Apple silicon Mac.");
    return serialize(async () => {
      const existing = await detectInstall();
      const state = await readState();
      if (existing) {
        await syncBlenderModFiles(base, state.modEnabled);
        await writeState({
          ...state,
          source: existing.source,
          version: existing.version ?? BLENDER_RELEASE.version,
          installedAt: state.installedAt ?? Date.now(),
        });
        return status();
      }

      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      const workDir = await NodeFSP.mkdtemp(NodePath.join(base, ".install-"));
      const dmgPath = NodePath.join(workDir, `blender-${BLENDER_RELEASE.version}-macos-arm64.dmg`);
      const mountPoint = NodePath.join(workDir, "mount");
      const stagedApp = NodePath.join(workDir, "Blender.app");
      let mounted = false;
      try {
        await downloadVerifiedDmg(dmgPath);
        await NodeFSP.mkdir(mountPoint, { recursive: true, mode: 0o700 });
        await runner.execFile("/usr/bin/hdiutil", [
          "attach",
          "-nobrowse",
          "-readonly",
          "-mountpoint",
          mountPoint,
          dmgPath,
        ]);
        mounted = true;
        await runner.execFile("/usr/bin/ditto", [
          NodePath.join(mountPoint, "Blender.app"),
          stagedApp,
        ]);
        await runner.execFile("/usr/bin/hdiutil", ["detach", mountPoint]);
        mounted = false;

        const sig = await verifyCodeSignature(stagedApp, runner);
        if (!sig.verified) {
          throw new Error("Downloaded Blender app failed Apple Developer ID verification.");
        }

        const backup = `${managedAppPath}.prev-${NodeCrypto.randomUUID()}`;
        const hadPrev = await NodeFSP.stat(managedAppPath).then(
          () => true,
          () => false,
        );
        if (hadPrev) await NodeFSP.rename(managedAppPath, backup);
        try {
          await NodeFSP.rename(stagedApp, managedAppPath);
        } catch (error) {
          if (hadPrev) await NodeFSP.rename(backup, managedAppPath).catch(() => {});
          throw error;
        }
        if (hadPrev) await NodeFSP.rm(backup, { recursive: true, force: true }).catch(() => {});

        signatureCache.delete(managedAppPath);
        await syncBlenderModFiles(base, state.modEnabled);
        await writeState({
          modEnabled: state.modEnabled,
          source: "managed",
          version: BLENDER_RELEASE.version,
          installedAt: Date.now(),
        });
        return status();
      } finally {
        if (mounted) {
          await runner
            .execFile("/usr/bin/hdiutil", ["detach", mountPoint, "-force"])
            .catch(() => {});
        }
        await NodeFSP.rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  async function setMod(enabled: boolean): Promise<BlenderStatus> {
    if (!supported) throw new Error("Blender desktop mods require an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      await writeState({ ...state, modEnabled: enabled });
      await syncBlenderModFiles(base, enabled);
      if (!enabled) {
        await queryBridge("POST", "/action", { action: "revert_and_unregister" }, 5000);
        await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
      }
      return status();
    });
  }

  async function launch(options?: { readonly modEnabled?: boolean }): Promise<BlenderStatus> {
    if (!supported) throw new Error("Blender requires an Apple silicon Mac.");
    return serialize(async () => {
      const detected = await detectInstall();
      if (!detected) throw new Error("Install Blender before launching it.");

      const state = await readState();
      const modEnabled = options?.modEnabled ?? state.modEnabled;
      if (modEnabled !== state.modEnabled) {
        await writeState({ ...state, modEnabled });
      }
      await syncBlenderModFiles(base, modEnabled);

      const live = await queryBridge("GET", "/health", undefined, 800);
      if (live?.ok && modEnabled) {
        await runner.execFile("/usr/bin/open", ["-a", detected.appPath]).catch(() => {});
        return status();
      }

      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});

      const env: NodeJS.ProcessEnv = { ...process.env };
      if (modEnabled && (await hasActiveBlenderMod(base))) {
        env.BLENDER_USER_SCRIPTS = activeModScriptsRoot(base);
        env.AGENT_NATIVE_BLENDER_TOKEN = NodeCrypto.randomBytes(32).toString("hex");
        env.AGENT_NATIVE_BLENDER_BRIDGE_FILE = bridgeFilePath;
      } else {
        delete env.BLENDER_USER_SCRIPTS;
        delete env.AGENT_NATIVE_BLENDER_TOKEN;
        delete env.AGENT_NATIVE_BLENDER_BRIDGE_FILE;
      }

      runner.spawn(detected.execPath, [], env);

      if (modEnabled) {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const ready = await queryBridge("GET", "/health", undefined, 500);
          if (ready?.ok) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      return status();
    });
  }

  async function action(
    name: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!supported) throw new Error("Blender requires an Apple silicon Mac.");
    const reply = await queryBridge("POST", "/action", { action: name, ...params }, 45_000);
    if (!reply) {
      throw new Error(
        "Blender bridge is not connected. Launch Blender with the Agent Native mod enabled first.",
      );
    }
    if (reply.ok === false) {
      throw new Error(typeof reply.error === "string" ? reply.error : "Blender mod action failed.");
    }
    return reply;
  }

  async function remove(): Promise<BlenderStatus> {
    return serialize(async () => {
      await queryBridge("POST", "/action", { action: "revert_and_unregister" }, 3000);
      await syncBlenderModFiles(base, false);
      await NodeFSP.rm(runtimeDir, { recursive: true, force: true }).catch(() => {});
      // Never delete a system-installed /Applications/Blender.app; remove only the managed copy.
      await NodeFSP.rm(managedAppPath, { recursive: true, force: true }).catch(() => {});
      await NodeFSP.rm(statePath, { force: true }).catch(() => {});
      signatureCache.clear();
      return status();
    });
  }

  return {
    status,
    install,
    launch,
    setMod,
    action,
    remove,
  };
}
