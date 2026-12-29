// oxlint-disable effecttsgo/node-builtin-import -- AppFlowy source editing runs pinned Git and private Flutter and Rust toolchains inside the isolated launcher profile.
import { signMacBundle } from "./MacLocalSigning.ts";
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { GetStage } from "./BackgroundGet.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import * as Yauzl from "yauzl";
import { APPFLOWY_EDITION_BUNDLE_ID, type AppFlowyEdition } from "./AppFlowyApp.ts";
import { buildSlots } from "./buildSlots.ts";
import { sourcePathAllowed } from "./SourcePathPolicy.ts";
import { createNativeEditions, type EditionState } from "./NativeRollback.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

/**
 * The upstream source at the commit that built the pinned release (AGPL-3.0). A built edition is a modified
 * work, so its corresponding source is this commit plus the reviewed patches in agent-native/upstream/mods/appflowy.
 */
export const APPFLOWY_SOURCE = {
  kind: "dart",
  version: "0.15.3",
  license: "AGPL-3.0",
  url: "https://github.com/AppFlowy-IO/AppFlowy.git",
  commit: "8fcee27d9bd93aad4ee0191d5d8d915d6a9a4e93",
  /** sha256 of the reviewed patch files, in name order, each followed by a newline. */
  reviewedPatchesSha256: "5b205bde684ebc316d05496a12284b8b113b1b82b08f0f8b568ebe4ecf78c59b",
  frontendDir: "frontend",
  productApp: "frontend/appflowy_flutter/build/macos/Build/Products/Release/AppFlowy.app",
  buildArgs: ["make", "--profile", "production-mac-arm64", "appflowy"],
  checkoutBytes: 90_000_000,
  flutterVersion: "3.27.4",
  /** The Dart plugin upstream's Rust build scripts run to generate protobuf code. */
  protocPluginVersion: "21.1.2",
  editableRoots: ["frontend/appflowy_flutter/lib/"],
} as const;

/**
 * A Developer ID signed, notarized build of the bridged edition, published by release CI with
 * the edition bundle id. Get installs it with no Xcode, tools or checkout. Unset until that
 * build is published; until then Get builds the edition on this Mac.
 */
export interface AppFlowyRelease {
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  readonly teamId: string;
  readonly arch: "arm64" | "x86_64";
}
const APPFLOWY_RELEASE: AppFlowyRelease | undefined = undefined;

const digestOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const XCODE_APP_DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const BUILD_TIMEOUT_MS = 120 * 60_000;
const BASE_TAG = "agent-native-base";
const MENTIONS_ACTION = "frontend/appflowy_flutter/lib/agent_native/agent_mentions.dart";
const MENTIONS_TAG = "agent-native-agent-mentions";
const BOTH_TAG = "agent-native-markdown-and-mentions";
const MARKDOWN_TAG = "agent-native-export-markdown";
const MARKDOWN_ACTION = "frontend/appflowy_flutter/lib/agent_native/markdown_action.dart";
const UPSTREAM_TAG = "agent-native-upstream";

/** A build tool this Mac needs. Only Xcode must be provided by the Mac. */
export type AppFlowyTool = "xcode" | "flutter" | "rust" | "cargo-make" | "duckscript" | "cocoapods";

const TOOL_NAMES: Record<AppFlowyTool, string> = {
  xcode: "Xcode",
  flutter: `Flutter ${APPFLOWY_SOURCE.flutterVersion}`,
  rust: "Rust",
  "cargo-make": "cargo-make",
  duckscript: "duckscript",
  cocoapods: "CocoaPods",
};

export interface AppFlowySetupPlan {
  readonly appId: "appflowy";
  readonly appName: "AppFlowy";
  readonly tools: string[];
  readonly downloadBytes: number;
  readonly checkout: boolean;
}

export interface AppFlowySourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
  /** Missing build tools before acquisition or rebuild. */
  readonly missingTools: readonly AppFlowyTool[];
}

export interface AppFlowySourceExec {
  readonly run: (
    file: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly env: NodeJS.ProcessEnv;
      readonly timeout: number;
      readonly signal?: AbortSignal | undefined;
    },
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
}

