// oxlint-disable effecttsgo/node-builtin-import -- Native desktop app verification and isolated launch run inside Electron main.
// oxlint-disable effecttsgo/global-date -- Imperative Electron process launch records timestamps and polls readiness.
// oxlint-disable effecttsgo/global-timers -- Imperative Electron process launch polls local readiness.
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import {
  dbeaverComparePatchSha256,
  dbeaverMermaidPatchSha256,
} from "@agent-native/shell/editorSources";
import {
  readModPackage,
  type ModPackage,
} from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const DBEAVER_RELEASE = {
  version: "26.3.0",
  sha256: "039e17ab96283211c8a649da4612036f305fe51978c84e4f7bf171cc95ec7eda",
  bytes: 125_913_020,
  bundleId: "org.jkiss.dbeaver.core.product",
  teamId: "42B6MDKMW8",
  license: "Apache-2.0",
  urls: [
    "https://github.com/dbeaver/dbeaver/releases/download/26.3.0/dbeaver-ce-26.3.0-macos-aarch64.dmg",
  ],
} as const;

/** The reviewed Agent Native bundle built from agent-native/upstream/mods/dbeaver/dbeaver-assistant (`native/dbeaver-assistant/build.ts --check` proves it). */
export const DBEAVER_ASSISTANT = {
  jarName: "assistant",
  id: "com.agentnative.dbeaver.assistant",
  version: "1.1.0",
  jarSha256: "80cae38db7ae78cce359cb9b5263c6714127e3adeadb10bb005be28bae71085f",
  packageId: "dbeaver-assistant",
  packageDigest: "7c59b87b6c7463db1b22894ade86c6958e6607672108adb89f77771e68937273",
} as const;

export const DBEAVER_MERMAID = {
  jarName: "mermaid",
  id: "com.agentnative.dbeaver.mermaid",
  version: "1.0.0",
  jarSha256: "a3fa443d115a877f3119f4870864247435be48c7dbda8fc47087ccdc26b98b77",
  packageId: "dbeaver-copy-mermaid",
  packageDigest: "bfb031a757ee87de8fdf2e162173cb5092824e235d255a3a1a96d0d88f820963",
} as const;

export const DBEAVER_COMPARE = {
  jarName: "compare",
  id: "com.agentnative.dbeaver.compare",
  version: "1.0.0",
  jarSha256: "6c17f1b5d8242bef4e907cc8901089599e84a3da9553ff392686d7c16d348a63",
  packageId: "dbeaver-compare-results",
  packageDigest: "47c48fc24be3ae523decf41065ecf28bf2e62a965afe8f8dd8148446b9535c31",
} as const;

const DBEAVER_QUERY_STUDIO = { id: "dbeaver-query-studio" } as const;

// DBeaver ignores toolbar visibility unless the matching isSet flag is present.
const hiddenRowCommands = Object.fromEntries(
  ["edit", "add", "copy", "delete", "first", "previous", "next", "last"].flatMap((command) => {
    const item = `org.jkiss.dbeaver.toolBarConfiguration.toolbars.[resultsetViewer.bottom].items.[org.jkiss.dbeaver.core.resultset.row.${command}]`;
    return [
      [`${item}.isSet`, "true"],
      [`${item}.visibility`, "false"],
    ];
  }),
);

/**
 * Workspace preferences the query studio mod owns, by Eclipse preference node. Disabling the mod
 * restores each value it replaced and deletes each key it added, so it stacks with the assistant.
 */
const DBEAVER_QUERY_STUDIO_PREFS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "org.jkiss.dbeaver.core": {
    ...hiddenRowCommands,
    "ui.statusBar.show.statusLine": "false",
    "resultset.show.filterPanel": "false",
    "resultset.show.attIcons": "false",
    "resultset.show.oddRows": "true",
    "resultset.show.colorizeDataTypes": "false",
    "resultset.show.rightJustifyNumbers": "true",
    "resultset.show.cellIcons": "false",
    "resultset.show.columnHeaderExtra": "NOTHING",
    "resultset.highlight.selectedRows": "true",
    "SQLEditor.Folding.enabled": "false",
    "SQLEditor.markOccurrences": "true",
  },
  "org.eclipse.ui.workbench": {
    "org.eclipse.jface.textfont": "1|Menlo|13.0|0|COCOA|1|",
    "org.jkiss.dbeaver.sql.resultset.font": "1|Menlo|12.0|0|COCOA|1|",
  },
  "org.eclipse.ui.editors": {
    lineNumberRuler: "true",
    currentLine: "true",
    printMargin: "false",
  },
};

