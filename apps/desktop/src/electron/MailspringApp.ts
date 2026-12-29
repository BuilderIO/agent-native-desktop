// oxlint-disable effecttsgo/node-builtin-import -- Local native app install, source build and launch run inside Electron main.
// oxlint-disable effecttsgo/global-date -- Imperative Electron process launch records timestamps.
// oxlint-disable effecttsgo/global-timers -- Imperative Electron process launch waits briefly for the child to settle.
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import {
  resolveMailspringAgentLink,
  type MailspringProbe,
} from "@t3tools/shared/mailspringLocalAgents";
import {
  readModPackage,
  type ModPackage,
} from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

// Electron's fs reads any *.asar as a directory, so a recursive rm cannot delete
// Electron.app/Contents/Resources/default_app.asar and fails with ENOTEMPTY. original-fs sees
// plain files. Only this module's owned deletes use it, so asar handling elsewhere is unchanged.
// Plain Node (tests) has no original-fs and its fs already behaves this way.
const treeFs =
  (process.getBuiltinModule("node:original-fs") as typeof NodeFS | undefined) ?? NodeFS;

/**
 * Mailspring is GPL-3.0 and so is its sync engine. This build clones the pinned upstream
 * tag, applies one reviewed patch that removes first-party services, and builds on device.
 * The engine binary is upstream's own prebuilt `mailsync` for that tag's Mailspring-Sync
 * commit. It refuses to run from a path that does not contain "mailspring".
 */
export const MAILSPRING_RELEASE: MailspringRelease = {
  version: "1.26.2",
  repo: "https://github.com/Foundry376/Mailspring.git",
  commit: "4de23b01338843c07615238d12de1931ff54680c",
  license: "GPL-3.0",
  electron: "44.9.1",
  syncRepo: "https://github.com/Foundry376/Mailspring-Sync",
  syncCommit: "5396658b17cf45ec5ab14a62c51527ea894f2c5e",
  syncBinarySha256: "670392314c26428412dd81132154c71ae60ff076604a1434e2ac386be06b3d9a",
  basePatchSha256: "6c3fb28f35ddf59a20e0388335553ed9f94ff1b501698d5a298d958d49cc89b6",
  supersededPatchSha256: [
    "7d378a5ec64ad3360d3259fcaf76842ccf8ddb034daa185b195cc720aa4661fc",
    "a776f35533742e7d536ad2ecc5f0b6b8236199bd6654b8c5c5cdf289064b2b00",
  ],
  modPackageDigest: "e2d7b502eb659978d0d739097ff0d277d95f5ce5c93e66629ef8b294df817a37",
  smartFollowupsPackageDigest: "44a0792f80972013b9d4b98919b379af2f95c5dbfb2ec32358fdfa4444784cce",
  splitInboxPackageDigest: "0aff895946e09687c9a6b8af0ba15320f35080f1f55cd19845b279ae92889342",
  checkRecipientsPackageDigest: "54f67a32f333d1a9b9e6ddde2cd3d726ae28f05746138af7645c47eb3cd988a3",
} as const;

type MailspringModId = keyof typeof modSettings;

export interface MailspringRelease {
  readonly version: string;
  readonly repo: string;
  readonly commit: string;
  readonly license: string;
  readonly electron: string;
  readonly syncRepo: string;
  readonly syncCommit: string;
  readonly syncBinarySha256: string;
  readonly basePatchSha256: string;
  /** Hashes of the trimmed source diff of earlier reviewed patches. A build that still matches one is moved to the current patch. */
  readonly supersededPatchSha256: readonly string[];
  /** Canonical digest of the reviewed keyboard-triage unified mod package (`agent-native/upstream/packages/mods/desktop/modPackage.ts`). */
  readonly modPackageDigest?: string | undefined;
  /** Canonical digest of the reviewed mailspring-smart-followups unified mod package. */
  readonly smartFollowupsPackageDigest?: string | undefined;
  readonly splitInboxPackageDigest?: string | undefined;
  readonly checkRecipientsPackageDigest?: string | undefined;
}

