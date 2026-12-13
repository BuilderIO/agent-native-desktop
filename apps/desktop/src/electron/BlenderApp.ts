// @effect-diagnostics nodeBuiltinImport:off -- Native desktop app verification and isolated launch run inside Electron main.
// @effect-diagnostics globalDate:off -- Imperative Electron process launch records install timestamps.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import { BLENDER_MOD, purgeBlenderModFiles } from "./BlenderMod.ts";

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
const MOD_DISABLED_MESSAGE =
  "Blender native mod actions are temporarily disabled while safety verification completes.";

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
  readonly bridge: null;
}

interface StoredState {
  modEnabled: boolean;
  installedAt?: number | undefined;
  source?: "managed" | "system" | undefined;
  version?: string | undefined;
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
        modEnabled: false,
        installedAt: parsed.installedAt,
        source: parsed.source,
        version: parsed.version,
      };
    } catch {
      return { modEnabled: false };
    }
  }

  async function writeState(next: StoredState) {
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(base, `.state-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify({ ...next, modEnabled: false }), {
      flag: "wx",
      mode: 0o600,
    });
    await NodeFSP.rename(temp, statePath);
  }

  // Purge any previously installed add-on scripts and legacy bridge metadata without contacting Blender.
  async function containInstalledMod() {
    await purgeBlenderModFiles(base);
    await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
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

  async function status(): Promise<BlenderStatus> {
    await containInstalledMod();
    const detected = supported ? await detectInstall() : null;
    return {
      supported,
      installed: Boolean(detected),
      source: detected?.source ?? null,
      appPath: detected?.appPath ?? null,
      version: detected?.version ?? null,
      verified: detected?.verified ?? false,
      teamId: detected?.teamId ?? null,
      modEnabled: false,
      modId: BLENDER_MOD.id,
      modName: BLENDER_MOD.name,
      running: false,
      bridge: null,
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
      await containInstalledMod();
      const existing = await detectInstall();
      const state = await readState();
      if (existing) {
        await writeState({
          ...state,
          modEnabled: false,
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
        await containInstalledMod();
        await writeState({
          modEnabled: false,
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

  async function setMod(_enabled: boolean): Promise<BlenderStatus> {
    if (!supported) throw new Error("Blender desktop mods require an Apple silicon Mac.");
    return serialize(async () => {
      await containInstalledMod();
      const state = await readState();
      await writeState({ ...state, modEnabled: false });
      throw new Error(MOD_DISABLED_MESSAGE);
    });
  }

  async function launch(_options?: { readonly modEnabled?: boolean }): Promise<BlenderStatus> {
    if (!supported) throw new Error("Blender requires an Apple silicon Mac.");
    return serialize(async () => {
      await containInstalledMod();
      const detected = await detectInstall();
      if (!detected) throw new Error("Install Blender before launching it.");

      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        // Prevent embedded Python from writing .pyc files into the verified Blender.app bundle.
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONPYCACHEPREFIX: NodePath.join(runtimeDir, "pycache"),
      };
      delete env.BLENDER_USER_SCRIPTS;
      delete env.AGENT_NATIVE_BLENDER_TOKEN;
      delete env.AGENT_NATIVE_BLENDER_BRIDGE_FILE;

      runner.spawn(
        detected.execPath,
        ["--python-expr", "import sys; sys.dont_write_bytecode = True"],
        env,
      );
      return status();
    });
  }

  async function action(
    _name: string,
    _params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await containInstalledMod();
    throw new Error(MOD_DISABLED_MESSAGE);
  }

  async function remove(): Promise<BlenderStatus> {
    return serialize(async () => {
      await containInstalledMod();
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
