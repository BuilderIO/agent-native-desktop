// @effect-diagnostics nodeBuiltinImport:off -- Agent Native Git is built from pinned source inside the launcher profile and launched as its own process.
// @effect-diagnostics globalTimers:off -- Imperative process launch polls a local bridge.
import { githubDesktopSource } from "@agent-native/shell/githubDesktopSource";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ensureManagedNode22 } from "./EditorBuildTools.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

// Electron's fs reads any *.asar as a directory, so a recursive rm fails with ENOTEMPTY on the
// fork's Electron.app (default_app.asar). original-fs sees plain files; plain Node has no
// original-fs and already behaves that way.
const treeFs =
  (process.getBuiltinModule("node:original-fs") as typeof NodeFS | undefined) ?? NodeFS;
const removeTree = (target: string) => treeFs.promises.rm(target, { recursive: true, force: true });

export interface GitDesktopSelection {
  readonly kind: "hunk" | "line";
  readonly repoPath: string;
  readonly repoName: string;
  readonly revision: {
    readonly headSha: string;
    readonly branch: string | null;
    readonly commitSha: string | null;
    readonly blobSha: string | null;
  };
  readonly filePath: string;
  readonly hunkHeader: string;
  readonly side: "old" | "new";
  readonly startLine: number;
  readonly endLine: number;
  readonly hunkText: string;
  readonly truncated: boolean;
}

export interface GitDesktopReviewDelta {
  readonly mode: "since-last-pass" | "full";
  readonly note: string | null;
  readonly previous: {
    readonly headSha: string;
    readonly treeSha: string;
    readonly at: number;
  } | null;
  readonly files: readonly { readonly status: string; readonly path: string }[];
  readonly patch: string;
  readonly truncated: boolean;
}

export interface GitDesktopRequest {
  readonly id: string;
  readonly kind: "ask-hunk" | "ask-line" | "review-since-last-pass";
  readonly createdAt: number;
  readonly selection: GitDesktopSelection | null;
  readonly repoPath: string;
  readonly repoName: string;
  readonly review: GitDesktopReviewDelta | null;
  readonly question: string | null;
  readonly agent: GitDesktopAgent | null;
}

export interface GitDesktopAgent {
  readonly handle: string;
  readonly name: string;
}

export interface GitDesktopContext {
  readonly app: { readonly name: string; readonly version: string };
  readonly repository: { readonly path: string; readonly name: string } | null;
  readonly selection: GitDesktopSelection | null;
  readonly pendingRequests: number;
  readonly agents: readonly GitDesktopAgent[];
  readonly cancelled: readonly string[];
  readonly findingCount: number;
  readonly lastPass: {
    readonly headSha: string;
    readonly treeSha: string;
    readonly at: number;
  } | null;
}

export interface GitDesktopStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly version: string | null;
  readonly revision: string | null;
  readonly appPath: string | null;
  /** Launch opens the edition you kept, built from your own edits, instead of the Store build. */
  readonly edition: boolean;
  readonly running: boolean;
  readonly bridge: GitDesktopContext | null;
  /** Why install or launch is unavailable, in words for the person. */
  readonly unavailable: string | null;
  /** Built from older reviewed patches than this launcher ships; rebuild before use. */
  readonly outdated: boolean;
}

export interface GitDesktopRunner {
  readonly run: (
    file: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly env: NodeJS.ProcessEnv;
      readonly timeoutMs: number;
      readonly signal?: AbortSignal | undefined;
    },
  ) => Promise<{ readonly stdout: string }>;
  readonly spawn: (
    file: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ) => { readonly pid?: number | undefined };
  readonly fetchImpl: typeof fetch;
  readonly patchesDir: () => string | undefined;
  /** A pinned Node.js with npm, downloaded into `root`, for Macs with no suitable Node. */
  readonly managedNode: (root: string) => Promise<string>;
  /** The edition built from the editable source and kept, which Launch prefers over the Store build. */
  readonly edition?: () => Promise<{ readonly appPath: string } | null>;
  /** The built-but-unkept edition, for a trial launch. */
  readonly previewEdition?: () => Promise<{ readonly appPath: string } | null>;
}