/** Mailspring runs on Node 22. Desktop downloads this exact build only when none is installed. */
const NODE_RELEASE = {
  version: "22.24.0",
  url: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-arm64.tar.gz",
  sha256: "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b",
  bytes: 50_034_294,
} as const;

const MOD_PACKAGE = "keyboard-triage";
const SMART_FOLLOWUPS_PACKAGE = "mailspring-smart-followups";
const SPLIT_INBOX_PACKAGE = "mailspring-split-inbox";
const CHECK_RECIPIENTS_PACKAGE = "mailspring-check-recipients";
const modSettings = {
  [MOD_PACKAGE]: "modEnabled",
  [SMART_FOLLOWUPS_PACKAGE]: "smartFollowupsEnabled",
  [SPLIT_INBOX_PACKAGE]: "splitInboxEnabled",
  [CHECK_RECIPIENTS_PACKAGE]: "checkRecipientsEnabled",
} as const;
const BASE_PATCH = "001-standalone.patch";

export function readMailspringModPackage(
  packageDir: string,
  modId: MailspringModId,
  release: Pick<
    MailspringRelease,
    | "commit"
    | "modPackageDigest"
    | "smartFollowupsPackageDigest"
    | "splitInboxPackageDigest"
    | "checkRecipientsPackageDigest"
  > = MAILSPRING_RELEASE,
): ModPackage {
  const pkg = readModPackage(packageDir);
  if (
    pkg.manifest.app !== "mailspring" ||
    pkg.manifest.id !== modId ||
    pkg.manifest.kind !== "extension" ||
    pkg.manifest.defaultOn
  ) {
    throw new Error(`The ${modId} mod package identity is invalid.`);
  }
  if (pkg.manifest.base !== release.commit) {
    throw new Error(`The ${modId} mod does not match the pinned Mailspring commit.`);
  }
  const expectedDigest = {
    [MOD_PACKAGE]: release.modPackageDigest,
    [SMART_FOLLOWUPS_PACKAGE]: release.smartFollowupsPackageDigest,
    [SPLIT_INBOX_PACKAGE]: release.splitInboxPackageDigest,
    [CHECK_RECIPIENTS_PACKAGE]: release.checkRecipientsPackageDigest,
  }[modId];
  if (expectedDigest !== undefined && pkg.digest !== expectedDigest) {
    throw new Error(`The ${modId} mod does not match its reviewed checksum.`);
  }
  return pkg;
}

export function readMailspringKeyboardModPackage(
  packageDir: string,
  release: Pick<MailspringRelease, "commit" | "modPackageDigest"> = MAILSPRING_RELEASE,
): ModPackage {
  return readMailspringModPackage(packageDir, MOD_PACKAGE, release);
}

export interface MailspringStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly version: string;
  readonly commit: string;
  readonly license: string;
  readonly sourcePath: string | null;
  readonly profilePath: string;
  readonly running: boolean;
  readonly engineVerified: boolean;
  readonly modEnabled: boolean;
  readonly smartFollowupsEnabled?: boolean;
  readonly splitInboxEnabled?: boolean;
  readonly checkRecipientsEnabled?: boolean;
  readonly modVersion: string;
  /** The user's choice. Mailspring's own config can disagree after its Preferences change it. */
  readonly agentsEnabled: boolean;
  readonly agentsPort: number | null;
  /** Agent Native's agents can reach the running Mailspring right now. */
  readonly agentsConnected: boolean;
  /** The profile changed in a way that only a restart picks up. */
  readonly restartNeeded: boolean;
  readonly sourceChanged: boolean;
}