interface ManagedPrefRecord {
  readonly value: string;
  readonly hadPrevious: boolean;
  readonly previous?: string | undefined;
}

type ManagedPrefs = Record<string, Record<string, ManagedPrefRecord>>;

function parsePrefsFile(raw: string) {
  const entries = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const at = line.indexOf("=");
    if (at > 0) entries.set(line.slice(0, at), line.slice(at + 1));
  }
  return entries;
}

function renderPrefsFile(entries: ReadonlyMap<string, string>) {
  return `${[...entries].map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

type Bundle = typeof DBEAVER_ASSISTANT | typeof DBEAVER_MERMAID | typeof DBEAVER_COMPARE;

export function readDBeaverPackage(packageDir: string, bundle: Bundle): ModPackage {
  const pkg = readModPackage(packageDir);
  if (
    pkg.manifest.app !== "dbeaver" ||
    pkg.manifest.id !== bundle.packageId ||
    pkg.manifest.kind !== "compiled" ||
    pkg.manifest.defaultOn
  ) {
    throw new Error("The DBeaver mod package identity is invalid.");
  }
  if (pkg.manifest.base !== DBEAVER_RELEASE.sha256) {
    throw new Error("The DBeaver mod package does not match the pinned DBeaver release.");
  }
  if (
    pkg.manifest.metadata?.bundleId !== bundle.id ||
    pkg.manifest.metadata?.bundleVersion !== bundle.version ||
    pkg.manifest.metadata?.jarSha256 !== bundle.jarSha256
  ) {
    throw new Error("The DBeaver mod package metadata does not match the reviewed bundle.");
  }
  if (pkg.digest !== bundle.packageDigest) {
    throw new Error("The DBeaver mod package does not match its reviewed checksum.");
  }
  if (
    bundle === DBEAVER_MERMAID &&
    NodeCrypto.hash("sha256", pkg.patch) !== dbeaverMermaidPatchSha256
  ) {
    throw new Error("Copy Mermaid does not match its reviewed source.");
  }
  if (
    bundle === DBEAVER_COMPARE &&
    NodeCrypto.hash("sha256", pkg.patch) !== dbeaverComparePatchSha256
  ) {
    throw new Error("Compare results does not match its reviewed source.");
  }
  return pkg;
}

/** The only actions the desktop forwards to the plugin. */
const MAX_SCRIPT_CHARS = 200_000;

/** A safe script file name: letters, digits, dot, dash, underscore and spaces, never hidden. */
function scriptFileStem(name: unknown): string {
  const cleaned =
    (typeof name === "string" ? name : "")
      .replace(/\.sql$/i, "")
      .replace(/[^A-Za-z0-9._ -]+/g, "-")
      .replace(/^[.\s-]+|[\s]+$/g, "")
      .slice(0, 60) || "";
  return cleaned || "Script";
}

const BRIDGE_ACTIONS = new Set(["sync_assistants", "claim_pending_mentions", "post_thread_reply"]);

const maxDownloadBytes = 200 * 1024 * 1024;
const BRIDGE_PATHS = new Set(["/health", "/action"]);

interface DBeaverBridgeContext {
  readonly ok: boolean;
  readonly modId?: string;
  readonly modVersion?: string;
  readonly enabled?: boolean;
  readonly dbeaverVersion?: string;
  readonly pendingMentionCount?: number;
  readonly assistants?: ReadonlyArray<{ readonly handle: string; readonly name: string }>;
}

export interface DBeaverEdition {
  readonly appPath: string;
  /** A JVM launcher library for builds that do not carry their own runtime. */
  readonly vm: string;
}

export interface DBeaverStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | "edition" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly assistantEnabled: boolean;
  readonly assistantId: string;
  readonly studioEnabled: boolean;
  readonly studioId: string;
  readonly mermaidEnabled: boolean;
  readonly compareEnabled: boolean;
  readonly studioRestartRequired: boolean;
  readonly running: boolean;
  readonly bridge: DBeaverBridgeContext | null;
}

interface StoredState {
  assistantEnabled: boolean;
  mermaidEnabled?: boolean | undefined;
  compareEnabled?: boolean | undefined;
  studioEnabled?: boolean | undefined;
  managedPrefs?: ManagedPrefs | undefined;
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

export interface DBeaverRunner {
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
  readonly modsDir: () => string | undefined;
  /** A kept source build, when the user has one. */
  readonly edition?: (() => Promise<DBeaverEdition | null>) | undefined;
  /** A built but unsaved source edition, for a trial launch before Keep. */
  readonly previewEdition?: (() => Promise<DBeaverEdition | null>) | undefined;
  /** How long Launch waits for the assistant bridge before returning. */
  readonly readyTimeoutMs?: number | undefined;
  /** Resolves when a cold-started DBeaver without the assistant bridge can take an open-document event. */
  readonly settleStartup?: (() => Promise<void>) | undefined;
}

const defaultRunner: Omit<DBeaverRunner, "modsDir"> = {
  execFile: (file, args) =>
    execFileAsync(file, [...args], { maxBuffer: 4 * 1024 * 1024, timeout: 120_000 }),
  spawn: (file, args, env) => {
    const child = NodeChildProcess.spawn(file, [...args], { detached: true, stdio: "ignore", env });
    child.unref();
    return child;
  },
  fetchImpl: fetchStoreDownload,
  systemSearchPaths: [
    "/Applications/DBeaver.app",
    NodePath.join(NodeOS.homedir(), "Applications", "DBeaver.app"),
  ],
};

export function defaultDBeaverRunner(
  modsDir: DBeaverRunner["modsDir"],
  edition?: DBeaverRunner["edition"],
  previewEdition?: DBeaverRunner["previewEdition"],
): DBeaverRunner {
  return { ...defaultRunner, modsDir, edition, previewEdition };
}

function parsePlistValue(plist: string, key: string): string | null {
  const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`).exec(plist);
  return match?.[1]?.trim() ?? null;
}

