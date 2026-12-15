// @effect-diagnostics nodeBuiltinImport:off -- Native desktop app verification and isolated launch run inside Electron main.
// @effect-diagnostics globalDate:off -- Imperative Electron process launch records timestamps and polls readiness.
// @effect-diagnostics globalTimers:off -- Imperative Electron process launch polls local readiness.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

/** Official AppFlowy 0.15.3 (AGPL-3.0), Developer ID signed and notarized. Corresponding source: `AppFlowy-IO/AppFlowy` at `commit`. */
export const APPFLOWY_RELEASE = {
  version: "0.15.3",
  commit: "8fcee27d9bd93aad4ee0191d5d8d915d6a9a4e93",
  sha256: "6ee6f472ba5947fd6d54c2ba0097b8a7d6e9681f0a14e4f54af6ed02567f5bff",
  bytes: 120_954_511,
  bundleId: "com.appflowy.appflowy.flutter",
  teamId: "VHB67HRSZG",
  license: "AGPL-3.0",
  urls: [
    "https://github.com/AppFlowy-IO/AppFlowy/releases/download/0.15.3/AppFlowy-0.15.3-macos-arm64.dmg",
  ],
} as const;

/** A source edition is re-identified so its preferences never mix with the official app's. */
export const APPFLOWY_EDITION_BUNDLE_ID = "com.agentnative.appflowy.edition";

/** The bridge the reviewed patch (agent-native/mods/appflowy) adds to a source edition. The signed release has none. */
export const APPFLOWY_BRIDGE = { version: "1.0.0" } as const;

/** The only actions the desktop forwards to the bridge. */
const BRIDGE_ACTIONS = new Set(["sync_assistants", "claim_pending_mentions", "post_thread_reply"]);

const maxDownloadBytes = 200 * 1024 * 1024;
const BRIDGE_PATHS = new Set(["/health", "/action"]);
const LOCAL_MODE_KEY = "flutter.kCloudType";

interface AppFlowyBridgeContext {
  readonly ok: boolean;
  readonly modVersion?: string;
  readonly appVersion?: string;
  readonly pendingMentionCount?: number;
  readonly assistants?: ReadonlyArray<{ readonly handle: string; readonly name: string }>;
}

export interface AppFlowyEdition {
  readonly appPath: string;
}

export interface AppFlowyStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | "edition" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly assistantEnabled: boolean;
  /** Only a source edition carries the agent bridge. */
  readonly assistantAvailable: boolean;
  readonly running: boolean;
  readonly bridge: AppFlowyBridgeContext | null;
  readonly workspaceDir: string;
}

interface StoredState {
  assistantEnabled: boolean;
  installedAt?: number | undefined;
  source?: "managed" | "system" | undefined;
  version?: string | undefined;
  /** Preference domains this app created, so Remove deletes only what it made. */
  seededDomains?: string[] | undefined;
}

interface BridgeDescriptor {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly modVersion?: string;
}

export interface AppFlowyRunner {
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
  /** A kept source build, when the user has one. */
  readonly edition?: (() => Promise<AppFlowyEdition | null>) | undefined;
  /** A built but unsaved source edition, for a trial launch before Keep. */
  readonly previewEdition?: (() => Promise<AppFlowyEdition | null>) | undefined;
  /** How long Launch waits for the bridge before returning. */
  readonly readyTimeoutMs?: number | undefined;
}

const defaultRunner: AppFlowyRunner = {
  execFile: (file, args) =>
    execFileAsync(file, [...args], { maxBuffer: 4 * 1024 * 1024, timeout: 120_000 }),
  spawn: (file, args, env) => {
    const child = NodeChildProcess.spawn(file, [...args], { detached: true, stdio: "ignore", env });
    child.unref();
    return child;
  },
  fetchImpl: fetch,
  systemSearchPaths: [
    "/Applications/AppFlowy.app",
    NodePath.join(NodeOS.homedir(), "Applications", "AppFlowy.app"),
  ],
};

export function defaultAppFlowyRunner(
  edition?: AppFlowyRunner["edition"],
  previewEdition?: AppFlowyRunner["previewEdition"],
): AppFlowyRunner {
  return { ...defaultRunner, edition, previewEdition };
}