const defaultExec: AppFlowySourceExec = {
  run: (file, args, options) =>
    execFileAsync(file, [...args], { ...options, maxBuffer: 64 * 1024 * 1024 }),
};

export interface AppFlowyGit {
  readonly program: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface AppFlowySourceOptions {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly findGit: () => Promise<AppFlowyGit | undefined>;
  readonly installGit: () => Promise<void>;
  readonly gitDownload: { readonly title: string; readonly bytes: number };
  /** The bundled folder holding the reviewed patches (agent-native/upstream/mods/appflowy). */
  readonly patchesDir: () => string | undefined;
  readonly exec?: AppFlowySourceExec;
  readonly prepareTools?: (
    exec: AppFlowySourceExec,
    signal: AbortSignal,
    developerDir?: string,
    report?: (stage: GetStage) => void,
  ) => Promise<void>;
  /** Folders searched for build tools after PATH. Defaults to the usual install folders. */
  readonly toolDirs?: readonly string[];
  /** Where Xcode is looked for when the selected developer directory cannot build. */
  readonly xcodeDeveloperDirs?: readonly string[];
  /** Replaces the pinned upstream, for tests that use a local repository. */
  readonly upstream?: { readonly url: string; readonly commit: string };
  readonly reviewedPatchesSha256?: string;
  readonly release?: AppFlowyRelease | undefined;
  readonly fetchRelease?: (url: string, init: RequestInit) => Promise<Response>;
}

/** Source paths an edit may touch: Dart files under the app's lib folder, never generated or build files. */
export function isEditableAppFlowyPath(path: string) {
  return sourcePathAllowed(APPFLOWY_SOURCE, path);
}

/** The reviewed patch files in name order, or an error when the bundled set is not the reviewed one. */
export async function readReviewedPatches(
  dir: string | undefined,
  expected: string = APPFLOWY_SOURCE.reviewedPatchesSha256,
) {
  if (!dir) throw new Error("The AppFlowy mod is missing from this build.");
  const names = (await NodeFSP.readdir(dir)).filter((name) => name.endsWith(".patch")).sort();
  const patches = await Promise.all(
    names.map(async (name) => ({ name, text: await NodeFSP.readFile(NodePath.join(dir, name)) })),
  );
  const hash = NodeCrypto.createHash("sha256");
  for (const patch of patches) hash.update(patch.text).update("\n");
  if (!names.length || hash.digest("hex") !== expected) {
    throw new Error("The bundled AppFlowy mod did not match its reviewed version.");
  }
  return patches;
}

const hostArch = () => (HostProcess.Architecture.defaultValue() === "arm64" ? "arm64" : "x86_64");

/** Every archive entry must sit inside AppFlowy.app with a plain relative name. */
async function checkReleaseEntries(archive: string) {
  const zip = await Yauzl.openPromise(archive, { strictFileNames: true, autoClose: false });
  try {
    for await (const entry of zip.eachEntry()) {
      const parts = entry.fileName.replace(/\/$/, "").split("/");
      if (
        entry.isEncrypted() ||
        parts[0] !== "AppFlowy.app" ||
        parts.some((part) => !part || part === "." || part === "..")
      )
        throw new Error("The AppFlowy download has an unexpected file.");
    }
  } finally {
    zip.close();
  }
}

export function createAppFlowySource(options: AppFlowySourceOptions) {
  const exec = options.exec ?? defaultExec;
  const base = NodePath.resolve(options.root);
  const repoDir = NodePath.join(base, "src");
  const frontendDir = NodePath.join(repoDir, APPFLOWY_SOURCE.frontendDir);
  const pubCache = NodePath.join(base, "pub-cache");
  const editionsDir = NodePath.join(base, "editions");
  const statePath = NodePath.join(base, "editions.json");
  let busy: Promise<unknown> | null = null;
  let queued = new AbortController();

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    const task = (busy ?? Promise.resolve()).catch(() => {}).then(work);
    busy = task;
    try {
      return await task;
    } finally {
      if (busy === task) busy = null;
    }
  }

  async function isFile(path: string) {
    return NodeFSP.stat(path).then(
      (stat) => stat.isFile(),
      () => false,
    );
  }