async function readAppMetadata(appPath: string) {
  const execPath = NodePath.join(appPath, "Contents", "MacOS", "dbeaver");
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

async function verifyCodeSignature(appPath: string, runner: DBeaverRunner) {
  try {
    const detail = await runner.execFile("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    const combined = `${detail.stdout}\n${detail.stderr}`;
    const id = /^Identifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    const teamId = /^TeamIdentifier=(.+)$/m.exec(combined)?.[1]?.trim() ?? null;
    if (id !== DBEAVER_RELEASE.bundleId || teamId !== DBEAVER_RELEASE.teamId) {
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

function fileUrlForBundles(path: string) {
  return `file:${encodeURI(path).replaceAll(",", "%2C")}`;
}

export function createDBeaverApp(root: string, supported: boolean, runner: DBeaverRunner) {
  const base = NodePath.resolve(root);
  const managedAppPath = NodePath.join(base, "DBeaver.app");
  const statePath = NodePath.join(base, "state.json");
  const profileDir = NodePath.join(base, "profile");
  const configDir = NodePath.join(profileDir, "configuration");
  const workspaceDir = NodePath.join(profileDir, "workspace");
  const pluginDir = NodePath.join(profileDir, "plugins");
  const runtimeDir = NodePath.join(profileDir, "runtime");
  // DBeaver resolves its global data folder (secure storage, settings, drivers) from DBEAVER_DATA.
  const dataRootDir = NodePath.join(profileDir, "data");
  const secureDir = NodePath.join(dataRootDir, "DBeaverData", "secure");
  const prefsDir = NodePath.join(
    workspaceDir,
    ".metadata",
    ".plugins",
    "org.eclipse.core.runtime",
    ".settings",
  );
  const bridgeFilePath = NodePath.join(runtimeDir, "bridge.json");
  const launchedFilePath = NodePath.join(runtimeDir, "launched.json");
  const signatureCache = new Map<
    string,
    { mtimeMs: number; verified: boolean; teamId: string | null }
  >();
  let busy: Promise<unknown> | null = null;

  /** Resolves once a DBeaver we just spawned is ready to take an open-document event. */
  let starting: Promise<void> | null = null;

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
        assistantEnabled: parsed.assistantEnabled === true,
        mermaidEnabled: parsed.mermaidEnabled === true,
        compareEnabled: parsed.compareEnabled === true,
        studioEnabled: parsed.studioEnabled === true,
        managedPrefs: parsed.managedPrefs,
        installedAt: parsed.installedAt,
        source: parsed.source,
        version: parsed.version,
      };
    } catch {
      return { assistantEnabled: false };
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
    // A failed check can be momentary, so only a pass is worth remembering.
    if (result.verified) signatureCache.set(appPath, entry);
    return entry;
  }

  async function detectInstall(preview = false) {
    const edition =
      (await (preview ? runner.previewEdition : runner.edition)?.().catch(() => null)) ?? null;
    if (edition) {
      const meta = await readAppMetadata(edition.appPath);
      if (meta?.bundleId === DBEAVER_RELEASE.bundleId) {
        return {
          source: "edition" as const,
          appPath: edition.appPath,
          execPath: meta.execPath,
          version: meta.version,
          verified: false,
          teamId: null,
          vm: edition.vm,
        };
      }
    }
    const candidates: Array<{ source: "managed" | "system"; path: string }> = [
      { source: "managed", path: managedAppPath },
      ...runner.systemSearchPaths.map((path) => ({ source: "system" as const, path })),
    ];
    for (const candidate of candidates) {
      const meta = await readAppMetadata(candidate.path);
      if (!meta || meta.bundleId !== DBEAVER_RELEASE.bundleId) continue;
      const sig = await verifyCached(candidate.path, meta.mtimeMs);
      if (sig.verified) {
        return {
          source: candidate.source,
          appPath: candidate.path,
          execPath: meta.execPath,
          version: meta.version,
          verified: true,
          teamId: sig.teamId,
          vm: undefined,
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
        parsed.modVersion !== DBEAVER_ASSISTANT.version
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

  /** The DBeaver this app started and that is still running on the private workspace, if any. */
  async function readRunningLaunch(): Promise<{
    readonly pid: number;
    readonly execPath: string;
    readonly assistant: boolean;
  } | null> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(launchedFilePath, "utf8")) as {
        pid?: unknown;
        execPath?: unknown;
        assistant?: unknown;
      };
      if (typeof parsed.pid !== "number" || typeof parsed.execPath !== "string") return null;
      if (!isProcessAlive(parsed.pid)) return null;
      const { stdout } = await runner.execFile("/bin/ps", [
        "-p",
        String(parsed.pid),
        "-o",
        "command=",
      ]);
      return stdout.includes(workspaceDir)
        ? { pid: parsed.pid, execPath: parsed.execPath, assistant: parsed.assistant === true }
        : null;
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
      if (path === "/health" && json.modVersion !== DBEAVER_ASSISTANT.version) return null;
      return json;
    } catch {
      return null;
    }
  }

  /** Switches the running plugin on or off. False when no current DBeaver answers. */
  async function setBridgeEnabled(enabled: boolean) {
    const reply = await queryBridge("POST", "/action", { action: "set_enabled", enabled });
    return reply?.ok === true;
  }

  async function statusImpl(): Promise<DBeaverStatus> {
    const [detected, found] = await Promise.all([
      supported ? detectInstall() : Promise.resolve(null),
      supported ? queryBridge("GET", "/health", undefined, 2_000) : Promise.resolve(null),
    ]);
    // Read after the probe so the correction below never carries a choice that was just changed.
    const state = await readState();
    // The saved choice wins: a plugin that disagrees with it is brought back in line.
    const health =
      found?.ok && (found.enabled !== false) !== state.assistantEnabled
        ? (await setBridgeEnabled(state.assistantEnabled))
          ? { ...found, enabled: state.assistantEnabled }
          : null
        : found;
    const running = state.assistantEnabled && Boolean(health?.ok) && health?.enabled !== false;
    return {
      supported,
      installed: Boolean(detected),
      source: detected?.source ?? null,
      appPath: detected?.appPath ?? null,
      version: detected?.version ?? null,
      verified: detected?.verified ?? false,
      teamId: detected?.teamId ?? null,
      assistantEnabled: state.assistantEnabled,
      assistantId: DBEAVER_ASSISTANT.id,
      studioEnabled: state.studioEnabled === true,
      studioId: DBEAVER_QUERY_STUDIO.id,
      mermaidEnabled: state.mermaidEnabled === true,
      compareEnabled: state.compareEnabled === true,
      studioRestartRequired: (state.studioEnabled === true) !== Boolean(state.managedPrefs),
      running,
      bridge: running ? (health as unknown as DBeaverBridgeContext) : null,
    };
  }

  async function downloadVerifiedDmg(tempDmgPath: string) {
    let lastError: unknown;
    for (const url of DBEAVER_RELEASE.urls) {
      try {
        await NodeFSP.rm(tempDmgPath, { force: true }).catch(() => {});
        const response = await runner.fetchImpl(url, {
          credentials: "omit",
          signal: AbortSignal.timeout(300_000),
        });
        if (!response.ok || !response.body) {
          throw new Error(`DBeaver download returned HTTP ${response.status}`);
        }
        let downloaded = 0;
        await NodeStreamPromises.pipeline(
          response.body,
          async function* (stream) {
            for await (const chunk of stream) {
              downloaded += chunk.byteLength;
              if (downloaded > maxDownloadBytes) {
                throw new Error("DBeaver installer exceeds size limit.");
              }
              yield chunk;
            }
          },
          NodeFS.createWriteStream(tempDmgPath, { flags: "wx", mode: 0o600 }),
        );
        const digest = await sha256File(tempDmgPath);
        if (digest !== DBEAVER_RELEASE.sha256) {
          throw new Error(
            `DBeaver SHA-256 mismatch (expected ${DBEAVER_RELEASE.sha256}, got ${digest}).`,
          );
        }
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Could not download the verified DBeaver installer.");
  }

  async function install(): Promise<DBeaverStatus> {
    if (!supported) throw new Error("DBeaver installation requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      const found = await detectInstall();
      const existing = found && found.source !== "edition" ? found : null;
      if (existing) {
        await writeState({
          ...state,
          source: existing.source,
          version: existing.version ?? DBEAVER_RELEASE.version,
          installedAt: state.installedAt ?? Date.now(),
        });
        return statusImpl();
      }

      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      const workDir = await NodeFSP.mkdtemp(NodePath.join(base, ".install-"));
      const dmgPath = NodePath.join(workDir, `dbeaver-ce-${DBEAVER_RELEASE.version}.dmg`);
      const mountPoint = NodePath.join(workDir, "mount");
      const stagedApp = NodePath.join(workDir, "DBeaver.app");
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
          NodePath.join(mountPoint, "DBeaver.app"),
          stagedApp,
        ]);
        await runner.execFile("/usr/bin/hdiutil", ["detach", mountPoint]);
        mounted = false;

        const sig = await verifyCodeSignature(stagedApp, runner);
        if (!sig.verified) {
          throw new Error("Downloaded DBeaver failed Apple Developer ID verification.");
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
          version: DBEAVER_RELEASE.version,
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

  async function setAssistant(enabled: boolean): Promise<DBeaverStatus> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      await writeState({ ...state, assistantEnabled: enabled });
      if (!enabled && (await readBridgeDescriptor()) && !(await setBridgeEnabled(false))) {
        throw new Error("Could not turn the assistant off in DBeaver. Quit DBeaver to be sure.");
      }
      return statusImpl();
    });
  }

  /**
   * Brings the isolated workspace preferences in line with the saved query studio choice. A value
   * the person changed since is left alone; one the mod replaced comes back when it turns off.
   */
  async function syncStudioPrefs(): Promise<void> {
    const state = await readState();
    const wanted = state.studioEnabled === true ? DBEAVER_QUERY_STUDIO_PREFS : {};
    const previous = state.managedPrefs ?? {};
    const next: ManagedPrefs = {};
    for (const node of new Set([...Object.keys(previous), ...Object.keys(wanted)])) {
      // Older installs forced dark mode. Defer restoring their theme until removal because
      // Eclipse caches theme colors separately and a live upgrade can leave a mixed palette.
      if (state.studioEnabled && node === "org.eclipse.e4.ui.css.swt.theme" && previous[node]) {
        next[node] = previous[node];
        continue;
      }
      const file = NodePath.join(prefsDir, `${node}.prefs`);
      let raw: string | undefined;
      try {
        raw = await NodeFSP.readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const entries = parsePrefsFile(raw ?? "");
      const records: Record<string, ManagedPrefRecord> = {};
      for (const [key, record] of Object.entries(previous[node] ?? {})) {
        if (Object.hasOwn(wanted[node] ?? {}, key)) {
          records[key] = record;
        } else if (entries.get(key) === record.value) {
          if (record.hadPrevious && record.previous !== undefined) {
            entries.set(key, record.previous);
          } else {
            entries.delete(key);
          }
        }
      }
      for (const [key, value] of Object.entries(wanted[node] ?? {})) {
        const existing = records[key];
        if (existing) {
          // The person edited it since; keep their value and the saved way back.
          if (entries.get(key) === existing.value) entries.set(key, value);
          records[key] = { ...existing, value };
        } else {
          const had = entries.get(key);
          records[key] =
            had === undefined
              ? { value, hadPrevious: false }
              : { value, hadPrevious: true, previous: had };
          entries.set(key, value);
        }
      }
      if (Object.keys(records).length > 0) next[node] = records;
      entries.set("eclipse.preferences.version", entries.get("eclipse.preferences.version") ?? "1");
      const onlyVersion = entries.size === 1;
      if (onlyVersion && raw === undefined) continue;
      if (onlyVersion && Object.keys(previous[node] ?? {}).length > 0 && raw !== undefined) {
        await NodeFSP.rm(file, { force: true });
        continue;
      }
      await NodeFSP.mkdir(prefsDir, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(file, renderPrefsFile(entries), { mode: 0o600 });
    }
    const persisted = await readState();
    await writeState({
      ...persisted,
      managedPrefs: Object.keys(next).length > 0 ? next : undefined,
    });
  }

  async function setMermaid(enabled: boolean): Promise<DBeaverStatus> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    return serialize(async () => {
      await writeState({ ...(await readState()), mermaidEnabled: enabled });
      return statusImpl();
    });
  }

  async function setCompare(enabled: boolean): Promise<DBeaverStatus> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    return serialize(async () => {
      await writeState({ ...(await readState()), compareEnabled: enabled });
      return statusImpl();
    });
  }

  async function setStudio(enabled: boolean): Promise<DBeaverStatus> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    return serialize(async () => {
      const state = await readState();
      await writeState({ ...state, studioEnabled: enabled });
      // A running DBeaver rewrites its preferences on exit, so those changes wait for the next launch.
      if (!(await readRunningLaunch())) await syncStudioPrefs();
      return statusImpl();
    });
  }

  /**
   * Writes a private configuration area next to the isolated workspace. The app bundle is never
   * modified, so its Developer ID signature stays valid and DBeaver's own data folder is not read.
   */
  async function prepareProfile(appPath: string, enabled: Bundle[]) {
    const verified = [];
    for (const bundle of enabled) {
      const dir = runner.modsDir();
      if (!dir) throw new Error("The DBeaver mod package is missing from this build.");
      readDBeaverPackage(NodePath.join(dir, bundle.packageId), bundle);
      const name = bundle.jarName;
      const bytes = await NodeFSP.readFile(NodePath.join(dir, name + ".jar"));
      if (NodeCrypto.hash("sha256", bytes) !== bundle.jarSha256) {
        throw new Error("The bundled DBeaver mod did not match its reviewed version.");
      }
      verified.push({ bundle, name, bytes });
    }
    if (!enabled.includes(DBEAVER_COMPARE)) {
      await NodeFSP.rm(
        NodePath.join(pluginDir, `compare-${DBEAVER_COMPARE.jarSha256.slice(0, 12)}.jar`),
        { force: true },
      );
    }
    const installConfig = NodePath.join(appPath, "Contents", "Eclipse", "configuration");
    const bundlesDir = NodePath.join(configDir, "org.eclipse.equinox.simpleconfigurator");
    await NodeFSP.rm(configDir, { recursive: true, force: true });
    await NodeFSP.mkdir(bundlesDir, { recursive: true, mode: 0o700 });
    await NodeFSP.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
    await NodeFSP.copyFile(
      NodePath.join(installConfig, "config.ini"),
      NodePath.join(configDir, "config.ini"),
    );
    let bundles = await NodeFSP.readFile(
      NodePath.join(installConfig, "org.eclipse.equinox.simpleconfigurator", "bundles.info"),
      "utf8",
    );
    for (const { bundle, name, bytes } of verified) {
      await NodeFSP.mkdir(pluginDir, { recursive: true, mode: 0o700 });
      const jarPath = NodePath.join(pluginDir, `${name}-${bundle.jarSha256.slice(0, 12)}.jar`);
      await NodeFSP.writeFile(jarPath, bytes, { mode: 0o600 });
      if (!bundles.endsWith("\n")) bundles += "\n";
      bundles += `${bundle.id},${bundle.version},${fileUrlForBundles(jarPath)},4,${bundle === DBEAVER_ASSISTANT}\n`;
    }
    await NodeFSP.writeFile(NodePath.join(bundlesDir, "bundles.info"), bundles, { mode: 0o600 });
  }

  /**
   * Points DBeaver at a data root inside the profile instead of ~/Library/DBeaverData. The launcher
   * copies the shared Eclipse secure storage into a missing secure_storage, so create it empty
   * first; appending never truncates passwords this profile already saved.
   */
  async function prepareDataRoot() {
    await NodeFSP.mkdir(secureDir, { recursive: true, mode: 0o700 });
    const handle = await NodeFSP.open(
      NodePath.join(secureDir, "secure_storage"),
      NodeFS.constants.O_WRONLY |
        NodeFS.constants.O_CREAT |
        NodeFS.constants.O_APPEND |
        NodeFS.constants.O_NOFOLLOW,
      0o600,
    );
    await handle.close();
  }

  async function launch(options?: {
    readonly assistantEnabled?: boolean;
    readonly preview?: boolean;
  }): Promise<DBeaverStatus> {
    return (await launchOpening(options)).status;
  }

  /**
   * `openFile` rides on a cold start (`-f`) so the script opens in the one managed instance; a
   * separate `open -a` right after spawn would start a second DBeaver on the default workspace.
   */
  async function launchOpening(options?: {
    readonly assistantEnabled?: boolean;
    readonly preview?: boolean;
    readonly openFile?: string;
  }): Promise<{ status: DBeaverStatus; openedFile: boolean }> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    return serialize(async () => {
      const detected = await detectInstall(options?.preview === true);
      if (options?.preview && detected?.source !== "edition") {
        throw new Error("Build a preview before trying it.");
      }
      if (!detected) throw new Error("Install DBeaver before launching it.");

      const state = await readState();
      const assistantEnabled = options?.assistantEnabled ?? state.assistantEnabled;
      if (assistantEnabled !== state.assistantEnabled) {
        await writeState({ ...state, assistantEnabled });
      }

      // A second process on the same workspace would also wipe the configuration the first one is using.
      const running = await readRunningLaunch();
      if (running && running.execPath !== detected.execPath) {
        throw new Error("Quit DBeaver before launching a different edition.");
      }
      const live = assistantEnabled ? await queryBridge("GET", "/health", undefined, 800) : null;
      if (running || live?.ok) {
        // A second open while DBeaver is still starting would launch an unmanaged second instance.
        if (starting) await starting;
        await runner.execFile("/usr/bin/open", ["-a", detected.appPath]).catch(() => {});
        if (running && assistantEnabled && !running.assistant) {
          throw new Error("Quit DBeaver, then launch again to add the assistant.");
        }
        return { status: await statusImpl(), openedFile: false };
      }

      await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
      await NodeFSP.rm(bridgeFilePath, { force: true }).catch(() => {});
      const bundles: Bundle[] = [];
      if (assistantEnabled) bundles.push(DBEAVER_ASSISTANT);
      if (state.mermaidEnabled) bundles.push(DBEAVER_MERMAID);
      if (state.compareEnabled) bundles.push(DBEAVER_COMPARE);
      await prepareProfile(detected.appPath, bundles);
      await prepareDataRoot();
      await syncStudioPrefs();

      const env: NodeJS.ProcessEnv = { ...process.env, DBEAVER_DATA: dataRootDir };
      delete env.DBEAVER_WORKSPACE;
      delete env.AGENT_NATIVE_DBEAVER_TOKEN;
      delete env.AGENT_NATIVE_DBEAVER_BRIDGE_FILE;
      if (assistantEnabled) {
        env.AGENT_NATIVE_DBEAVER_TOKEN = NodeCrypto.randomBytes(32).toString("hex");
        env.AGENT_NATIVE_DBEAVER_BRIDGE_FILE = bridgeFilePath;
      }
      const child = runner.spawn(
        detected.execPath,
        [
          ...(detected.vm ? ["-vm", detected.vm] : []),
          "-data",
          workspaceDir,
          "-configuration",
          configDir,
          "-nosplash",
          ...(options?.openFile ? ["-f", options.openFile] : []),
        ],
        env,
      );
      if (child.pid) {
        await NodeFSP.writeFile(
          launchedFilePath,
          JSON.stringify({
            pid: child.pid,
            execPath: detected.execPath,
            assistant: assistantEnabled,
          }),
          { mode: 0o600 },
        );
      }

      if (assistantEnabled) {
        // DBeaver's own first-run wizard can keep the bridge down for a while; status polling picks it up.
        const deadline = Date.now() + (runner.readyTimeoutMs ?? 20_000);
        while (Date.now() < deadline) {
          if ((await queryBridge("GET", "/health", undefined, 1_000))?.ok) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!assistantEnabled) {
        // No bridge to poll, so give the workbench a fixed window before anything else opens a file.
        const settle =
          runner.settleStartup?.() ??
          new Promise<void>((resolve) => {
            setTimeout(resolve, 10_000);
          });
        const mine = settle.then(() => {
          if (starting === mine) starting = null;
        });
        starting = mine;
      }
      return { status: await statusImpl(), openedFile: options?.openFile !== undefined };
    });
  }

  /**
   * Saves SQL as a script in the managed workspace and opens it in DBeaver through the macOS
   * open-document event, so chat can write a script without screen control. Never runs SQL.
   */
  async function writeScript(params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sql = params?.sql;
    if (typeof sql !== "string" || !sql.trim() || sql.length > MAX_SCRIPT_CHARS) {
      throw new Error("Give the SQL to write (up to 200,000 characters).");
    }
    const stem = scriptFileStem(params?.name);
    const dir = NodePath.join(workspaceDir, "General", "Scripts");
    await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
    let file = "";
    for (let n = 1; n < 100 && !file; n++) {
      const candidate = NodePath.join(dir, n === 1 ? `${stem}.sql` : `${stem}-${n}.sql`);
      try {
        // "wx" never overwrites a script the user already has; O_NOFOLLOW refuses a planted link.
        const handle = await NodeFSP.open(
          candidate,
          NodeFS.constants.O_WRONLY |
            NodeFS.constants.O_CREAT |
            NodeFS.constants.O_EXCL |
            NodeFS.constants.O_NOFOLLOW,
          0o600,
        );
        await handle.writeFile(sql.endsWith("\n") ? sql : `${sql}\n`);
        await handle.close();
        file = candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    if (!file) throw new Error("Too many scripts share that name. Choose another name.");
    let started: { status: DBeaverStatus; openedFile: boolean };
    try {
      started = await launchOpening({ openFile: file });
    } catch (error) {
      await NodeFSP.rm(file, { force: true }).catch(() => {});
      throw error;
    }
    const appPath = started.status.appPath;
    if (!appPath) {
      await NodeFSP.rm(file, { force: true }).catch(() => {});
      throw new Error("Install DBeaver before writing a script.");
    }
    if (!started.openedFile) await runner.execFile("/usr/bin/open", ["-a", appPath, file]);
    return { ok: true, file: NodePath.basename(file), path: file };
  }

  async function action(
    name: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!supported) throw new Error("DBeaver requires an Apple silicon Mac.");
    if (name === "writeScript") return writeScript(params);
    if (!BRIDGE_ACTIONS.has(name)) throw new Error("That DBeaver action is not available.");
    if (!(await readState()).assistantEnabled)
      throw new Error("The DBeaver assistant is turned off.");
    const reply = await queryBridge("POST", "/action", { ...params, action: name }, 10_000);
    if (!reply) throw new Error("DBeaver is not connected. Launch DBeaver from Agent Native.");
    if (reply.ok === false) {
      throw new Error(typeof reply.error === "string" ? reply.error : "DBeaver action failed.");
    }
    return reply;
  }

  async function remove(): Promise<DBeaverStatus> {
    return serialize(async () => {
      // The workspace and data root hold the user's connections, scripts and saved passwords; only the app and its wiring go.
      await setBridgeEnabled(false);
      if (!(await readRunningLaunch())) {
        await writeState({ ...(await readState()), studioEnabled: false });
        await syncStudioPrefs().catch(() => {});
      }
      await NodeFSP.rm(runtimeDir, { recursive: true, force: true });
      await NodeFSP.rm(configDir, { recursive: true, force: true });
      await NodeFSP.rm(pluginDir, { recursive: true, force: true });
      await NodeFSP.rm(managedAppPath, { recursive: true, force: true });
      await NodeFSP.rm(statePath, { force: true });
      signatureCache.clear();
      return statusImpl();
    });
  }

  return {
    status: statusImpl,
    install,
    launch,
    setAssistant,
    setStudio,
    setMermaid,
    setCompare,
    action,
    remove,
    workspaceDir,
    runningPid: async () => (await readRunningLaunch())?.pid,
    /** Changes when a setting that DBeaver reads only at start changes. */
    reloadFingerprint: async () => {
      const state = await readState();
      return JSON.stringify([
        state.assistantEnabled,
        state.studioEnabled === true,
        state.mermaidEnabled === true,
        state.compareEnabled === true,
        Boolean(state.managedPrefs),
      ]);
    },
  };
}
