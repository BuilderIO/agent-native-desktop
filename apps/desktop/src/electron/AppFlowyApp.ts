// @effect-diagnostics nodeBuiltinImport:off -- Native desktop app verification and isolated launch run inside Electron main.
// @effect-diagnostics globalDate:off -- Imperative Electron process launch records timestamps and polls readiness.
// @effect-diagnostics globalTimers:off -- Imperative Electron process launch polls local readiness.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

/** The official AppFlowy 0.15.3 (AGPL-3.0). Only its identity is kept, to recognize a copy installed by an earlier version. Source: `AppFlowy-IO/AppFlowy` at `commit`. */
export const APPFLOWY_RELEASE = {
  version: "0.15.3",
  commit: "8fcee27d9bd93aad4ee0191d5d8d915d6a9a4e93",
  bundleId: "com.appflowy.appflowy.flutter",
  teamId: "VHB67HRSZG",
  license: "AGPL-3.0",
} as const;

/** A source edition is re-identified so its preferences never mix with the official app's. */
export const APPFLOWY_EDITION_BUNDLE_ID = "com.agentnative.appflowy.edition";

/** The bridge the reviewed patch (agent-native/upstream/mods/appflowy) adds to a source edition. The signed release has none. */
export const APPFLOWY_BRIDGE = { version: "1.0.0" } as const;

/** The only actions the desktop forwards to the bridge. */
const BRIDGE_ACTIONS = new Set(["sync_assistants", "claim_pending_mentions", "post_thread_reply"]);

const BRIDGE_PATHS = new Set(["/health", "/action"]);
const LOCAL_MODE_KEY = "flutter.kCloudType";

const OFFICIAL_LAUNCH_BLOCKED =
  "Agent Native can't open the official AppFlowy privately. It keeps its settings in one place that every AppFlowy on this Mac shares, and Agent Native will not change them. Build your own edition on this Mac to open AppFlowy with its own settings.";

interface AppFlowyBridgeContext {
  readonly ok: boolean;
  readonly modVersion?: string;
  readonly appVersion?: string;
  readonly pendingMentionCount?: number;
  readonly assistants?: ReadonlyArray<{ readonly handle: string; readonly name: string }>;
}

export interface AppFlowyEdition {
  readonly mentions?: boolean;
  readonly markdown?: boolean;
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
  /** An official copy an earlier version put in this app's folder; Remove deletes it. Never launched. */
  readonly legacyManaged: boolean;
  readonly mentionsEnabled: boolean;
  readonly markdownEnabled: boolean;
  readonly assistantEnabled: boolean;
  /** Only a source edition carries the agent bridge. */
  readonly assistantAvailable: boolean;
  readonly running: boolean;
  readonly bridge: AppFlowyBridgeContext | null;
  readonly workspaceDir: string;
}