  async function git(cwd: string, args: readonly string[], signal?: AbortSignal) {
    const found = await options.findGit();
    if (!found) throw new Error("Set up AppFlowy source editing to install Git.");
    const identity = [
      "-c",
      "user.name=Agent Native Desktop",
      "-c",
      "user.email=desktop@localhost",
      "-c",
      "commit.gpgsign=false",
    ];
    const { stdout } = await exec.run(found.program, [...identity, ...args], {
      cwd,
      env: found.env,
      signal,
      timeout: 600_000,
    });
    return stdout;
  }

  async function checkoutReady() {
    return isFile(NodePath.join(repoDir, ".git", "HEAD"));
  }

  /** Looks for each build tool on PATH and the usual install folders, without running a shell. */
  function toolEnvironment() {
    const home = options.env.HOME ?? "";
    const dirs = [
      ...(options.env.PATH ?? "").split(NodePath.delimiter),
      ...(options.toolDirs ?? [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        NodePath.join(home, ".cargo", "bin"),
        NodePath.join(home, "flutter", "bin"),
        NodePath.join(home, "development", "flutter", "bin"),
        "/usr/bin",
        "/bin",
      ]),
    ].filter(Boolean);
    const locate = async (name: string) => {
      for (const dir of dirs) {
        const candidate = NodePath.join(dir, name);
        if (
          await NodeFSP.access(candidate, NodeFS.constants.X_OK).then(
            () => true,
            () => false,
          )
        ) {
          return candidate;
        }
      }
      return undefined;
    };
    const env: NodeJS.ProcessEnv = {
      ...options.env,
      // Upstream's build scripts look for protoc-gen-dart on PATH; it is installed into this cache.
      PATH: [...new Set([...dirs, NodePath.join(pubCache, "bin")])].join(NodePath.delimiter),
      PUB_CACHE: pubCache,
      FLUTTER_SUPPRESS_ANALYTICS: "true",
      CI: "true",
    };
    return { env, locate };
  }

  async function probeXcode(
    { env, locate }: ReturnType<typeof toolEnvironment>,
    signal?: AbortSignal,
  ) {
    const xcodebuild = await locate("xcodebuild");
    if (!xcodebuild) return false;
    // The shim can exist without a selected Xcode. Fall back for this build only.
    const works = async (candidate: NodeJS.ProcessEnv) => {
      const ok = await exec
        .run(xcodebuild, ["-version"], { cwd: "/", env: candidate, timeout: 60_000, signal })
        .then(
          () => true,
          () => false,
        );
      signal?.throwIfAborted();
      return ok;
    };
    if (await works(env)) return true;
    for (const dir of options.xcodeDeveloperDirs ?? [XCODE_APP_DEVELOPER_DIR]) {
      if (await works({ ...env, DEVELOPER_DIR: dir })) {
        env.DEVELOPER_DIR = dir;
        return true;
      }
    }
    return false;
  }

  async function probeTools(signal?: AbortSignal) {
    const tools = toolEnvironment();
    const { env, locate } = tools;
    const [flutter, cargo, cargoMake, duck, pod] = await Promise.all(
      ["flutter", "cargo", "cargo-make", "duck", "pod"].map(locate),
    );
    const missing: AppFlowyTool[] = [];
    if (!flutter) missing.push("flutter");
    else {
      // "/" exists before setup creates the data folder, so a Flutter that is there is never reported missing.
      const version = await exec
        .run(flutter, ["--version"], { cwd: "/", env, timeout: 120_000, signal })
        .then(
          (out) => /Flutter (\d+\.\d+\.\d+)/.exec(out.stdout)?.[1],
          () => undefined,
        );
      signal?.throwIfAborted();
      if (version !== APPFLOWY_SOURCE.flutterVersion) missing.push("flutter");
    }
    if (!cargo) missing.push("rust");
    if (!cargoMake) missing.push("cargo-make");
    if (!duck) missing.push("duckscript");
    if (!pod) missing.push("cocoapods");
    if (!(await probeXcode(tools, signal))) missing.push("xcode");
    return {
      missing,
      env,
      cargo,
      dart: flutter ? NodePath.join(NodePath.dirname(flutter), "dart") : undefined,
    };
  }