function parsePlistValue(plist: string, key: string): string | null {
  const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`).exec(plist);
  return match?.[1]?.trim() ?? null;
}

async function readAppMetadata(appPath: string) {
  const execPath = NodePath.join(appPath, "Contents", "MacOS", "AppFlowy");
  const plist = await NodeFSP.readFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    "utf8",
  ).catch(() => undefined);
  const execStat = await NodeFSP.stat(execPath).catch(() => undefined);
  if (!execStat?.isFile() || !plist) return null;
  return {
    execPath,
    bundleId: parsePlistValue(plist, "CFBundleIdentifier"),
    version: parsePlistValue(plist, "CFBundleShortVersionString"),
    mtimeMs: execStat.mtimeMs,
  };
}

async function verifyCodeSignature(appPath: string, runner: AppFlowyRunner) {
  try {
    const detail = await runner.execFile("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    const combined = `${detail.stdout}\n${detail.stderr}`;
    const id = /^Identifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    const teamId = /^TeamIdentifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    if (id !== APPFLOWY_RELEASE.bundleId || teamId !== APPFLOWY_RELEASE.teamId) {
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

export function createAppFlowyApp(root: string, supported: boolean, runner: AppFlowyRunner) {
  const base = NodePath.resolve(root);
  const managedAppPath = NodePath.join(base, "AppFlowy.app");
  const statePath = NodePath.join(base, "state.json");
  const profileDir = NodePath.join(base, "profile");
  /** Handed to the app as its home folder, so its documents and databases stay inside the profile. */
  const homeDir = NodePath.join(profileDir, "home");
  const runtimeDir = NodePath.join(profileDir, "runtime");
  const bridgeFilePath = NodePath.join(runtimeDir, "bridge.json");
  const signatureCache = new Map<
    string,
    { mtimeMs: number; verified: boolean; teamId: string | null }
  >();
  let busy: Promise<unknown> | null = null;
  const pidFilePath = NodePath.join(runtimeDir, "app.pid");

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    busy = task;
    try {
      return await task;
    } finally {
      if (busy === task) busy = null;
    }
  }

  /** The process this app started, even across Desktop restarts; the name check guards against a reused pid. */
  async function runningPid() {
    const pid = Number((await NodeFSP.readFile(pidFilePath, "utf8").catch(() => "")).trim());
    if (!isProcessAlive(pid)) return undefined;
    const { stdout } = await runner
      .execFile("/bin/ps", ["-p", String(pid), "-o", "comm="])
      .catch(() => ({ stdout: "" }));
    return NodePath.basename(stdout.trim()) === "AppFlowy" ? pid : undefined;
  }

  async function readState(): Promise<StoredState> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<StoredState>;
      return {
        assistantEnabled: parsed.assistantEnabled === true,
        installedAt: parsed.installedAt,
        source: parsed.source,
        version: parsed.version,
        seededDomains: Array.isArray(parsed.seededDomains)
          ? parsed.seededDomains.filter((entry): entry is string => typeof entry === "string")
          : [],
      };
    } catch {
      return { assistantEnabled: false, seededDomains: [] };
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

  async function detectInstall(preview = false) {
    const edition =
      (await (preview ? runner.previewEdition : runner.edition)?.().catch(() => null)) ?? null;
    if (edition) {
      const meta = await readAppMetadata(edition.appPath);
      if (meta?.bundleId === APPFLOWY_EDITION_BUNDLE_ID) {
        return {
          source: "edition" as const,
          appPath: edition.appPath,
          execPath: meta.execPath,
          bundleId: APPFLOWY_EDITION_BUNDLE_ID,
          version: meta.version,
          verified: false,
          teamId: null,
        };
      }
    }
    const candidates: Array<{ source: "managed" | "system"; path: string }> = [
      { source: "managed", path: managedAppPath },
      ...runner.systemSearchPaths.map((path) => ({ source: "system" as const, path })),
    ];
    for (const candidate of candidates) {
      const meta = await readAppMetadata(candidate.path);
      if (!meta || meta.bundleId !== APPFLOWY_RELEASE.bundleId) continue;
      const sig = await verifyCached(candidate.path, meta.mtimeMs);
      if (sig.verified) {
        return {
          source: candidate.source,
          appPath: candidate.path,
          execPath: meta.execPath,
          bundleId: APPFLOWY_RELEASE.bundleId,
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
        parsed.port > 65535 ||
        parsed.modVersion !== APPFLOWY_BRIDGE.version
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
    path: "/health" | "/action",
    body?: Record<string, unknown>,
    timeoutMs = 1500,
  ) {
    if (!BRIDGE_PATHS.has(path)) return null;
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
      const json = (await response.json()) as Record<string, unknown>;
      if (path === "/health" && json.modVersion !== APPFLOWY_BRIDGE.version) return null;
      return json;
    } catch {
      return null;
    }
  }

  async function statusImpl(): Promise<AppFlowyStatus> {
    const state = await readState();
    const [detected, health] = await Promise.all([
      supported ? detectInstall() : Promise.resolve(null),
      supported && state.assistantEnabled
        ? queryBridge("GET", "/health", undefined, 2_000)
        : Promise.resolve(null),
    ]);
    const running = Boolean(health?.ok);
    return {
      supported,
      installed: Boolean(detected),
      source: detected?.source ?? null,
      appPath: detected?.appPath ?? null,
      version: detected?.version ?? null,
      verified: detected?.verified ?? false,
      teamId: detected?.teamId ?? null,
      assistantEnabled: state.assistantEnabled,
      assistantAvailable: detected?.source === "edition",
      running,
      bridge: running ? (health as unknown as AppFlowyBridgeContext) : null,
      workspaceDir: homeDir,
    };
  }

  async function downloadVerifiedDmg(tempDmgPath: string) {
    let lastError: unknown;
    for (const url of APPFLOWY_RELEASE.urls) {
      try {
        await NodeFSP.rm(tempDmgPath, { force: true }).catch(() => {});
        const response = await runner.fetchImpl(url, {
          credentials: "omit",
          signal: AbortSignal.timeout(300_000),
        });
        if (!response.ok || !response.body) {
          throw new Error(`AppFlowy download returned HTTP ${response.status}`);
        }
        let downloaded = 0;
        await NodeStreamPromises.pipeline(
          response.body,
          async function* (stream) {
            for await (const chunk of stream) {
              downloaded += chunk.byteLength;
              if (downloaded > maxDownloadBytes) {
                throw new Error("AppFlowy installer exceeds size limit.");
              }
              yield chunk;
            }
          },
          NodeFS.createWriteStream(tempDmgPath, { flags: "wx", mode: 0o600 }),
        );
        const digest = await sha256File(tempDmgPath);
        if (digest !== APPFLOWY_RELEASE.sha256) {
          throw new Error(
            `AppFlowy SHA-256 mismatch (expected ${APPFLOWY_RELEASE.sha256}, got ${digest}).`,
          );
        }
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Could not download the verified AppFlowy installer.");
  }

  async function install(): Promise<AppFlowyStatus> {
    if (!supported) throw new Error("AppFlowy installation requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      const found = await detectInstall();
      const existing = found && found.source !== "edition" ? found : null;
      if (existing) {
        await writeState({
          ...state,
          source: existing.source,
          version: existing.version ?? APPFLOWY_RELEASE.version,
          installedAt: state.installedAt ?? Date.now(),
        });
        return statusImpl();
      }

      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      const workDir = await NodeFSP.mkdtemp(NodePath.join(base, ".install-"));
      const dmgPath = NodePath.join(workDir, `AppFlowy-${APPFLOWY_RELEASE.version}.dmg`);
      const mountPoint = NodePath.join(workDir, "mount");
      const stagedApp = NodePath.join(workDir, "AppFlowy.app");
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
          NodePath.join(mountPoint, "AppFlowy.app"),
          stagedApp,
        ]);
        await runner.execFile("/usr/bin/hdiutil", ["detach", mountPoint]);
        mounted = false;

        const sig = await verifyCodeSignature(stagedApp, runner);
        if (!sig.verified) {
          throw new Error("Downloaded AppFlowy failed Apple Developer ID verification.");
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
        await writeState({
          ...state,
          source: "managed",
          version: APPFLOWY_RELEASE.version,
          installedAt: Date.now(),
        });
        return statusImpl();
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

  async function setAssistant(enabled: boolean): Promise<AppFlowyStatus> {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      await writeState({ ...state, assistantEnabled: enabled });
      if (!enabled) await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
      return statusImpl();
    });
  }

  async function readDefault(domain: string) {
    try {
      const { stdout } = await runner.execFile("/usr/bin/defaults", [
        "read",
        domain,
        LOCAL_MODE_KEY,
      ]);
      return stdout.trim();
    } catch {
      return null;
    }
  }

  /**
   * AppFlowy opens at an account sign-in unless its saved settings say "local". The settings live in
   * a per-app macOS preference domain that the launch's private home folder cannot redirect, so this
   * sets only that one key, and only when the domain has no choice yet. An existing account setup in
   * the same domain is never changed.
   */
  async function ensureLocalMode(domain: string, state: StoredState) {
    const current = await readDefault(domain);
    if (current === "0") return state;
    if (current !== null) {
      throw new Error(
        "AppFlowy on this Mac is already set up with an account. Open it directly; Agent Native will not change that.",
      );
    }
    await runner.execFile("/usr/bin/defaults", ["write", domain, LOCAL_MODE_KEY, "-string", "0"]);
    const seeded = [...new Set([...(state.seededDomains ?? []), domain])];
    const next = { ...state, seededDomains: seeded };
    await writeState(next);
    return next;
  }

  async function launch(options?: {
    readonly assistantEnabled?: boolean;
    readonly preview?: boolean;
  }): Promise<AppFlowyStatus> {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    return serialize(async () => {
      const detected = await detectInstall(options?.preview === true);
      if (options?.preview && detected?.source !== "edition") {
        throw new Error("Build a preview before trying it.");
      }
      if (!detected) throw new Error("Install AppFlowy before launching it.");

      let state = await readState();
      const assistantEnabled =
        detected.source === "edition" && (options?.assistantEnabled ?? state.assistantEnabled);
      if (options?.assistantEnabled !== undefined && assistantEnabled !== state.assistantEnabled) {
        state = { ...state, assistantEnabled };
        await writeState(state);
      }

      if ((await runningPid()) !== undefined) {
        await runner.execFile("/usr/bin/open", ["-a", detected.appPath]).catch(() => {});
        return statusImpl();
      }

      state = await ensureLocalMode(detected.bundleId, state);
      await NodeFSP.mkdir(homeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});

      const env: NodeJS.ProcessEnv = { ...process.env, CFFIXED_USER_HOME: homeDir };
      delete env.AGENT_NATIVE_APPFLOWY_TOKEN;
      delete env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE;
      if (assistantEnabled) {
        env.AGENT_NATIVE_APPFLOWY_TOKEN = NodeCrypto.randomBytes(32).toString("hex");
        env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE = bridgeFilePath;
      }
      const pid = runner.spawn(detected.execPath, [], env).pid;
      if (pid !== undefined) await NodeFSP.writeFile(pidFilePath, String(pid), { mode: 0o600 });

      if (assistantEnabled) {
        const deadline = Date.now() + (runner.readyTimeoutMs ?? 20_000);
        while (Date.now() < deadline) {
          if ((await queryBridge("GET", "/health", undefined, 1_000))?.ok) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      return statusImpl();
    });
  }

  async function action(
    name: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    if (!BRIDGE_ACTIONS.has(name)) throw new Error("That AppFlowy action is not available.");
    const reply = await queryBridge("POST", "/action", { ...params, action: name }, 10_000);
    if (!reply) throw new Error("AppFlowy is not connected. Launch AppFlowy from Agent Native.");
    if (reply.ok === false) {
      throw new Error(typeof reply.error === "string" ? reply.error : "AppFlowy action failed.");
    }
    return reply;
  }

  async function remove(): Promise<AppFlowyStatus> {
    return serialize(async () => {
      if ((await runningPid()) !== undefined) throw new Error("Quit AppFlowy before removing it.");
      const state = await readState();
      // The profile home holds the user's own pages; only the app and its wiring go.
      await NodeFSP.rm(runtimeDir, { recursive: true, force: true }).catch(() => {});
      await NodeFSP.rm(managedAppPath, { recursive: true, force: true }).catch(() => {});
      for (const domain of state.seededDomains ?? []) {
        await runner.execFile("/usr/bin/defaults", ["delete", domain]).catch(() => {});
      }
      await NodeFSP.rm(statePath, { force: true }).catch(() => {});
      signatureCache.clear();
      return statusImpl();
    });
  }

  return { status: statusImpl, install, launch, setAssistant, action, remove, homeDir };
}