interface StoredState {
  mentionsEnabled: boolean;
  markdownEnabled: boolean;
  assistantEnabled: boolean;
  installedAt?: number | undefined;
  source?: "managed" | "system" | undefined;
  version?: string | undefined;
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
  ) => { readonly pid?: number | undefined } | Promise<{ readonly pid?: number | undefined }>;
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
    return new Promise<{ pid: number | undefined }>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve({ pid: child.pid });
      });
    });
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
        mentionsEnabled: parsed.mentionsEnabled === true,
        markdownEnabled: parsed.markdownEnabled === true,
        assistantEnabled: parsed.assistantEnabled === true,
        installedAt: parsed.installedAt,
        source: parsed.source,
        version: parsed.version,
      };
    } catch {
      return { assistantEnabled: false, mentionsEnabled: false, markdownEnabled: false };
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
          mentions: edition.mentions,
          markdown: edition.markdown,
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

  // Only the saved, opted-in edition launched by this profile can supply chat context.
  // A personal copy has the same executable name. Match the bridge, PID and full path.
  async function selectionPid() {
    if (!supported) return;
    const state = await readState();
    if (!state.assistantEnabled && !state.mentionsEnabled) return;
    const [bridge, pid, edition] = await Promise.all([
      readBridgeDescriptor(),
      NodeFSP.readFile(pidFilePath, "utf8").catch(() => ""),
      runner.edition?.().catch(() => null),
    ]);
    if (!bridge || !edition || bridge.pid !== Number(pid)) return;
    const { stdout } = await runner.execFile("/bin/ps", [
      "-ww",
      "-p",
      String(bridge.pid),
      "-o",
      "comm=",
    ]);
    if (stdout.trim() === NodePath.join(edition.appPath, "Contents", "MacOS", "AppFlowy"))
      return bridge.pid;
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
    const [detected, legacy, health] = await Promise.all([
      supported ? detectInstall() : Promise.resolve(null),
      readAppMetadata(managedAppPath),
      supported && (state.assistantEnabled || state.mentionsEnabled)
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
      legacyManaged: legacy?.bundleId === APPFLOWY_RELEASE.bundleId,
      mentionsEnabled:
        state.mentionsEnabled && detected?.source === "edition" && !!detected.mentions,
      markdownEnabled:
        state.markdownEnabled && detected?.source === "edition" && !!detected.markdown,
      assistantEnabled: state.assistantEnabled,
      assistantAvailable: detected?.source === "edition",
      running,
      bridge: running ? (health as unknown as AppFlowyBridgeContext) : null,
      workspaceDir: homeDir,
    };
  }

  async function setMentions(enabled: boolean) {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    return serialize(async () => {
      if (enabled && !(await runner.edition?.())?.mentions)
        throw new Error("Get Agent mentions before enabling it.");
      const state = await readState();
      await writeState({ ...state, mentionsEnabled: enabled });
      if (!enabled && !state.assistantEnabled) await NodeFSP.rm(bridgeFilePath, { force: true });
      return statusImpl();
    });
  }

  async function setMarkdown(enabled: boolean) {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    return serialize(async () => {
      if (enabled && !(await runner.edition?.())?.markdown)
        throw new Error("Get Export Markdown before enabling it.");
      await writeState({ ...(await readState()), markdownEnabled: enabled });
      return statusImpl();
    });
  }

  async function setAssistant(enabled: boolean): Promise<AppFlowyStatus> {
    if (!supported) throw new Error("AppFlowy requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      await writeState({ ...state, assistantEnabled: enabled });
      if (!enabled && !state.mentionsEnabled)
        await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
      return statusImpl();
    });
  }

  /**
   * Only the edition's own preference domain is ever read or written, and only its missing local-mode
   * key is set; a failed read stops the launch rather than counting as unset.
   */
  async function ensureEditionLocalMode() {
    let current: string | null = null;
    try {
      const { stdout } = await runner.execFile("/usr/bin/defaults", [
        "read",
        APPFLOWY_EDITION_BUNDLE_ID,
        LOCAL_MODE_KEY,
      ]);
      current = stdout.trim();
    } catch (error) {
      // Newer defaults distinguishes a missing domain from a missing key. Older
      // versions prefix the domain/default pair message with a timestamp and PID.
      const stderr = (error as { stderr?: unknown } | null)?.stderr;
      const detail = (
        typeof stderr === "string" ? stderr : error instanceof Error ? error.message : ""
      ).trim();
      if (
        detail !== `Error: Domain '${APPFLOWY_EDITION_BUNDLE_ID}' not found.` &&
        detail !==
          `Error: Could not find key '${LOCAL_MODE_KEY}' in domain '${APPFLOWY_EDITION_BUNDLE_ID}'.` &&
        !detail.endsWith(
          `The domain/default pair of (${APPFLOWY_EDITION_BUNDLE_ID}, ${LOCAL_MODE_KEY}) does not exist`,
        )
      ) {
        throw new Error("Could not read the AppFlowy edition's settings, so it was not launched.", {
          cause: error,
        });
      }
    }
    if (current === "0") return;
    if (current !== null) {
      throw new Error(
        "Your AppFlowy edition is already set up with an account. Open it directly; Agent Native will not change that.",
      );
    }
    await runner.execFile("/usr/bin/defaults", [
      "write",
      APPFLOWY_EDITION_BUNDLE_ID,
      LOCAL_MODE_KEY,
      "-string",
      "0",
    ]);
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
      if (!detected) throw new Error("Build AppFlowy on this Mac before launching it.");
      if (detected.source !== "edition") throw new Error(OFFICIAL_LAUNCH_BLOCKED);

      let state = await readState();
      const assistantEnabled = options?.assistantEnabled ?? state.assistantEnabled;
      if (options?.assistantEnabled !== undefined && assistantEnabled !== state.assistantEnabled) {
        state = { ...state, assistantEnabled };
        await writeState(state);
      }

      if ((await runningPid()) !== undefined) {
        await runner.execFile("/usr/bin/open", ["-a", detected.appPath]);
        return statusImpl();
      }

      await ensureEditionLocalMode();
      await NodeFSP.mkdir(homeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});

      const env: NodeJS.ProcessEnv = { ...process.env, CFFIXED_USER_HOME: homeDir };
      const mentionsEnabled = state.mentionsEnabled && detected.mentions;
      delete env.AGENT_NATIVE_APPFLOWY_MENTIONS;
      delete env.AGENT_NATIVE_APPFLOWY_TOOLBAR;
      if (mentionsEnabled) env.AGENT_NATIVE_APPFLOWY_MENTIONS = "1";
      if (assistantEnabled && mentionsEnabled) env.AGENT_NATIVE_APPFLOWY_TOOLBAR = "1";
      delete env.AGENT_NATIVE_APPFLOWY_MARKDOWN;
      if (state.markdownEnabled && detected.markdown) env.AGENT_NATIVE_APPFLOWY_MARKDOWN = "1";
      delete env.AGENT_NATIVE_APPFLOWY_TOKEN;
      delete env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE;
      if (assistantEnabled || mentionsEnabled) {
        env.AGENT_NATIVE_APPFLOWY_TOKEN = NodeCrypto.randomBytes(32).toString("hex");
        env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE = bridgeFilePath;
      }
      const { pid } = await runner.spawn(detected.execPath, [], env);
      if (pid === undefined) throw new Error("AppFlowy did not start.");
      await NodeFSP.writeFile(pidFilePath, String(pid), { mode: 0o600 });

      if (assistantEnabled || mentionsEnabled) {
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

  // Removing the old downloaded copy must leave today's source edition,
  // settings, bridge and user workspace untouched.
  async function removeLegacy(): Promise<AppFlowyStatus> {
    return serialize(async () => {
      if ((await runningPid()) !== undefined) throw new Error("Quit AppFlowy before removing it.");
      if ((await readAppMetadata(managedAppPath))?.bundleId !== APPFLOWY_RELEASE.bundleId)
        throw new Error("The old AppFlowy installation changed.");
      await NodeFSP.rm(managedAppPath, { recursive: true });
      signatureCache.clear();
      return statusImpl();
    });
  }

  async function remove(): Promise<AppFlowyStatus> {
    return serialize(async () => {
      if ((await runningPid()) !== undefined) throw new Error("Quit AppFlowy before removing it.");
      // The profile home holds the user's own pages; only the app and its wiring go. Preferences are
      // never touched, whatever the saved state says.
      await NodeFSP.rm(runtimeDir, { recursive: true, force: true });
      await NodeFSP.rm(managedAppPath, { recursive: true, force: true });
      await NodeFSP.rm(statePath, { force: true });
      signatureCache.clear();
      return statusImpl();
    });
  }

  return {
    status: statusImpl,
    launch,
    setAssistant,
    setMentions,
    setMarkdown,
    action,
    remove,
    removeLegacy,
    homeDir,
    runningPid,
    selectionPid,
    /** Changes when a setting that AppFlowy reads only at start changes. */
    reloadFingerprint: async () => {
      const state = await readState();
      return JSON.stringify([state.mentionsEnabled, state.markdownEnabled, state.assistantEnabled]);
    },
  };
}