interface StoredState {
  installedAt?: number | undefined;
  modEnabled: boolean;
  smartFollowupsEnabled?: boolean | undefined;
  splitInboxEnabled?: boolean | undefined;
  checkRecipientsEnabled?: boolean | undefined;
  /** Only Desktop writes this, so Mailspring rewriting its config can never switch agents back on. */
  agentsEnabled?: boolean | undefined;
  /** The mod or agent state the running process was started with. */
  launchedWith?:
    | {
        readonly mod: boolean;
        readonly smartFollowups?: boolean | undefined;
        readonly splitInbox?: boolean | undefined;
        readonly checkRecipients?: boolean | undefined;
        readonly agents: boolean;
      }
    | undefined;
  pid?: number | undefined;
}

export interface MailspringRunner {
  readonly execFile: (
    file: string,
    args: readonly string[],
    options?: {
      readonly cwd?: string;
      readonly env?: NodeJS.ProcessEnv;
      readonly timeoutMs?: number;
    },
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
  readonly spawn: (
    file: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  ) => { readonly pid?: number | undefined };
  readonly fetchImpl: typeof fetch;
  /** Node 22 directories (containing bin/node and bin/npm) found on this Mac, best first. */
  readonly nodeSearch: () => Promise<readonly string[]>;
  /** The bundled mod directory: 001-standalone.patch and extension packages. */
  readonly modsDir: () => string | undefined;
  readonly freePort: () => Promise<number>;
  readonly settleMs?: number | undefined;
}

const defaultRunner: Omit<MailspringRunner, "modsDir"> = {
  execFile: (file, args, options) =>
    execFileAsync(file, [...args], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: options?.timeoutMs ?? 120_000,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.env ? { env: options.env } : {}),
    }),
  spawn: (file, args, options) => {
    const child = NodeChildProcess.spawn(file, [...args], {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return child;
  },
  fetchImpl: fetchStoreDownload,
  nodeSearch: async () => {
    const home = NodeOS.homedir();
    const found: string[] = [];
    const nvm = NodePath.join(home, ".nvm", "versions", "node");
    for (const entry of (await NodeFSP.readdir(nvm).catch(() => [])).toSorted().toReversed()) {
      if (entry.startsWith("v22.")) found.push(NodePath.join(nvm, entry, "bin"));
    }
    found.push("/opt/homebrew/opt/node@22/bin", "/usr/local/opt/node@22/bin");
    return found;
  },
  freePort: () =>
    new Promise((resolve, reject) => {
      const server = NodeNet.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => {
          if (address && typeof address === "object") resolve(address.port);
          else reject(new Error("No free local port."));
        });
      });
    }),
};