const bridgeTimeoutMs = 2_000;
const buildTimeoutMs = 25 * 60_000;
// Nothing from the launcher's own environment reaches the fork except what a Git client needs.
const inheritedEnv = [
  "HOME",
  "USER",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "SHELL",
  "SSH_AUTH_SOCK",
  "__CF_USER_TEXT_ENCODING",
] as const;

export function cleanEnv(extra: Record<string, string>, base: NodeJS.ProcessEnv = process.env) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of inheritedEnv) if (base[key] !== undefined) env[key] = base[key];
  env.PATH = base.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
  return { ...env, ...extra };
}

export const defaultGitDesktopRunner: GitDesktopRunner = {
  run: (file, args, options) =>
    execFileAsync(file, [...args], {
      cwd: options.cwd,
      env: options.env,
      timeout: options.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
  spawn: (file, args, env) => {
    const child = NodeChildProcess.spawn(file, [...args], { detached: true, stdio: "ignore", env });
    child.unref();
    return child;
  },
  fetchImpl: fetch,
  patchesDir: () => undefined,
  managedNode: ensureManagedNode22,
};

interface BridgeDescriptor {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
}

interface StoredState {
  readonly revision: string;
  readonly patchDigest: string;
  readonly version: string;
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

const sha256 = (data: Buffer | string) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

/** The patches shipped in the launcher must be exactly the ones the pin names. */
export async function readVerifiedPatches(
  dir: string,
  specs: readonly {
    readonly name: string;
    readonly sha256: string;
  }[] = githubDesktopSource.patches,
) {
  const patches: { name: string; text: string }[] = [];
  for (const spec of specs) {
    const file = NodePath.join(dir, spec.name);
    const bytes = await NodeFSP.readFile(file);
    if (sha256(bytes) !== spec.sha256) {
      throw new Error(`The ${spec.name} patch does not match the reviewed version.`);
    }
    patches.push({ name: spec.name, text: bytes.toString("utf8") });
  }
  return patches;
}

export function patchDigest(patches: readonly { readonly text: string }[]) {
  return sha256(patches.map((patch) => sha256(patch.text)).join("\n")).slice(0, 16);
}

const actionNames = [
  "get_context",
  "claim_requests",
  "mark_reviewed",
  "request_review",
  "add_findings",
  "list_findings",
  "dismiss_finding",
] as const;
export type GitDesktopActionName = (typeof actionNames)[number];

/** What the connector may offer outside clients. */
export function isGitDesktopAction(name: string): name is GitDesktopActionName {
  return (actionNames as readonly string[]).includes(name);
}

/** The launcher's own read of the open repository's revision; never offered to outside clients. */
const HEAD_ACTION = "get_head";
// Only the launcher itself speaks for the roster and request outcomes. Agents reaching
// the app over MCP can read, claim and add findings but never report that a question
// was delivered or who is connected.
const launcherActionNames = [HEAD_ACTION, "set_agents", "report_request"] as const;
type GitDesktopLauncherActionName = (typeof launcherActionNames)[number];

function isLauncherAction(name: string): name is GitDesktopLauncherActionName {
  return (launcherActionNames as readonly string[]).includes(name);
}

function text(value: unknown, max: number) {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

/** Installation and source editing share the same platform requirement. */
export function gitDesktopUnavailable(platformSupported: boolean) {
  return platformSupported ? null : "Agent Native Git is available on Apple silicon Macs for now.";
}

/** Supported on Apple silicon only; the launcher passes its own answer, other callers get this one. */
export function createGitDesktopApp(
  root: string,
  runner: GitDesktopRunner = defaultGitDesktopRunner,
  platformSupported = HostProcess.Platform.defaultValue() === "darwin" &&
    HostProcess.Architecture.defaultValue() === "arm64",
) {
  const base = NodePath.resolve(root);
  const appDir = NodePath.join(base, "app");
  const bridgeDir = NodePath.join(base, "bridge");
  const profileDir = NodePath.join(base, "profile");
  // A trial of an unkept edition never shares settings, repositories or the running window.
  const previewProfileDir = NodePath.join(base, "preview-profile");
  const previewBridgeDir = NodePath.join(base, "preview-bridge");
  const statePath = NodePath.join(base, "state.json");
  const descriptorPath = NodePath.join(bridgeDir, "bridge.json");
  const executable = NodePath.join(
    appDir,
    `${githubDesktopSource.productName}.app`,
    "Contents",
    "MacOS",
    githubDesktopSource.productName,
  );
  const unsupported = gitDesktopUnavailable(platformSupported);
  let busy: Promise<unknown> | null = null;
  let progress: string | null = null;

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new Error("Agent Native Git is already being set up.");
    const task = work();
    busy = task;
    try {
      return await task;
    } finally {
      busy = null;
      progress = null;
    }
  }

  async function readState(): Promise<StoredState | null> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<StoredState>;
      if (
        parsed.revision === githubDesktopSource.revision &&
        typeof parsed.patchDigest === "string" &&
        typeof parsed.version === "string"
      ) {
        return parsed as StoredState;
      }
    } catch {
      // Not installed yet.
    }
    return null;
  }

  async function readDescriptor(file = descriptorPath): Promise<BridgeDescriptor | null> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(file, "utf8")) as Partial<BridgeDescriptor>;
      if (
        typeof parsed.pid === "number" &&
        typeof parsed.port === "number" &&
        Number.isInteger(parsed.port) &&
        parsed.port > 0 &&
        parsed.port < 65536 &&
        typeof parsed.token === "string" &&
        /^[a-f0-9]{64}$/.test(parsed.token) &&
        isProcessAlive(parsed.pid)
      ) {
        return parsed as BridgeDescriptor;
      }
      // The process that wrote it is gone; never keep a token for a dead bridge.
      await NodeFSP.rm(file, { force: true });
    } catch {
      // No bridge running.
    }
    return null;
  }

  async function bridge<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const descriptor = await readDescriptor();
    if (!descriptor) throw new Error("Open Agent Native Git first.");
    const response = await runner.fetchImpl(`http://127.0.0.1:${descriptor.port}${path}`, {
      method,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(bridgeTimeoutMs),
      headers: {
        authorization: `Bearer ${descriptor.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(`Agent Native Git declined the request (${response.status}).`);
    return (await response.json()) as T;
  }

  async function context(): Promise<GitDesktopContext | null> {
    try {
      return await bridge<GitDesktopContext>("GET", "/v1/context");
    } catch {
      return null;
    }
  }

  // The shipped patches never change while the launcher runs, so read them once.
  let shippedDigest: Promise<string | null> | undefined;
  function currentDigest() {
    shippedDigest ??= (async () => {
      const dir = runner.patchesDir();
      if (!dir) return null;
      try {
        return patchDigest(await readVerifiedPatches(dir));
      } catch {
        return null;
      }
    })();
    return shippedDigest;
  }

  // An unmodified UI has no review bridge. Remember its main process across
  // launcher restarts, checking the executable as well as the PID before use.
  const launchRecord = NodePath.join(base, "launch.json");
  async function runningBuild() {
    try {
      const { pid, target } = JSON.parse(await NodeFSP.readFile(launchRecord, "utf8"));
      if (
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        typeof target !== "string" ||
        !target.startsWith(base + NodePath.sep) ||
        !isProcessAlive(pid)
      )
        return null;
      const result = await runner.run("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], {
        cwd: base,
        env: cleanEnv({}),
        timeoutMs: 5000,
      });
      return result.stdout.trim() === target ? target : null;
    } catch {
      return null;
    }
  }

  async function status(): Promise<GitDesktopStatus> {
    const state = await readState();
    // Launch prefers the saved edition. A mod can build it before the base app exists.
    const edition = await runner.edition?.();
    const base = state !== null && NodeFS.existsSync(executable);
    const installed = !!edition || base;
    const shipped = !edition && base ? await currentDigest() : null;
    const outdated = base && shipped !== null && state.patchDigest !== shipped;
    const bridgeContext = installed ? await context() : null;
    return {
      outdated,
      supported: unsupported === null,
      installed,
      version: edition
        ? githubDesktopSource.version
        : base
          ? `${state.version}+${state.patchDigest.slice(0, 8)}`
          : null,
      revision: edition ? githubDesktopSource.revision : base ? state.revision : null,
      appPath:
        edition?.appPath ??
        (base ? NodePath.dirname(NodePath.dirname(NodePath.dirname(executable))) : null),
      edition: !!edition,
      running: bridgeContext !== null || (installed && (await runningBuild()) !== null),
      bridge: bridgeContext,
      unavailable: unsupported,
    };
  }

  async function findNode(step?: (phase: string) => void): Promise<string> {
    // A Dock-launched app has a short PATH, so also look where Node managers install it.
    const home = process.env.HOME ?? "";
    const versioned = async (dir: string, suffix: string) =>
      home
        ? (await NodeFSP.readdir(NodePath.join(home, dir)).catch(() => [] as string[])).map((v) =>
            NodePath.join(home, dir, v, suffix),
          )
        : [];
    const candidates = [
      ...(process.env.PATH ?? "").split(NodePath.delimiter),
      "/opt/homebrew/opt/node@24/bin",
      "/opt/homebrew/opt/node@22/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      ...(home ? [NodePath.join(home, ".volta", "bin")] : []),
      ...(await versioned(".nvm/versions/node", "bin")),
      ...(await versioned("Library/Application Support/fnm/node-versions", "installation/bin")),
      ...(await versioned(".local/share/fnm/node-versions", "installation/bin")),
      ...(await versioned(".asdf/installs/nodejs", "bin")),
      ...(await versioned(".local/share/mise/installs/node", "bin")),
    ];
    let best: { readonly dir: string; readonly major: number } | undefined;
    for (const dir of new Set(candidates)) {
      if (!NodePath.isAbsolute(dir)) continue;
      try {
        const { stdout } = await runner.run(NodePath.join(dir, "node"), ["--version"], {
          cwd: base,
          env: cleanEnv({}),
          timeoutMs: 10_000,
        });
        const major = Number(/^v(\d+)\./.exec(stdout.trim())?.[1]);
        if (
          githubDesktopSource.nodeMajors.includes(major) &&
          (best === undefined || major > best.major)
        ) {
          best = { dir, major };
        }
      } catch {
        // Not a Node, or not runnable; try the next one.
      }
    }
    if (best) return best.dir;
    step?.("Downloading Node.js");
    return runner.managedNode(base);
  }

  async function install(onProgress?: (phase: string) => void) {
    if (unsupported) throw new Error(unsupported);
    return serialize(async () => {
      const step = (phase: string) => {
        progress = phase;
        onProgress?.(phase);
      };
      if ((await readDescriptor()) || (await runningBuild()))
        throw new Error("Quit Agent Native Git before updating it.");
      step("Checking reviewed patches");
      const dir = runner.patchesDir();
      if (!dir) throw new Error("The Agent Native Git patches are missing from this install.");
      const patches = await readVerifiedPatches(dir);
      const digest = patchDigest(patches);
      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      const nodeDir = await findNode(step);
      const stage = await NodeFSP.mkdtemp(NodePath.join(base, "build-"));
      const env = cleanEnv({
        PATH: `${nodeDir}${NodePath.delimiter}/usr/bin:/bin:/usr/sbin:/sbin`,
        // Production webpack needs more than Node's default heap.
        NODE_OPTIONS: "--max_old_space_size=8192",
        npm_config_update_notifier: "false",
      });
      const run = (file: string, args: string[], timeoutMs = 10 * 60_000) =>
        runner.run(file, args, { cwd: stage, env, timeoutMs });
      try {
        step("Fetching the pinned source");
        await run("/usr/bin/git", ["init", "--quiet"]);
        await run("/usr/bin/git", ["remote", "add", "origin", githubDesktopSource.upstream]);
        await run("/usr/bin/git", [
          "fetch",
          "--quiet",
          "--depth",
          "1",
          "origin",
          githubDesktopSource.revision,
        ]);
        await run("/usr/bin/git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
        const head = (await run("/usr/bin/git", ["rev-parse", "HEAD"])).stdout.trim();
        if (head !== githubDesktopSource.revision) {
          throw new Error("The downloaded source is not the pinned revision.");
        }
        // The build bundles emoji, gitignore and license data from the pinned submodules.
        await run(
          "/usr/bin/git",
          ["submodule", "update", "--init", "--quiet", "--depth", "1"],
          10 * 60_000,
        );
        step("Applying the reviewed patches");
        for (const patch of patches) {
          const file = NodePath.join(stage, `.${patch.name}`);
          await NodeFSP.writeFile(file, patch.text, { flag: "wx", mode: 0o600 });
          await run("/usr/bin/git", ["apply", "--check", file]);
          await run("/usr/bin/git", ["apply", file]);
          await NodeFSP.rm(file);
        }
        step("Installing dependencies");
        await run(NodePath.join(nodeDir, "npm"), ["ci", "--no-audit", "--no-fund"], buildTimeoutMs);
        step("Building");
        await run(NodePath.join(nodeDir, "npm"), ["run", "build:prod"], buildTimeoutMs);
        const built = NodePath.join(
          stage,
          "dist",
          `${githubDesktopSource.productName}-darwin-arm64`,
          `${githubDesktopSource.productName}.app`,
        );
        if (
          !NodeFS.existsSync(
            NodePath.join(built, "Contents", "MacOS", githubDesktopSource.productName),
          )
        ) {
          throw new Error("The build did not produce the app.");
        }
        step("Installing the app");
        await removeTree(appDir);
        await NodeFSP.mkdir(appDir, { recursive: true, mode: 0o700 });
        await NodeFSP.rename(
          built,
          NodePath.join(appDir, `${githubDesktopSource.productName}.app`),
        );
        const next: StoredState = {
          revision: githubDesktopSource.revision,
          patchDigest: digest,
          version: githubDesktopSource.version,
        };
        await NodeFSP.writeFile(statePath, JSON.stringify(next), { mode: 0o600 });
      } finally {
        await removeTree(stage);
      }
      return status();
    });
  }

  async function launch(
    options: { readonly repo?: string | undefined; readonly preview?: boolean } = {},
  ) {
    if (unsupported) throw new Error(unsupported);
    const trial = options.preview === true;
    const edition = trial ? await runner.previewEdition?.() : await runner.edition?.();
    if (trial && !edition) throw new Error("Build a preview first.");
    const current = await status();
    if (!trial && !edition && !current.installed) throw new Error("Set up Agent Native Git first.");
    if (!edition && current.outdated) {
      throw new Error("Agent Native Git was built before this update. Set it up again to use it.");
    }
    const target = edition
      ? NodePath.join(edition.appPath, "Contents", "MacOS", githubDesktopSource.productName)
      : executable;
    const repo = options.repo;
    if (
      repo !== undefined &&
      (!NodePath.isAbsolute(repo) || !(await NodeFSP.stat(repo).catch(() => null))?.isDirectory())
    ) {
      throw new Error("Choose a folder that exists.");
    }
    const bridgePath = trial ? previewBridgeDir : bridgeDir;
    const profilePath = trial ? previewProfileDir : profileDir;
    // A second launch of the same profile hands off to the running window, so a different build would
    // silently open the old one. Say so instead.
    const activeBuild = trial ? null : await runningBuild();
    if (activeBuild && activeBuild !== target)
      throw new Error("Quit Agent Native Git first so it opens this edition.");
    const running = await readDescriptor(NodePath.join(bridgePath, "bridge.json"));
    if (running) {
      const command = await runner
        .run("/bin/ps", ["-p", String(running.pid), "-o", "comm="], {
          cwd: base,
          env: cleanEnv({}),
          timeoutMs: 5_000,
        })
        .then(
          (out) => out.stdout.trim(),
          () => "",
        );
      // The bridge belongs to a helper process inside the app bundle, not the main executable.
      const bundle = NodePath.dirname(NodePath.dirname(NodePath.dirname(target)));
      if (!command.startsWith(`${bundle}${NodePath.sep}`)) {
        throw new Error("Quit Agent Native Git first so it opens this edition.");
      }
    }
    await NodeFSP.mkdir(bridgePath, { recursive: true, mode: 0o700 });
    await NodeFSP.mkdir(profilePath, { recursive: true, mode: 0o700 });
    const child = runner.spawn(
      target,
      [`--user-data-dir=${profilePath}`, ...(repo === undefined ? [] : ["--cli-open", repo])],
      cleanEnv(edition ? { [githubDesktopSource.bridgeEnv]: bridgePath } : {}),
    );
    if (trial) return status();
    if (child.pid && !activeBuild && !running) {
      await NodeFSP.writeFile(launchRecord, JSON.stringify({ pid: child.pid, target }), {
        mode: 0o600,
      });
    }
    // The window-wide host discovers an optional agent bridge on its next tick.
    return status();
  }

  async function remove() {
    return serialize(async () => {
      if ((await readDescriptor()) || (await runningBuild()))
        throw new Error("Quit Agent Native Git before removing it.");
      await NodeFSP.rm(launchRecord, { force: true });
      await removeTree(appDir);
      await NodeFSP.rm(statePath, { force: true });
      return status();
    });
  }

  async function action(name: string, params: Record<string, unknown> = {}) {
    if (!isGitDesktopAction(name) && !isLauncherAction(name)) {
      throw new Error("Unknown Agent Native Git action.");
    }
    switch (name) {
      case "set_agents": {
        const agents = Array.isArray(params.agents) ? params.agents.slice(0, 16) : [];
        return bridge("POST", "/v1/agents", { agents });
      }
      case "report_request": {
        const id = text(params.id, 80);
        const next = params.status;
        if (!id || (next !== "delivered" && next !== "answered" && next !== "failed")) {
          throw new Error("Choose a request and its outcome.");
        }
        const reason = text(params.reason, 240);
        return bridge("POST", "/v1/requests/status", {
          id,
          status: next,
          ...(reason ? { reason } : {}),
        });
      }
      case "get_context":
        return bridge("GET", "/v1/context");
      case HEAD_ACTION: {
        // Fixed reads in the repository the app has open: the revision a shared diff belongs to and,
        // on request, the working tree as the review snapshot sees it.
        const repoPath = (await context())?.repository?.path;
        if (!repoPath) return { repoPath: null, headSha: null, treeSha: null };
        const git = (args: string[], env: Record<string, string>, timeoutMs = 5_000) =>
          runner.run("git", args, { cwd: repoPath, env: cleanEnv(env), timeoutMs });
        const { stdout } = await git(["rev-parse", "--verify", "HEAD"], {
          GIT_OPTIONAL_LOCKS: "0",
        }).catch(() => ({ stdout: "" }));
        const headSha = /^[0-9a-f]{40,64}$/.test(stdout.trim()) ? stdout.trim() : null;
        if (params.tree !== true || headSha === null) return { repoPath, headSha, treeSha: null };
        // The review snapshot's own recipe: a private index, so the staging area is untouched.
        const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "agent-native-index-"));
        try {
          const env = { GIT_INDEX_FILE: NodePath.join(dir, "index") };
          await git(["read-tree", "HEAD"], env, 30_000);
          await git(["add", "-A", "--", "."], env, 30_000);
          const tree = await git(["write-tree"], env, 30_000);
          const treeSha = tree.stdout.trim();
          return { repoPath, headSha, treeSha: /^[0-9a-f]{40,64}$/.test(treeSha) ? treeSha : null };
        } catch {
          return { repoPath, headSha, treeSha: null };
        } finally {
          await NodeFSP.rm(dir, { recursive: true, force: true });
        }
      }
      case "claim_requests":
        return bridge("POST", "/v1/outbox/claim", {});
      case "mark_reviewed": {
        const requestId = text(params.requestId, 80);
        if (!requestId) throw new Error("Choose a review request.");
        return bridge("POST", "/v1/review/mark", { requestId });
      }
      case "request_review": {
        const repoPath = params.repoPath === undefined ? undefined : text(params.repoPath, 4096);
        return bridge("POST", "/v1/review/request", repoPath ? { repoPath } : {});
      }
      case "add_findings": {
        if (!Array.isArray(params.findings) || params.findings.length === 0) {
          throw new Error("Provide at least one finding.");
        }
        return bridge("POST", "/v1/findings", {
          findings: params.findings.slice(0, 100),
          ...(text(params.repoPath, 4096) ? { repoPath: params.repoPath } : {}),
          ...(text(params.revisionKey, 128) ? { revisionKey: params.revisionKey } : {}),
          ...(text(params.requestId, 80) ? { requestId: params.requestId } : {}),
        });
      }
      case "list_findings": {
        const query = new URLSearchParams();
        const repoPath = text(params.repoPath, 4096);
        const filePath = text(params.filePath, 1024);
        if (repoPath) query.set("repoPath", repoPath);
        if (filePath) query.set("filePath", filePath);
        return bridge("GET", `/v1/findings${query.size ? `?${query}` : ""}`);
      }
      case "dismiss_finding": {
        const id = text(params.id, 80);
        if (!id) throw new Error("Choose a finding.");
        return bridge("POST", "/v1/findings/dismiss", { id });
      }
    }
  }

  return {
    status,
    findNode,
    install,
    launch,
    remove,
    action,
    /** Words for the person while setup runs. */
    progress: () => progress,
  };
}

export type GitDesktopApp = ReturnType<typeof createGitDesktopApp>;