  async function plan(): Promise<AppFlowySetupPlan> {
    const [checkout, hasGit] = await Promise.all([checkoutReady(), options.findGit()]);
    return {
      appId: "appflowy",
      appName: "AppFlowy",
      tools: hasGit ? [] : [options.gitDownload.title],
      downloadBytes:
        (hasGit ? 0 : options.gitDownload.bytes) + (checkout ? 0 : APPFLOWY_SOURCE.checkoutBytes),
      checkout: !checkout,
    };
  }

  async function checkOut(signal?: AbortSignal) {
    if (await checkoutReady()) return;
    const upstream = options.upstream ?? APPFLOWY_SOURCE;
    const patches = await readReviewedPatches(options.patchesDir(), options.reviewedPatchesSha256);
    // A failed fetch must never leave a .git/HEAD that looks like a prepared checkout.
    const stage = await NodeFSP.mkdtemp(NodePath.join(base, ".checkout-"));
    const dir = NodePath.join(stage, "src");
    const run = (...args: string[]) => git(dir, args, signal);
    try {
      await NodeFSP.mkdir(dir, { mode: 0o700 });
      await run("init", "-q");
      await run("remote", "add", "origin", upstream.url);
      await run("fetch", "-q", "--depth", "1", "origin", upstream.commit);
      await run("checkout", "-q", "--detach", "FETCH_HEAD");
      const head = (await run("rev-parse", "HEAD")).trim();
      if (head !== upstream.commit) throw new Error("AppFlowy did not match its pinned source.");
      await run("tag", UPSTREAM_TAG, head);
      for (const patch of patches) {
        const file = NodePath.join(stage, patch.name);
        await NodeFSP.writeFile(file, patch.text, { mode: 0o600 });
        await run("apply", "--index", file);
      }
      await run("commit", "-q", "-m", "Reviewed Agent Native mod");
      await run("tag", BASE_TAG, "HEAD");
      signal?.throwIfAborted();
      await NodeFSP.rename(dir, repoDir);
    } finally {
      await NodeFSP.rm(stage, { recursive: true, force: true });
    }
  }

  /** Fetches the pinned source and applies the reviewed mod after the user agrees to the plan. */
  async function prepare(
    confirm: (plan: AppFlowySetupPlan) => Promise<boolean>,
  ): Promise<{ readonly setupIssue?: string }> {
    return serialize(async () => {
      const needed = await plan();
      if (!needed.tools.length && !needed.checkout) return {};
      if (!(await confirm(needed))) return { setupIssue: "AppFlowy source setup was cancelled." };
      if (!(await options.findGit())) await options.installGit();
      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      await checkOut();
      return {};
    });
  }