export function defaultMailspringRunner(modsDir: MailspringRunner["modsDir"]): MailspringRunner {
  return { ...defaultRunner, modsDir };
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

async function exists(path: string) {
  return NodeFSP.stat(path).then(
    () => true,
    () => false,
  );
}

async function isNode22(dir: string, runner: MailspringRunner) {
  const node = NodePath.join(dir, "node");
  if (!(await exists(node)) || !(await exists(NodePath.join(dir, "npm")))) return false;
  try {
    const { stdout } = await runner.execFile(node, ["--version"], { timeoutMs: 20_000 });
    return /^v22\.(?:1[2-9]|[2-9]\d)\./.test(stdout.trim());
  } catch {
    return false;
  }
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

export function createMailspringApp(
  root: string,
  supported: boolean,
  runner: MailspringRunner,
  release: MailspringRelease = MAILSPRING_RELEASE,
) {
  // The sync engine only starts from a path that contains "mailspring", so the managed root keeps it.
  const base = NodePath.join(NodePath.resolve(root), "mailspring");
  const sourceDir = NodePath.join(base, "source");
  const stagingDir = NodePath.join(base, "source-staging");
  const profileDir = NodePath.join(base, "profile");
  const statePath = NodePath.join(base, "state.json");
  const configPath = NodePath.join(profileDir, "config.json");
  const targetForMod = (modId: MailspringModId) => NodePath.join(profileDir, "packages", modId);
  const nodeDir = NodePath.join(base, `tool-node-${NODE_RELEASE.version}`);
  let busy: Promise<unknown> | null = null;
  let cachedModVersion: { readonly dir: string; readonly version: string } | null = null;

  function readModVersion(): string {
    const dir = runner.modsDir();
    if (!dir) return "1";
    if (cachedModVersion?.dir === dir) return cachedModVersion.version;
    try {
      const pkg = readMailspringKeyboardModPackage(NodePath.join(dir, MOD_PACKAGE), release);
      const version =
        typeof pkg.manifest.metadata?.packageVersion === "string"
          ? pkg.manifest.metadata.packageVersion
          : String(pkg.manifest.version);
      cachedModVersion = { dir, version };
      return version;
    } catch {
      return "1";
    }
  }

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    busy = task;
    try {
      return await task;
    } finally {
      if (busy === task) busy = null;
    }
  }

  /**
   * Deletes one directory this module owns. The target must sit inside the managed folder, and a
   * symlink at the target or in its tree is unlinked, never followed.
   */
  async function removeTree(target: string) {
    const inside = NodePath.relative(base, target);
    if (!inside || inside.startsWith("..") || NodePath.isAbsolute(inside)) {
      throw new Error("Refusing to remove a folder outside the Mailspring folder.");
    }
    const realParent = await treeFs.promises.realpath(NodePath.dirname(target)).catch(() => null);
    if (realParent === null) return;
    const realBase = await treeFs.promises.realpath(base);
    const within = NodePath.relative(realBase, realParent);
    if (within.startsWith("..") || NodePath.isAbsolute(within)) {
      throw new Error("Refusing to remove a folder that resolves outside the Mailspring folder.");
    }
    await treeFs.promises.rm(target, { recursive: true, force: true });
  }

  async function readState(): Promise<StoredState> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<StoredState>;
      return {
        modEnabled: parsed.modEnabled === true,
        smartFollowupsEnabled: parsed.smartFollowupsEnabled === true,
        splitInboxEnabled: parsed.splitInboxEnabled === true,
        checkRecipientsEnabled: parsed.checkRecipientsEnabled === true,
        agentsEnabled: parsed.agentsEnabled === true,
        installedAt: parsed.installedAt,
        launchedWith: parsed.launchedWith,
        pid: parsed.pid,
      };
    } catch {
      return { modEnabled: false };
    }
  }

  async function writeState(next: StoredState) {
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(base, `.state-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, statePath);
  }

  // Upstream copies its default config only when the file is missing, so start from that template.
  async function readConfig(): Promise<JsonObject> {
    for (const path of [
      configPath,
      NodePath.join(sourceDir, "app", "dot-mailspring", "config.json"),
    ]) {
      try {
        return asObject(JSON.parse(await NodeFSP.readFile(path, "utf8")));
      } catch {
        continue;
      }
    }
    return {};
  }

  async function writeConfig(config: JsonObject) {
    await NodeFSP.mkdir(profileDir, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(profileDir, `.config-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, configPath);
  }

  async function updateCore(change: (core: JsonObject) => void) {
    const config = await readConfig();
    const global = asObject(config["*"]);
    const core = asObject(global.core);
    change(core);
    await writeConfig({ ...config, "*": { ...global, core } });
  }

  async function agentsPort() {
    const mcp = asObject(asObject(asObject((await readConfig())["*"]).core).mcp);
    return typeof mcp.port === "number" ? mcp.port : null;
  }

  /** Profile config follows the user's choice at every launch: fresh port, read-only, new token. */
  async function applyAgentConfig(enabled: boolean) {
    if (!enabled) {
      if (!(await exists(configPath))) return;
      await updateCore((core) => {
        core.mcp = { ...asObject(core.mcp), enabled: false, token: NodeCrypto.randomUUID() };
      });
      return;
    }
    const port = await runner.freePort();
    await updateCore((core) => {
      core.mcp = {
        ...asObject(core.mcp),
        enabled: true,
        accessLevel: "read-only",
        port,
        token: NodeCrypto.randomUUID(),
      };
    });
  }

  const probe: MailspringProbe = {
    join: (...parts) => NodePath.join(...parts),
    readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => undefined),
    exists,
    run: (file, args) =>
      runner.execFile(file, args, { timeoutMs: 10_000 }).then(
        (result) => result.stdout,
        () => undefined,
      ),
  };

  async function isRunning(state: StoredState) {
    return state.pid !== undefined && isProcessAlive(state.pid);
  }

  async function engineVerified() {
    const engine = NodePath.join(sourceDir, "app", "mailsync");
    try {
      if ((await sha256File(engine)) !== release.syncBinarySha256) return false;
      await runner.execFile("/usr/bin/codesign", ["--verify", engine]);
      return true;
    } catch {
      return false;
    }
  }

  async function installedSource() {
    return (
      (await exists(NodePath.join(sourceDir, "app", "mailsync"))) &&
      (await exists(
        NodePath.join(sourceDir, "node_modules", "electron", "dist", "Electron.app"),
      )) &&
      (await exists(NodePath.join(sourceDir, "app", "node_modules")))
    );
  }

  async function sourceDiff() {
    const tracked = await runner.execFile(
      "git",
      ["diff", "--", "app/src", "app/internal_packages"],
      {
        cwd: sourceDir,
      },
    );
    const untracked = await runner.execFile(
      "git",
      ["ls-files", "--others", "--exclude-standard", "--", "app/src", "app/internal_packages"],
      { cwd: sourceDir },
    );
    return { tracked: tracked.stdout.trim(), untracked: untracked.stdout.trim() };
  }

  async function sourceChanged() {
    try {
      const patch = (await readPatch()) ?? "";
      const { tracked, untracked } = await sourceDiff();
      return tracked !== patch.trim() || untracked !== "";
    } catch {
      return false;
    }
  }

  /** True only for an untouched build of an earlier reviewed patch, so a user's own edits are never discarded. */
  async function runsSupersededPatch() {
    try {
      const { tracked, untracked } = await sourceDiff();
      if (untracked !== "") return false;
      return release.supersededPatchSha256.includes(
        NodeCrypto.createHash("sha256").update(tracked).digest("hex"),
      );
    } catch {
      return false;
    }
  }

  async function readPatch() {
    const dir = runner.modsDir();
    if (!dir) return undefined;
    return NodeFSP.readFile(NodePath.join(dir, BASE_PATCH), "utf8").catch(() => undefined);
  }

  async function status(): Promise<MailspringStatus> {
    const state = await readState();
    const installed = supported && (await installedSource());
    const running = await isRunning(state);
    const agentsOn = state.agentsEnabled === true;
    const [modPresent, smartFollowupsPresent, splitInboxPresent, checkRecipientsPresent] =
      await Promise.all([
        exists(targetForMod(MOD_PACKAGE)),
        exists(targetForMod(SMART_FOLLOWUPS_PACKAGE)),
        exists(targetForMod(SPLIT_INBOX_PACKAGE)),
        exists(targetForMod(CHECK_RECIPIENTS_PACKAGE)),
      ]);
    const launched = state.launchedWith;
    return {
      supported,
      installed,
      version: release.version,
      commit: release.commit,
      license: release.license,
      sourcePath: installed ? sourceDir : null,
      profilePath: profileDir,
      running,
      engineVerified: installed ? await engineVerified() : false,
      modEnabled: modPresent,
      smartFollowupsEnabled: smartFollowupsPresent,
      splitInboxEnabled: splitInboxPresent,
      checkRecipientsEnabled: checkRecipientsPresent,
      modVersion: readModVersion(),
      agentsEnabled: agentsOn,
      agentsPort: agentsOn ? await agentsPort() : null,
      agentsConnected: installed && running && (await resolveMailspringAgentLink(base, probe)).ok,
      restartNeeded:
        running &&
        launched !== undefined &&
        (launched.mod !== modPresent ||
          (launched.smartFollowups ?? false) !== smartFollowupsPresent ||
          (launched.splitInbox ?? false) !== splitInboxPresent ||
          (launched.checkRecipients ?? false) !== checkRecipientsPresent ||
          launched.agents !== agentsOn),
      sourceChanged: installed ? await sourceChanged() : false,
    };
  }

  function requireSupported() {
    if (!supported) throw new Error("Mailspring is available on Apple silicon Macs.");
  }

  async function run(
    file: string,
    args: readonly string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
  ) {
    try {
      return await runner.execFile(file, args, options);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      throw new Error(`${NodePath.basename(file)} ${args[0] ?? ""} failed: ${text.slice(0, 500)}`, {
        cause: error,
      });
    }
  }

  async function ensureNode(): Promise<string> {
    for (const dir of [NodePath.join(nodeDir, "bin"), ...(await runner.nodeSearch())]) {
      if (await isNode22(dir, runner)) return dir;
    }
    const archive = NodePath.join(base, `.node-${NodeCrypto.randomUUID()}.tgz`);
    const stage = NodePath.join(base, `.node-stage-${NodeCrypto.randomUUID()}`);
    try {
      await NodeFSP.mkdir(stage, { recursive: true });
      const response = await runner.fetchImpl(NODE_RELEASE.url);
      if (!response.ok || !response.body)
        throw new Error(`Node.js download failed (${response.status}).`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length !== NODE_RELEASE.bytes)
        throw new Error("Node.js download was the wrong size.");
      if (NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== NODE_RELEASE.sha256) {
        throw new Error("Node.js download did not match its pinned checksum.");
      }
      await NodeFSP.writeFile(archive, bytes);
      await run("/usr/bin/tar", ["-xzf", archive, "-C", stage, "--strip-components=1"], {
        timeoutMs: 300_000,
      });
      await removeTree(nodeDir);
      await NodeFSP.rename(stage, nodeDir);
    } finally {
      await NodeFSP.rm(archive, { force: true });
      await removeTree(stage);
    }
    const bin = NodePath.join(nodeDir, "bin");
    if (!(await isNode22(bin, runner))) throw new Error("Node.js 22 setup did not finish.");
    return bin;
  }

  function buildEnv(nodeBin: string): NodeJS.ProcessEnv {
    return {
      ...process.env,
      PATH: [nodeBin, "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/opt/homebrew/bin"].join(
        NodePath.delimiter,
      ),
      // npm 11 refuses git dependencies unless allowed. Upstream lists a few as ssh URLs.
      npm_config_allow_git: "all",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "url.https://github.com/.insteadOf",
      GIT_CONFIG_VALUE_0: "ssh://git@github.com/",
      GIT_CONFIG_KEY_1: "url.https://github.com/.insteadOf",
      GIT_CONFIG_VALUE_1: "git@github.com:",
      GIT_TERMINAL_PROMPT: "0",
    };
  }

  function launchEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
  }

  async function buildSource() {
    const dir = runner.modsDir();
    const patchPath = dir ? NodePath.join(dir, BASE_PATCH) : undefined;
    if (!patchPath || !(await exists(patchPath)))
      throw new Error("The Mailspring patch is missing from this build.");
    if ((await sha256File(patchPath)) !== release.basePatchSha256) {
      throw new Error("The Mailspring patch does not match its reviewed checksum.");
    }
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    await removeTree(stagingDir);
    try {
      await run(
        "git",
        [
          "clone",
          "--depth",
          "1",
          "--branch",
          release.version,
          "--no-tags",
          release.repo,
          stagingDir,
        ],
        { env: buildEnv("/usr/bin"), timeoutMs: 600_000 },
      );
      const head = (await run("git", ["rev-parse", "HEAD"], { cwd: stagingDir })).stdout.trim();
      if (head !== release.commit) {
        throw new Error("Mailspring source did not match the pinned release commit.");
      }
      await run("git", ["apply", "--check", patchPath], { cwd: stagingDir });
      await run("git", ["apply", patchPath], { cwd: stagingDir });
      const nodeBin = await ensureNode();
      const env = buildEnv(nodeBin);
      // The upstream postinstall installs and rebuilds app dependencies for Electron and
      // downloads the prebuilt sync engine for the pinned Mailspring-Sync commit.
      await run(NodePath.join(nodeBin, "npm"), ["install", "--no-audit", "--no-fund"], {
        cwd: stagingDir,
        env,
        timeoutMs: 1_800_000,
      });
      await run(NodePath.join(nodeBin, "node"), ["node_modules/electron/install.js"], {
        cwd: stagingDir,
        env,
        timeoutMs: 900_000,
      });
      await run("git", ["checkout", "--", "package-lock.json", "app/package-lock.json"], {
        cwd: stagingDir,
      }).catch(() => {});
      const engine = NodePath.join(stagingDir, "app", "mailsync");
      if ((await sha256File(engine)) !== release.syncBinarySha256) {
        throw new Error("The Mailspring sync engine did not match its pinned checksum.");
      }
      await run("/usr/bin/codesign", ["--verify", engine]);
      await NodeFSP.rm(NodePath.join(stagingDir, "app", "mailsync.tar.gz"), { force: true });
      await removeTree(sourceDir);
      await NodeFSP.rename(stagingDir, sourceDir);
    } finally {
      // A leftover staging dir is retried when the next build starts. Never let this cleanup
      // replace the error that ended the build.
      await removeTree(stagingDir).catch(() => {});
    }
  }

  async function install(): Promise<MailspringStatus> {
    requireSupported();
    return serialize(async () => {
      if (!(await installedSource())) await buildSource();
      const state = await readState();
      await writeState({ ...state, installedAt: state.installedAt ?? Date.now() });
      return status();
    });
  }

  async function writeMod(enabled: boolean, modId: MailspringModId = MOD_PACKAGE) {
    const target = targetForMod(modId);
    if (!enabled) {
      await removeTree(target);
      return;
    }
    const dir = runner.modsDir();
    const from = dir ? NodePath.join(dir, modId) : undefined;
    if (!from || !(await exists(from)))
      throw new Error(`The ${modId} mod is missing from this build.`);
    const pkg = readMailspringModPackage(from, modId, release);
    const version =
      typeof pkg.manifest.metadata?.packageVersion === "string"
        ? pkg.manifest.metadata.packageVersion
        : String(pkg.manifest.version);
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    const stage = NodePath.join(base, `.mod-stage-${NodeCrypto.randomUUID()}`);
    await NodeFSP.mkdir(stage, { recursive: true, mode: 0o700 });
    try {
      const patchPath = NodePath.join(from, "changes.patch");
      const env = { ...buildEnv("/usr/bin"), GIT_CEILING_DIRECTORIES: base };
      await run("git", ["apply", "--check", patchPath], { cwd: stage, env });
      await run("git", ["apply", patchPath], { cwd: stage, env });
      if (!(await exists(NodePath.join(stage, "package.json")))) {
        throw new Error(`The ${modId} mod did not materialize a Mailspring package.`);
      }
      await removeTree(target);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
      await NodeFSP.rename(stage, target);
      if (modId === MOD_PACKAGE) cachedModVersion = { dir: dir!, version };
    } finally {
      await removeTree(stage).catch(() => {});
    }
  }

  async function setMod(
    enabled: boolean,
    modId: MailspringModId = MOD_PACKAGE,
  ): Promise<MailspringStatus> {
    requireSupported();
    return serialize(async () => {
      await writeMod(enabled, modId);
      const state = await readState();
      await writeState({ ...state, [modSettings[modId]]: enabled });
      return status();
    });
  }

  async function setAgents(enabled: boolean): Promise<MailspringStatus> {
    requireSupported();
    return serialize(async () => {
      const state = await readState();
      // Turning off applies at once. Turning on needs a launch to start the server read-only.
      if (enabled && (await isRunning(state))) {
        throw new Error(
          "Close Mailspring before turning on Read-only mail assistant, then open it again.",
        );
      }
      await writeState({ ...state, agentsEnabled: enabled });
      await applyAgentConfig(enabled);
      return status();
    });
  }

  async function launch(options: { modEnabled?: boolean } = {}): Promise<MailspringStatus> {
    requireSupported();
    return serialize(async () => {
      if (!(await installedSource())) throw new Error("Get Mailspring before opening it.");
      const state = await readState();
      if (await isRunning(state)) return status();
      if (await runsSupersededPatch()) await restoreReviewedSource();
      const mod = options.modEnabled ?? state.modEnabled;
      await writeMod(mod, MOD_PACKAGE);
      const smartFollowups = state.smartFollowupsEnabled === true;
      await writeMod(smartFollowups, SMART_FOLLOWUPS_PACKAGE);
      const splitInbox = state.splitInboxEnabled === true;
      const checkRecipients = state.checkRecipientsEnabled === true;
      await writeMod(splitInbox, SPLIT_INBOX_PACKAGE);
      await writeMod(checkRecipients, CHECK_RECIPIENTS_PACKAGE);
      const agentsOn = state.agentsEnabled === true;
      await applyAgentConfig(agentsOn);
      const electron = NodePath.join(
        sourceDir,
        "node_modules",
        "electron",
        "dist",
        "Electron.app",
        "Contents",
        "MacOS",
        "Electron",
      );
      const child = runner.spawn(
        electron,
        [NodePath.join(sourceDir, "app"), "--dev", "--config-dir-path", profileDir],
        { cwd: sourceDir, env: launchEnv() },
      );
      const pid = child.pid;
      if (!pid) throw new Error("Mailspring did not start.");
      await new Promise((resolve) => setTimeout(resolve, runner.settleMs ?? 1500));
      if (!isProcessAlive(pid)) throw new Error("Mailspring closed right after starting.");
      await writeState({
        ...state,
        modEnabled: mod,
        smartFollowupsEnabled: smartFollowups,
        splitInboxEnabled: splitInbox,
        checkRecipientsEnabled: checkRecipients,
        pid,
        launchedWith: { mod, smartFollowups, splitInbox, checkRecipients, agents: agentsOn },
      });
      return status();
    });
  }

  async function restoreReviewedSource() {
    const dir = runner.modsDir();
    const patch = dir ? NodePath.join(dir, BASE_PATCH) : undefined;
    if (!patch || !(await exists(patch)))
      throw new Error("The Mailspring patch is missing from this build.");
    if ((await sha256File(patch)) !== release.basePatchSha256)
      throw new Error("The Mailspring patch does not match its reviewed checksum.");
    await run("git", ["checkout", "--", "app/src", "app/internal_packages"], { cwd: sourceDir });
    await run("git", ["clean", "-fd", "--", "app/src", "app/internal_packages"], {
      cwd: sourceDir,
    });
    await run("git", ["apply", patch], { cwd: sourceDir });
  }

  /** Restores the pinned source and the reviewed patch, discarding other local edits. */
  async function revertSource(): Promise<MailspringStatus> {
    requireSupported();
    return serialize(async () => {
      const state = await readState();
      if (await isRunning(state)) throw new Error("Close Mailspring before reverting its source.");
      if (!(await installedSource())) throw new Error("Get Mailspring first.");
      await restoreReviewedSource();
      return status();
    });
  }

  /** Removes the source build. The mail profile stays unless `deleteData` is set. */
  async function remove(options: { deleteData?: boolean } = {}): Promise<MailspringStatus> {
    return serialize(async () => {
      const state = await readState();
      if (await isRunning(state)) throw new Error("Close Mailspring before removing it.");
      await removeTree(sourceDir);
      await removeTree(stagingDir);
      await writeState({ modEnabled: false, agentsEnabled: false });
      if (options.deleteData) await removeTree(profileDir);
      else await applyAgentConfig(false);
      return status();
    });
  }

  return {
    status,
    install,
    launch,
    setMod,
    setAgents,
    revertSource,
    remove,
    sourceDir,
    profileDir,
  };
}