  async function changedFiles() {
    if (!(await checkoutReady())) return [];
    // Intent-to-add makes new files part of the diff without staging their content.
    await git(repoDir, ["add", "-A", "-N", "."]);
    return (await git(repoDir, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean);
  }

  const nativeEditions = createNativeEditions({
    base,
    editionsDir,
    statePath,
    product: "AppFlowy",
    commitMessage: "Saved AppFlowy edition",
    checkoutReady,
    diff,
    git: (args) => git(repoDir, args),
  });
  const { readEditions, writeEditions } = nativeEditions;

  async function status(): Promise<AppFlowySourceStatus> {
    const prepared = await checkoutReady();
    const editions = await readEditions();
    const changed = prepared ? (await changedFiles()).length > 0 : false;
    const head = prepared ? (await git(repoDir, ["rev-parse", "HEAD"])).trim() : "";
    return {
      prepared,
      workspace: repoDir,
      version: APPFLOWY_SOURCE.version,
      commit: head || APPFLOWY_SOURCE.commit,
      changed,
      hasSaved: editions.active !== null,
      previewReady: editions.preview !== null,
      canRollback:
        !changed && editions.preview === null && (await nativeEditions.targetReady(editions)),
      editableRoots: APPFLOWY_SOURCE.editableRoots,
      missingTools: (await probeTools()).missing,
    };
  }

  /** The reviewed diff of your edits on top of the mod. Anything outside the editable roots is refused. */
  async function diff(): Promise<string> {
    const files = await changedFiles();
    const blocked = files.filter((file) => !isEditableAppFlowyPath(file));
    if (blocked.length)
      throw new Error(
        `These changes are outside AppFlowy's editable source: ${blocked.slice(0, 5).join(", ")}`,
      );
    const patch = await git(repoDir, ["diff", "--no-color", "--binary", "HEAD"]);
    if (Buffer.byteLength(patch) > MAX_DIFF_BYTES)
      throw new Error("The changes are too large to review.");
    return patch;
  }

  /** The build rewrites tracked lock files; the review diff only covers editable source, so put them back. */
  async function restoreBuildChurn() {
    const touched = (await git(repoDir, ["diff", "--name-only", "HEAD"]))
      .split("\n")
      .filter((file) => file && !isEditableAppFlowyPath(file));
    if (touched.length) await git(repoDir, ["checkout", "HEAD", "--", ...touched]);
  }

  async function build(
    signal?: AbortSignal,
    report: (stage: GetStage) => void = () => {},
    waiting = signal ?? new AbortController().signal,
  ): Promise<string> {
    let tools = await probeTools(signal);
    if (
      !signal &&
      options.prepareTools &&
      !tools.missing.includes("xcode") &&
      tools.missing.length
    ) {
      await options.prepareTools(exec, waiting, tools.env.DEVELOPER_DIR, report);
      tools = await probeTools();
    }
    if (tools.missing.length) {
      throw new Error(
        `Install ${tools.missing.map((tool) => TOOL_NAMES[tool]).join(", ")} to build AppFlowy.`,
      );
    }
    await NodeFSP.mkdir(pubCache, { recursive: true, mode: 0o700 });
    if (!(await isFile(NodePath.join(pubCache, "bin", "protoc-gen-dart")))) {
      await exec.run(
        tools.dart!,
        ["pub", "global", "activate", "protoc_plugin", APPFLOWY_SOURCE.protocPluginVersion],
        { cwd: base, env: tools.env, signal, timeout: 600_000 },
      );
    }
    signal?.throwIfAborted();
    try {
      await buildSlots.run(
        () => {
          report("building");
          return exec.run(tools.cargo!, [...APPFLOWY_SOURCE.buildArgs], {
            cwd: frontendDir,
            env: tools.env,
            timeout: BUILD_TIMEOUT_MS,
            signal,
          });
        },
        waiting,
        () => report("waiting"),
      );
    } finally {
      await restoreBuildChurn();
    }
    signal?.throwIfAborted();
    const built = NodePath.join(repoDir, APPFLOWY_SOURCE.productApp);
    if (!(await isFile(NodePath.join(built, "Contents", "MacOS", "AppFlowy")))) {
      throw new Error("The AppFlowy build finished without an app.");
    }
    return built;
  }

  /**
   * Copies the build, gives it its own bundle id and a visible "modified" name so it never mixes with
   * the official app's settings or passes for it, and re-signs it locally.
   */
  async function finalizeEdition(built: string, target: string, signal?: AbortSignal) {
    const quiet = { cwd: base, signal, env: { PATH: "/usr/bin:/bin" }, timeout: 300_000 };
    await exec.run("/usr/bin/ditto", [built, target], quiet);
    const plist = NodePath.join(target, "Contents", "Info.plist");
    const set = (key: string, value: string) =>
      exec.run("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plist], quiet);
    await set("CFBundleIdentifier", APPFLOWY_EDITION_BUNDLE_ID);
    await set("CFBundleName", "AppFlowy (modified)");
    // The upstream pubspec lags its release tag; show the version this source really is.
    await set("CFBundleShortVersionString", APPFLOWY_SOURCE.version);
    await set("CFBundleVersion", APPFLOWY_SOURCE.version);
    if (await isFile(NodePath.join(repoDir, MENTIONS_ACTION))) {
      await NodeFSP.writeFile(NodePath.join(NodePath.dirname(target), "agent-mentions"), "");
    }
    if (await isFile(NodePath.join(repoDir, MARKDOWN_ACTION))) {
      await NodeFSP.writeFile(NodePath.join(NodePath.dirname(target), "export-markdown"), "");
    }
    await signMacBundle(
      (file, args, options) => exec.run(file, args, { ...quiet, ...options }),
      target,
      { bundleId: APPFLOWY_EDITION_BUNDLE_ID, deep: true },
    );
  }

  /**
   * Downloads the published edition, checks its pinned size and digest before unpacking, then
   * its bundle id, version, architecture, signature, team and notarization before it becomes
   * the active edition. A failure leaves the editions as they were.
   */
  async function installRelease(
    release: AppFlowyRelease,
    state: EditionState,
    signal: AbortSignal,
    beforePublish: () => void,
    report: (stage: GetStage) => void,
  ) {
    report("downloading");
    await NodeFSP.mkdir(editionsDir, { recursive: true, mode: 0o700 });
    const work = await NodeFSP.mkdtemp(NodePath.join(editionsDir, ".get-"));
    const quiet = { cwd: base, signal, env: { PATH: "/usr/bin:/bin" }, timeout: 300_000 };
    let published: string | undefined;
    try {
      const archive = NodePath.join(work, "AppFlowy.zip");
      const fetchRelease = options.fetchRelease ?? fetchStoreDownload;
      const response = await fetchRelease(release.url, {
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]),
      });
      if (!response.ok || !response.body)
        throw new Error(`AppFlowy download failed (${response.status}).`);
      if (Number(response.headers.get("content-length") ?? release.size) !== release.size)
        throw new Error("The AppFlowy download has the wrong size.");
      const hash = NodeCrypto.createHash("sha256");
      let bytes = 0;
      await NodeStreamPromises.pipeline(
        response.body,
        async function* (stream) {
          for await (const chunk of stream as AsyncIterable<Uint8Array>) {
            bytes += chunk.byteLength;
            if (bytes > release.size) throw new Error("The AppFlowy download has the wrong size.");
            hash.update(chunk);
            yield chunk;
          }
        },
        NodeFS.createWriteStream(archive, { flags: "wx", mode: 0o600 }),
      );
      if (bytes !== release.size) throw new Error("The AppFlowy download has the wrong size.");
      if (hash.digest("hex") !== release.sha256)
        throw new Error("The AppFlowy download did not match its pinned digest.");
      await checkReleaseEntries(archive);
      report("installing");
      const unpacked = NodePath.join(work, "out");
      await exec.run("/usr/bin/ditto", ["-x", "-k", archive, unpacked], quiet);
      const app = NodePath.join(unpacked, "AppFlowy.app");
      const plist = NodePath.join(app, "Contents", "Info.plist");
      const read = async (key: string) =>
        (
          await exec.run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], quiet)
        ).stdout.trim();
      if ((await read("CFBundleIdentifier")) !== APPFLOWY_EDITION_BUNDLE_ID)
        throw new Error("The AppFlowy download is not the Agent Native edition.");
      if ((await read("CFBundleShortVersionString")) !== APPFLOWY_SOURCE.version)
        throw new Error("The AppFlowy download is not the pinned version.");
      const binary = NodePath.join(app, "Contents", "MacOS", "AppFlowy");
      const archs = (await exec.run("/usr/bin/lipo", ["-archs", binary], quiet)).stdout.split(
        /\s+/,
      );
      if (!archs.includes(release.arch))
        throw new Error("The AppFlowy download does not run on this Mac.");
      await exec.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], quiet);
      const signature = await exec.run("/usr/bin/codesign", ["-dv", "--verbose=2", app], quiet);
      const team = /^TeamIdentifier=(\S+)$/m.exec(`${signature.stdout}\n${signature.stderr}`)?.[1];
      if (team !== release.teamId)
        throw new Error("The AppFlowy download is not signed by its publisher.");
      await exec.run("/usr/sbin/spctl", ["--assess", "--type", "execute", app], quiet);
      signal.throwIfAborted();
      const id = NodeCrypto.randomUUID();
      published = NodePath.join(editionsDir, id);
      await NodeFSP.mkdir(published, { mode: 0o700 });
      await NodeFSP.rename(app, NodePath.join(published, "AppFlowy.app"));
      beforePublish();
      // Later edits check out this same commit, so the edition and its source match.
      await writeEditions({
        ...state,
        active: id,
        commits: { ...state.commits, [id]: APPFLOWY_SOURCE.commit },
      });
      published = undefined;
    } finally {
      if (published) await NodeFSP.rm(published, { recursive: true, force: true });
      await NodeFSP.rm(work, { recursive: true, force: true });
    }
  }

  /** Store Get publishes only an unchanged reviewed build. No preview or draft is consumed. */
  async function install(
    signal: AbortSignal,
    beforePublish: () => void,
    report: (stage: GetStage) => void = () => {},
    markdownSha256?: string,
    mentionsSha256?: string,
  ) {
    return serialize(async () => {
      signal.throwIfAborted();
      const state = await readEditions();
      const active = await editionAt(state.active);
      const verify = (target: string) =>
        exec.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", target], {
          cwd: base,
          env: { PATH: "/usr/bin:/bin" },
          timeout: 300_000,
          signal,
        });
      if (active && (!markdownSha256 || active.markdown) && (!mentionsSha256 || active.mentions)) {
        await verify(active.appPath);
        return APPFLOWY_SOURCE.version;
      }
      const release = "release" in options ? options.release : APPFLOWY_RELEASE;
      if (!markdownSha256 && !mentionsSha256 && release && release.arch === hostArch()) {
        await installRelease(release, state, signal, beforePublish, report);
        return APPFLOWY_SOURCE.version;
      }
      // Only Xcode is required before setup. A partial Flutter must be repaired before it runs.
      const tools = toolEnvironment();
      if (!(await probeXcode(tools, signal)))
        throw new Error(
          "AppFlowy needs full Xcode with the macOS SDK. Open Xcode and finish its setup, then retry.",
        );
      if (options.prepareTools) {
        await exec
          .run("/usr/bin/xcodebuild", ["-checkFirstLaunchStatus"], {
            cwd: "/",
            env: tools.env,
            timeout: 60_000,
            signal,
          })
          .catch(() => {
            signal.throwIfAborted();
            throw new Error("Open Xcode and finish its setup before getting AppFlowy.");
          });
      }
      if (!(await options.findGit())) await options.installGit();
      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      await checkOut(signal);
      const head = async () => (await git(repoDir, ["rev-parse", "HEAD"], signal)).trim();
      let commit = await head();
      const markdown = await isFile(NodePath.join(repoDir, MARKDOWN_ACTION));
      const mentions = await isFile(NodePath.join(repoDir, MENTIONS_ACTION));
      const tag =
        markdown && mentions
          ? BOTH_TAG
          : markdown
            ? MARKDOWN_TAG
            : mentions
              ? MENTIONS_TAG
              : BASE_TAG;
      if (
        state.preview ||
        (await diff()) ||
        commit !== (await git(repoDir, ["rev-parse", tag], signal)).trim()
      ) {
        throw new Error("Review your AppFlowy changes before building a new edition.");
      }
      report("installing");
      await options.prepareTools?.(exec, signal, tools.env.DEVELOPER_DIR, report);
      signal.throwIfAborted();
      if ((await head()) !== commit || (await diff()))
        throw new Error("AppFlowy changes moved during setup.");
      const mod =
        mentionsSha256 && !mentions
          ? {
              id: "agent-mentions",
              title: "Agent mentions",
              pin: mentionsSha256,
              tag: markdown ? BOTH_TAG : MENTIONS_TAG,
            }
          : markdownSha256 && !markdown
            ? {
                id: "export-markdown",
                title: "Export Markdown",
                pin: markdownSha256,
                tag: mentions ? BOTH_TAG : MARKDOWN_TAG,
              }
            : null;
      if (mod) {
        const dir = options.patchesDir();
        if (!dir) throw new Error(`${mod.title} is missing from this build.`);
        const patch = await NodeFSP.readFile(
          NodePath.join(dir, `appflowy-${mod.id}`, "changes.patch"),
        );
        if (NodeCrypto.hash("sha256", patch) !== mod.pin)
          throw new Error(`${mod.title} did not match its reviewed version.`);
        const file = NodePath.join(base, ".mod-" + NodeCrypto.randomUUID());
        try {
          await NodeFSP.writeFile(file, patch, { flag: "wx", mode: 0o600 });
          signal.throwIfAborted();
          // Finish recording this clean source revision even if the build is cancelled.
          await git(repoDir, ["apply", "--index", file]);
          await git(repoDir, ["commit", "-q", "-m", mod.title]);
          await git(repoDir, ["tag", "-f", mod.tag, "HEAD"]);
          commit = await head();
        } finally {
          await NodeFSP.rm(file, { force: true });
        }
      }
      report("building");
      const built = await build(signal, report);
      const id = NodeCrypto.randomUUID();
      const dir = NodePath.join(editionsDir, id);
      const target = NodePath.join(dir, "AppFlowy.app");
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await finalizeEdition(built, target, signal);
        await verify(target);
        if ((await head()) !== commit || (await diff()))
          throw new Error("AppFlowy changes moved during the build.");
        signal.throwIfAborted();
        beforePublish();
        await writeEditions({
          ...state,
          previous: state.active ?? state.previous,
          active: id,
          commits: { ...state.commits, [id]: commit },
        });
      } catch (error) {
        await NodeFSP.rm(dir, { recursive: true, force: true });
        throw error;
      }
      return APPFLOWY_SOURCE.version;
    });
  }

  /** Builds the reviewed mod plus your edits as a separate edition; the installed app is not touched. */
  async function preview(reviewedPatch: string): Promise<{ readonly editionId: string }> {
    const { signal } = queued;
    return serialize(async () => {
      if (!(await checkoutReady())) throw new Error("Set up AppFlowy source editing first.");
      const current = await diff();
      if (current !== reviewedPatch)
        throw new Error("The changes moved after review. Review them again.");
      const built = await build(undefined, undefined, signal);
      const editionId = NodeCrypto.randomUUID();
      const editions = await readEditions();
      const target = NodePath.join(editionsDir, editionId, "AppFlowy.app");
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
      await finalizeEdition(built, target);
      if (editions.preview)
        await NodeFSP.rm(NodePath.join(editionsDir, editions.preview), {
          recursive: true,
          force: true,
        });
      await writeEditions({ ...editions, preview: editionId, previewDigest: digestOf(current) });
      return { editionId };
    });
  }

  /** Keeps the previewed build as the edition Launch uses and records its source as a local commit. */
  async function save(): Promise<void> {
    return serialize(() => nativeEditions.save());
  }

  /** Drops unsaved edits and any preview, back to the last saved edition (or the reviewed mod). */
  async function discard(reviewedPatch?: string): Promise<void> {
    return serialize(() => nativeEditions.discard(reviewedPatch));
  }

  /**
   * Returns to the edition before the active one. With none left, the source goes back to the reviewed
   * starting point and there is no edition to open until you build again. Pages are not rolled back.
   */
  async function rollback(): Promise<void> {
    return serialize(() => nativeEditions.rollback());
  }

  async function editionAt(id: string | null): Promise<AppFlowyEdition | null> {
    if (!id) return null;
    const appPath = NodePath.join(editionsDir, id, "AppFlowy.app");
    return (await isFile(NodePath.join(appPath, "Contents", "MacOS", "AppFlowy")))
      ? {
          appPath,
          mentions: await isFile(NodePath.join(editionsDir, id, "agent-mentions")),
          markdown: await isFile(NodePath.join(editionsDir, id, "export-markdown")),
        }
      : null;
  }

  /** The kept edition, for AppFlowyApp to launch. */
  async function edition() {
    return editionAt((await readEditions()).active);
  }

  /** The built-but-unsaved edition, for a trial launch before Keep. */
  async function previewEdition() {
    return editionAt((await readEditions()).preview);
  }

  /** Drops builds that have not started. A running build finishes. */
  function stopQueuedBuilds() {
    queued.abort();
    queued = new AbortController();
  }

  return {
    stopQueuedBuilds,
    remove() {
      stopQueuedBuilds();
      return serialize(() => NodeFSP.rm(base, { recursive: true, force: true }));
    },
    install,
    plan,
    prepare,
    status,
    diff,
    preview,
    save,
    discard,
    rollback,
    edition,
    previewEdition,
  };
}
