// oxlint-disable effecttsgo/node-builtin-import -- Git index transactions, Node child processes and atomic edition publication in Electron.
import * as Schema from "effect/Schema";
import { buildSlots } from "./buildSlots.ts";
import { withLocalModWork } from "./LocalModActivity.ts";
import {
  adaptedChange,
  adaptationFor,
  carryAdapted,
  readAdapted,
  writeAdapted,
  type AdaptedMod,
} from "./AdaptedMods.ts";
import { rebuildSaved } from "./ProductionBuild.ts";
import { adaptSource, type AdaptationRequest } from "./ModAdaptation.ts";
import { reviewedBlock } from "./ReviewedFailure.ts";
import {
  commitReviewed,
  ReviewedConflict,
  patchMismatch,
  type ReviewedChange,
  type ReviewedState,
} from "./ReviewedTransaction.ts";
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import { fingerprint, savedAssets } from "./EditionAssets.ts";
import { prepareT3BuildEnv, serverDir, serverEntry } from "./T3Server.ts";
import {
  ModCheckUnavailable,
  type CommunityModOrigin,
  type CommunityVersions,
} from "./CommunitySafety.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createT3BuildTools, type T3SetupPlan } from "./T3BuildTools.ts";
import { sourceModKey } from "./SourceModPackage.ts";
import { createTeamRevisions, type TeamUpdate } from "./TeamRevisions.ts";
import { validPatch } from "./SourceModStore.ts";
import { savedAppsChanged } from "./savedAppsChange.ts";
import {
  checkpointTitleForPatch,
  createCheckpoints,
  recoverUninstall,
  removedDigest,
  restoreSource,
  validatePersonalPatch,
  type PersonalEdition,
  type RestoreTarget,
  reviewedTitle,
  type CheckpointEntry,
} from "./Checkpoints.ts";
import {
  createModHistory,
  modGuideFile,
  modProposalFolder,
  modEditingGuide,
  modProposalGuide,
  registerModProposalHost,
  syncModAgentFiles,
  type ModProposalHost,
} from "./ModProposals.ts";

export type { T3SetupPlan } from "./T3BuildTools.ts";

// Existing workspaces predate the persisted checkout pointer and used this exact pin.
const legacyRevision = "38bf07b48706076ac2138b0cb508312acc2feb15";
const commit = /^[a-f0-9]{40}$/;
// The folders a mod may change, as Git pathspecs. SourcePathPolicy checks each file.
const sources = ["apps/web/src", "apps/server/src", ":(glob)packages/*/src/**"];
const outsideSources = [
  "--",
  ".",
  ":(exclude)apps/web/src/**",
  ":(exclude)apps/server/src/**",
  ":(exclude,glob)packages/*/src/**",
];
const folders = "apps/web/src, apps/server/src or packages/*/src";

/** Anything outside apps/web needs the edition's own server beside its client. */
const changesServer = (patch: string) =>
  patch
    .split("\n")
    .some((line) => line.startsWith("diff --git ") && !line.startsWith("diff --git a/apps/web/"));
const maxPatch = 2 * 1024 * 1024;

interface Edition {
  origins?: PersonalEdition["origins"];
  personal?: boolean;
  id: string;
  digest: string;
  sourceDigest?: string;
  /** The IDs of its reviewed mods, in the order they were installed. */
  order?: string[];
}
interface Checkout {
  id: string;
  revision: string;
}

const modId = (revision: string, patch: string) =>
  "t3:" + NodeCrypto.hash("sha256", revision + patch);

/** The lines a patch adds and removes, each with its file. */
function editedLines(patch: string) {
  let file = "";
  const lines = new Set<string>();
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) file = line;
    else if (/^[+-](?!\+\+ |-- )/.test(line)) lines.add(file + "\n" + line);
  }
  return lines;
}

interface State extends ReviewedState {
  active: Checkout;
  skipAutomatic?: string | undefined;
  prior?: Checkout | undefined;
  saved?: Edition | undefined;
  previous?: Edition | undefined;
  preview?: Edition | undefined;
}

class MissingVitePlusRuntime extends Schema.TaggedError<MissingVitePlusRuntime>()(
  "MissingVitePlusRuntime",
  { message: Schema.String },
) {}
const isModCheckUnavailable = Schema.is(ModCheckUnavailable);
const isMissingVitePlusRuntime = Schema.is(MissingVitePlusRuntime);

function missingVitePlusRuntime(output: string) {
  // Match the missing module itself. A source error can also have vp in its stack.
  const missing = /Cannot find (?:module|package) ['"]([^'"]+)['"]/.exec(output)?.[1];
  return (
    (missing !== undefined &&
      (/\/node_modules\/vite-plus\/(?:dist|binding)\//.test(missing) ||
        /(?:^|\/node_modules\/)@voidzero-dev\/vite-plus-(?:darwin|linux)-(?:arm64|x64)(?:-gnu|-musl)?(?:\/|$)/.test(
          missing,
        ))) ||
    (output.includes("Cannot find native binding") &&
      output.includes("/node_modules/vite-plus/binding/"))
  );
}

async function exists(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

async function checkDirectory(path: string) {
  if (!(await exists(path))?.isDirectory())
    throw new Error(`Expected a managed directory at ${path}.`);
}

export function createSourceEditions(
  root: string,
  pin: string = t3Guest.revision,
  onWaiting: (waiting: boolean) => void = () => {},
  community?: CommunityVersions,
) {
  const queued = new AbortController();
  if (!commit.test(pin)) throw new Error("Expected a pinned T3 commit.");
  const home = NodePath.join(root, "home");
  const temp = NodePath.join(root, "tmp");
  const stateFile = NodePath.join(root, "editions.json");
  const dir = (edition: Edition) => NodePath.join(root, edition.id);
  const dist = (edition: Edition) => NodePath.join(dir(edition), "dist");
  const changes = (edition: Edition) => NodePath.join(dir(edition), "changes.patch");
  const delta = (edition: Edition) => NodePath.join(dir(edition), "latest.patch");

  const env = {
    PATH: [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      NodePath.join(NodeOS.homedir(), ".local/share/vite-plus/bin"),
      process.env.PATH,
    ]
      .filter(Boolean)
      .join(NodePath.delimiter),
    HOME: home,
    TMPDIR: temp,
    XDG_CACHE_HOME: NodePath.join(root, "cache"),
    XDG_DATA_HOME: NodePath.join(home, ".local/share"),
    XDG_RUNTIME_DIR: temp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    CI: "1",
    DO_NOT_TRACK: "1",
    T3CODE_BUILT_DEV: "0",
    T3CODE_WEB_SOURCEMAP: "0",
    // A shallow checkout has no release tag, so name the version the server reports.
    APP_VERSION: t3Guest.version,
  };

  const tools = createT3BuildTools(root, env);
  let setupAllowed = false;
  const history = createModHistory(NodePath.join(root, "history"), {
    app: "t3",
    version: t3Guest.version,
  });
  const guide = [
    "# T3 source mod workspace",
    "",
    `Pinned upstream: ${t3Guest.source} (${t3Guest.version} @ ${pin.slice(0, 12)})`,
    "",
    "You are editing the real upstream T3 web client and server.",
    "- Allowed paths: `apps/web/src/**`, `apps/server/src/**` and `packages/*/src/**`.",
    "- Do NOT edit anything outside those folders, including package files, lockfiles and configs. Leave package.json, branding.logic.* and database migrations unchanged.",
    modEditingGuide(".ts, .tsx, .css, .json or .md"),
    "",
    modProposalGuide({
      app: "t3",
      name: "T3",
      version: t3Guest.version,
      revision: pin,
      hasBasePatches: false,
    }),
  ].join("\n");
  const refresh = (workspace: string) =>
    syncModAgentFiles(workspace, history, guide).catch(() => undefined);
  // The newest saved change is kept so a later chat can isolate it. History never blocks a save.
  async function remember(edition: Edition, base: string, kind: "edit" | "reviewed") {
    const patch = await NodeFSP.readFile(delta(edition), "utf8").catch(() => "");
    await history.record({ kind, base, patch }).catch(() => undefined);
  }

  async function run(
    cwd: string,
    program: string,
    args: string[],
    input?: string,
    gitIndex?: string,
  ) {
    const command = await tools.command(program);
    return new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        command.program,
        args,
        {
          cwd,
          env: gitIndex ? { ...command.env, GIT_INDEX_FILE: gitIndex } : command.env,
          // The server install downloads far more than the web one.
          timeout: args[0] === "install" ? 1_200_000 : 300_000,
          maxBuffer: 12 * 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error) {
            const message =
              error.code === "ENOENT"
                ? "Open the editor again to repair the T3 build tools."
                : (stderr.trim() || stdout.trim() || error.message).slice(-1400);
            const failure = `${NodePath.basename(program)} failed. ${message}`;
            // Classify before losing the beginning of a long native loader diagnostic.
            reject(
              args[0] === "build" && missingVitePlusRuntime(stderr || stdout)
                ? new MissingVitePlusRuntime({ message: failure })
                : new Error(failure),
            );
          } else resolve(stdout);
        },
      );
      child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") reject(err);
      });
      child.stdin?.end(input);
    });
  }

  async function verify(edition: Edition | undefined) {
    if (edition && (await fingerprint(dir(edition))) !== edition.digest)
      throw new Error("The saved edition has changed.");
  }

  async function readStored(): Promise<State> {
    const legacy = { id: "workspace", revision: legacyRevision };
    if (!(await exists(stateFile))) return { active: legacy };
    const state: State = JSON.parse(await NodeFSP.readFile(stateFile, "utf8"));
    if (state.active === undefined) state.active = legacy;
    if (state.skipAutomatic !== undefined && !commit.test(state.skipAutomatic))
      throw new Error("Invalid T3 update preference.");
    for (const ref of [state.active, state.prior]) {
      if (
        ref !== undefined &&
        (!/^workspace(?:-[a-zA-Z0-9]{6})?$/.test(ref.id) || !commit.test(ref.revision))
      )
        throw new Error("Invalid local T3 workspace.");
    }
    for (const edition of [state.preview, state.saved, state.previous]) {
      if (
        edition !== undefined &&
        (!/^edition-[a-zA-Z0-9]{6}$/.test(edition.id) || !/^[a-f0-9]{64}$/.test(edition.digest))
      )
        throw new Error("Invalid local T3 edition.");
    }
    return state;
  }
  // First in the mutation queue, also when a status read starts it.
  let startup: Promise<void> | undefined;
  function initialRepair() {
    return (startup ??= repairUninstall().catch(() => undefined));
  }
  async function repairUninstall() {
    if (!community) return;
    const state = await readStored();
    const { saved, previous, reviewedUndo } = state;
    if (state.pendingTree || !saved || !previous || !reviewedUndo?.length) return;
    const fixed = await recoverUninstall(
      checkout(state.active),
      community,
      "t3",
      saved,
      previous,
      reviewedUndo,
    );
    if (fixed) await writeState(state, { ...state, ...fixed }, true);
  }
  async function read(): Promise<State> {
    await initialRepair();
    return readStored();
  }
  async function writeState(
    old: State,
    next: State,
    switching: boolean,
    consumed?: CommunityModOrigin,
    beforeCommit?: () => Promise<void>,
  ) {
    const stage = NodePath.join(root, NodeCrypto.randomUUID());
    await NodeFSP.writeFile(stage, JSON.stringify(next), { flag: "wx" });
    try {
      await unchanged(old);
      const commit = async () => {
        await beforeCommit?.();
        await NodeFSP.rename(stage, stateFile);
      };
      if (switching && community) await community.publish("t3", next.saved, commit, consumed);
      else await commit();
    } catch (error) {
      await NodeFSP.rm(stage, { force: true });
      throw error;
    }
  }
  async function unchanged(state: State) {
    if (JSON.stringify(await readStored()) !== JSON.stringify(state))
      throw new Error("The T3 edition changed. Try again.");
  }
  // Names the version the next published save creates. Mutations are serialized.
  let checkpointTitle: string | undefined;
  let restoredFrom: string | undefined;
  let restoring: PersonalEdition["origins"];
  async function publish(
    old: State,
    next: State,
    keepDraft = false,
    beforeCommit?: () => Promise<void>,
    removed?: readonly string[],
  ) {
    if (next.preview && next.preview.id !== old?.preview?.id)
      await community?.checkPreview("t3", old.saved);
    const switching =
      old.saved?.id !== next.saved?.id || old.saved?.origins !== next.saved?.origins;
    const consumed = switching
      ? await community?.snapshot(
          "t3",
          old,
          next,
          restoring,
          keepDraft,
          removed,
          old.saved && next.saved && old.active.id === next.active.id
            ? () => removedDigest(checkout(old.active), old.saved!, next.saved!)
            : undefined,
        )
      : undefined;
    if (old.saved?.personal && next.saved && next.saved.id !== old.previous?.id)
      next.saved = { ...next.saved, personal: true };
    await writeState(old, next, switching, consumed, beforeCommit);
    savedAppsChanged();
    // Before cleanup, so a retired checkout can still hand its history over.
    await track(old, next);
    for (const [ref, saved] of [
      [old.active, old.saved],
      [old.prior, old.previous],
    ] as const) {
      if (!ref || ref.id === next.active.id || ref.id === next.prior?.id) continue;
      const retired = checkout(ref);
      // An editor can still be open on a retired checkout. Never prune a changed draft.
      await retired
        .assertClean(saved)
        .then(() => NodeFSP.rm(retired.workspace, { recursive: true, force: true }))
        .catch(() => undefined);
    }
    for (const item of [old.preview, old.saved, old.previous]) {
      if (item && ![next.preview, next.saved, next.previous].some((e) => e?.id === item.id))
        await NodeFSP.rm(dir(item), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Every saved version lands in the history. History never blocks a save.
  async function track(old: State, next: State) {
    const moved = old.active.id !== next.active.id;
    if (!moved && old.saved?.id === next.saved?.id) return;
    const title = checkpointTitle ?? "Saved changes";
    checkpointTitle = undefined;
    try {
      const repo = checkout(next.active);
      const book = createCheckpoints(repo.git);
      if (moved) await book.carry(checkout(old.active).workspace);
      const baseTree = await repo.savedTree();
      const entry = { baseTree, baseRevision: next.active.revision };
      // Versions kept before history existed become its first entry.
      if (!moved && old.saved && !(await book.list()).length)
        await book.record({
          ...entry,
          tree: await repo.savedTree(old.saved),
          origins: next.previous?.id === old.saved.id ? next.previous.origins : old.saved.origins,
          personal: old.saved.personal,
          title: "Earlier changes",
        });
      await book.record({
        ...entry,
        tree: await repo.savedTree(next.saved),
        origins: next.saved?.origins,
        personal: next.saved?.personal,
        title,
        restoredFrom,
      });
    } catch {
      // A missing history entry only shortens the list.
    }
  }

  async function initialize() {
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    await checkDirectory(root);
    for (const path of [home, temp]) {
      await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
      await checkDirectory(path);
    }
    // A launcher that quit during a build or setup never ran its cleanup. Callers are serialized.
    const { preview, saved, previous } = await read();
    const kept = new Set([preview?.id, saved?.id, previous?.id]);
    for (const name of await NodeFSP.readdir(root)) {
      if (/^(?:install|fetch)-/.test(name) || (name.startsWith("edition-") && !kept.has(name)))
        await NodeFSP.rm(NodePath.join(root, name), { recursive: true, force: true }).catch(
          () => undefined,
        );
    }
  }

  async function fetchPin(stage: string) {
    await run(stage, "git", ["init", "--quiet"]);
    await run(stage, "git", [
      "fetch",
      "--quiet",
      "--no-auto-maintenance",
      "--no-tags",
      "--depth=1",
      `${t3Guest.source}.git`,
      pin,
    ]);
    await run(stage, "git", ["checkout", "--quiet", "--detach", pin]);
  }

  function checkout({ id, revision }: Checkout) {
    const workspace = NodePath.join(root, id);
    const web = NodePath.join(workspace, "apps/web");
    const vp = NodePath.join(web, "node_modules/.bin/vp");
    const server = NodePath.join(workspace, "apps/server");
    const incomplete = NodePath.join(workspace, ".git", "launcher-installing");
    const repair = NodePath.join(workspace, ".git", "launcher-vp-repair");
    // pnpm's executable shim can survive deletion of the package it launches.
    async function buildReady(app = web) {
      const shim = await exists(NodePath.join(app, "node_modules/.bin/vp"));
      if (!shim?.isFile() || (shim.mode & 0o111) === 0) return false;
      const pkg = NodePath.join(app, "node_modules/vite-plus");
      const command = await NodeFSP.readFile(NodePath.join(pkg, "package.json"), "utf8")
        .then((text): unknown => JSON.parse(text)?.bin?.vp)
        .catch(() => undefined);
      if (typeof command !== "string") return false;
      const entry = NodePath.resolve(pkg, command);
      return entry.startsWith(pkg + NodePath.sep) && !!(await exists(entry))?.isFile();
    }
    const git = (args: string[], input?: string) =>
      run(workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], input);
    async function checkCheckout() {
      for (const path of [
        workspace,
        NodePath.join(workspace, ".git"),
        NodePath.join(workspace, "apps"),
        web,
        NodePath.join(web, "src"),
      ])
        await checkDirectory(path);
      if ((await git(["rev-parse", "HEAD"])).trim() !== revision)
        throw new Error("The managed T3 checkout no longer matches the pinned revision.");
    }
    async function checkWorkspace() {
      await checkCheckout();
      if (
        (await git(["diff", "--no-ext-diff", "--name-only", revision, ...outsideSources])).trim() ||
        (
          await git([
            "ls-files",
            "--others",
            "--exclude=node_modules",
            "--exclude=.DS_Store",
            "--exclude=/.env",
            `--exclude=${modGuideFile}`,
            `--exclude=${modProposalFolder}`,
            ...outsideSources,
          ])
        ).trim()
      )
        throw new Error(
          `Only ${folders} can be customized. Restore changes outside these folders before building.`,
        );
    }
    // pnpm refuses to add packages to a tree that was linked from another store,
    // and each install here uses a disposable one, so start the tree again.
    async function clearPackages(folder = workspace, depth = 2): Promise<void> {
      for (const entry of await NodeFSP.readdir(folder, { withFileTypes: true })) {
        const path = NodePath.join(folder, entry.name);
        if (entry.name === "node_modules") await NodeFSP.rm(path, { recursive: true, force: true });
        else if (depth && entry.isDirectory() && entry.name !== ".git")
          await clearPackages(path, depth - 1);
      }
    }
    // Server packages are fetched only for the first change that needs them.
    async function install(withServer = false) {
      await checkWorkspace();
      const installed = await exists(vp);
      if (installed && !installed.isFile())
        throw new Error("The build tool must be a regular file.");
      // pnpm can create its shims before an interrupted install finishes.
      const pending = await exists(incomplete);
      if (pending && !pending.isFile()) throw new Error("Invalid T3 install marker.");
      const ready = async () => (await buildReady()) && (!withServer || (await buildReady(server)));
      if (pending || !(await ready())) {
        if (!pending) await NodeFSP.writeFile(incomplete, revision, { flag: "wx" });
        if (await exists(NodePath.join(workspace, "node_modules/.modules.yaml")))
          await clearPackages();
        const install = await NodeFSP.mkdtemp(NodePath.join(root, "install-"));
        try {
          await run(workspace, "pnpm", [
            "install",
            "--frozen-lockfile",
            "--ignore-scripts",
            "--filter",
            "@t3tools/web...",
            "--filter",
            "@t3tools/monorepo",
            ...(withServer ? ["--filter", "t3..."] : []),
            "--store-dir",
            NodePath.join(install, "store"),
            "--reporter=append-only",
          ]);
          if (!(await ready())) throw new Error("T3 setup did not finish.");
          await NodeFSP.unlink(incomplete);
        } finally {
          await NodeFSP.rm(install, { recursive: true, force: true });
          await NodeFSP.rm(NodePath.join(root, "cache"), { recursive: true, force: true });
        }
      }
    }

    // Use a private index to capture new files without staging anything in the editor's index.
    const index = NodePath.join(workspace, ".git", "draft.index");
    function indexed(args: string[], input?: string) {
      return run(workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], input, index);
    }
    async function tree() {
      return (await indexed(["write-tree"])).trim();
    }
    async function snapshot() {
      await checkWorkspace();
      await indexed(["read-tree", revision]);
      // Git rejects a pathspec that matches nothing, and not every folder has to exist.
      const files = (await indexed(["ls-files", "--cached", "--others", "--", ...sources])).split(
        "\n",
      );
      const present = sources.filter((path) =>
        files.some((file) =>
          path.startsWith(":(glob)")
            ? /^packages\/[^/]+\/src\//.test(file)
            : file.startsWith(path + "/"),
        ),
      );
      await indexed(["add", "--all", "--force", "--", ...present]);
      return tree();
    }
    async function patch(from: string, to: string) {
      const text = await git([
        "diff",
        "--no-ext-diff",
        "--no-renames",
        "--no-textconv",
        "--full-index",
        from,
        to,
      ]);
      if (Buffer.byteLength(text) > maxPatch || (text && !validPatch(text)))
        throw new Error(
          `Only regular source files in ${folders} are supported. Use a plain-text patch up to 2 MB.`,
        );
      return text;
    }
    async function savedTree(saved?: Edition, base = revision) {
      if (!saved) return (await git(["rev-parse", base + "^{tree}"])).trim();
      await indexed(["read-tree", base]);
      const text = await NodeFSP.readFile(changes(saved), "utf8");
      if (Buffer.byteLength(text) > maxPatch || (text && !validPatch(text)))
        throw new Error("The stored source patch is invalid.");
      if (text) await indexed(["apply", "--cached", "--whitespace=nowarn", "-"], text);
      return tree();
    }
    async function replace(before: string, after: string, state?: State) {
      const text = await patch(before, after);
      if (state) {
        if ((await snapshot()) !== before) throw new Error("The draft changed. Review it again.");
        await unchanged(state);
      }
      if (text) await git(["apply", "--whitespace=nowarn", "-"], text);
    }
    async function hasStagedChanges() {
      return !!(await git(["diff", "--no-ext-diff", "--cached", "--name-only", revision])).trim();
    }
    async function assertClean(saved?: Edition, restoring = false) {
      if (!restoring || !saved?.sourceDigest) await verify(saved);
      const draft = await snapshot();
      // Undo can still verify the exact saved source independently of a damaged build.
      const matches =
        restoring && saved?.sourceDigest
          ? NodeCrypto.hash("sha256", await patch(revision, draft)) === saved.sourceDigest
          : draft === (await savedTree(saved));
      if (!matches || (await hasStagedChanges()))
        throw new Error(
          "Discard or save your draft and clear staged changes before switching versions.",
        );
      return draft;
    }
    async function replay(base: Checkout, saved: Edition, expected: string) {
      await git([
        "fetch",
        "--quiet",
        "--no-auto-maintenance",
        "--no-tags",
        "--depth=1",
        // Use the selected Git's built-in. The standalone macOS git-upload-pack is an Xcode shim.
        "--upload-pack=git upload-pack",
        NodePath.join(root, base.id),
        base.revision,
      ]);
      const edited = await savedTree(saved, base.revision);
      if (edited !== expected) throw new Error("The saved edition changed during the update.");
      // Both pins are shallow. Give Git an explicit common parent without fetching history.
      async function side(treeId: string) {
        return (
          await git([
            "-c",
            "user.name=T3",
            "-c",
            "user.email=t3@localhost",
            "commit-tree",
            treeId,
            "-p",
            base.revision,
            "-m",
            "Replay saved T3 changes",
          ])
        ).trim();
      }
      const upstream = await side(await savedTree());
      const local = await side(edited);
      const merged = await git(["merge-tree", "--write-tree", upstream, local]).catch((cause) => {
        throw new Error("Could not merge saved changes with the T3 update. Check for conflicts.", {
          cause,
        });
      });
      const result = merged.trim();
      if (!commit.test(result)) throw new Error("Invalid T3 merge result.");
      await replace(revision, result);
      return result;
    }
    async function build(
      before: string,
      latest: string | undefined,
      mods: readonly AdaptedMod[],
      signal?: AbortSignal,
    ) {
      const text = await patch(revision, before);
      const withServer = changesServer(text);
      if (withServer && !(await buildReady(server))) await install(true);
      const stage = await NodeFSP.mkdtemp(NodePath.join(root, "edition-"));
      const candidate = {
        id: NodePath.basename(stage),
        digest: "",
        sourceDigest: NodeCrypto.hash("sha256", text),
      };
      try {
        try {
          await buildSlots.run(
            async () => {
              onWaiting(false);
              await prepareT3BuildEnv(workspace);
              await run(web, vp, ["build", "--outDir", dist(candidate)]);
              // T3Host and T3Native run this server in place of the release's own.
              if (withServer)
                await run(server, NodePath.join(server, "node_modules/.bin/vp"), [
                  "pack",
                  "--out-dir",
                  serverDir(dist(candidate)),
                  "--no-sourcemap",
                ]);
            },
            signal ? AbortSignal.any([signal, queued.signal]) : queued.signal,
            () => onWaiting(true),
          );
        } finally {
          onWaiting(false);
        }
        await NodeFSP.rm(repair, { force: true });
        if (!(await exists(NodePath.join(dist(candidate), "index.html")))?.isFile())
          throw new Error("T3 build did not produce index.html.");
        if (withServer && !(await exists(serverEntry(dist(candidate))))?.isFile())
          throw new Error("T3 build did not produce its server.");
        if (before !== (await snapshot()))
          throw new Error("The draft changed during the build. Preview it again.");
        await NodeFSP.writeFile(changes(candidate), text, { flag: "wx" });
        if (latest) await NodeFSP.writeFile(delta(candidate), latest, { flag: "wx" });
        await writeAdapted(stage, mods);
        candidate.digest = await fingerprint(stage);
        return candidate;
      } catch (error) {
        await NodeFSP.rm(stage, { recursive: true, force: true });
        // Offer the normal consented setup once, even across restarts. A persistent
        // loader failure must not send each retry back through dependency install.
        if (isMissingVitePlusRuntime(error) && !(await exists(repair))) {
          await NodeFSP.writeFile(incomplete, revision, { flag: "wx" });
          await NodeFSP.writeFile(repair, revision, { flag: "wx" });
        }
        throw error;
      }
    }
    return {
      workspace,
      git,
      prepared: async () => (await buildReady()) && !(await exists(incomplete)),
      install,
      assertClean,
      hasStagedChanges,
      replay,
      build,
      checkCheckout,
      checkWorkspace,
      indexed,
      tree,
      snapshot,
      patch,
      savedTree,
      replace,
    };
  }

  // Only serialized workspace operations can recover a reviewed install. A live build
  // also has a pending tree, so ordinary pointer reads must never attempt repair.
  async function recover(state: State): Promise<State> {
    if (!state.pendingTree || state.preview) return state;
    const repo = checkout(state.active);
    await verify(state.saved);
    const draft = await repo.snapshot();
    const saved = await repo.savedTree(state.saved);
    if (draft !== saved) {
      if (draft !== state.pendingTree || (await repo.hasStagedChanges())) return state;
      await repo.replace(draft, saved, state);
    }
    const clean = { ...state, pendingTree: undefined };
    await publish(state, clean);
    return clean;
  }

  async function ensureTools(confirm: (plan: T3SetupPlan) => Promise<boolean>) {
    setupAllowed = false;
    await initialize();
    const state = await read();
    await tools.ensure(!(await checkout(state.active).prepared()), confirm);
    setupAllowed = true;
  }

  async function prepare() {
    await initialize();
    let state = await read();
    let active = checkout(state.active);
    if (!setupAllowed && !(await active.prepared()))
      throw new Error("Confirm T3 setup before preparing the editor.");
    setupAllowed = false;
    if (!(await exists(active.workspace))) {
      if (state.saved || state.preview || state.active.id !== "workspace")
        throw new Error("The managed T3 workspace is missing.");
      const stage = await NodeFSP.mkdtemp(NodePath.join(root, "fetch-"));
      try {
        await fetchPin(stage);
        const ref = { id: "workspace", revision: pin };
        await publish(state, { active: ref });
        await NodeFSP.rename(stage, active.workspace);
        active = checkout(ref);
      } finally {
        await NodeFSP.rm(stage, { recursive: true, force: true });
      }
    }
    await active.install();
    // Takes a half-installed mod back out before the workspace is edited again.
    state = await recover(state).catch(() => state);
    if (!state.preview && !state.pendingTree)
      await history.settle(() => active.assertClean(state.saved)).catch(() => undefined);
    await refresh(active.workspace);
    return active.workspace;
  }

  async function upgrade(automatic = false): Promise<"updated" | "skipped"> {
    const state = await recover(await read());
    const old = checkout(state.active);
    if (
      state.active.revision === pin ||
      (automatic && state.skipAutomatic === pin) ||
      !(await old.prepared())
    )
      return "skipped";
    await tools.command("pnpm");
    await initialize();
    const expected = await old.assertClean(state.saved);
    const stage = await NodeFSP.mkdtemp(NodePath.join(root, "workspace-"));
    const active = { id: NodePath.basename(stage), revision: pin };
    const candidate = checkout(active);
    let saved: Edition | undefined;
    try {
      await fetchPin(stage);
      await candidate.checkWorkspace();
      const merged = state.saved
        ? await candidate.replay(state.active, state.saved, expected)
        : undefined;
      await candidate.install();
      if (merged) {
        if ((await candidate.snapshot()) !== merged)
          throw new Error("The update changed during setup.");
        const mods = await carryAdapted(
          await readAdapted(state.saved && dir(state.saved)),
          candidate,
          merged,
        );
        saved = await candidate.build(merged, undefined, mods);
      }
      await candidate.assertClean(saved);
      await old.assertClean(state.saved);
      checkpointTitle = `Updated to T3 ${t3Guest.version}`;
      await publish(state, {
        active,
        saved,
        previous: state.saved,
        prior: state.saved ? state.active : undefined,
      });
      return "updated";
    } catch (error) {
      if (saved) await NodeFSP.rm(dir(saved), { recursive: true, force: true });
      await NodeFSP.rm(stage, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }

  async function apply(input: string, requireClean = false, threeWay = false) {
    if (Buffer.byteLength(input) > maxPatch || !validPatch(input))
      throw new Error(`Choose a plain-text Git patch for ${folders} up to 2 MB.`);
    const state = await recover(await read());
    const active = checkout(state.active);
    if (requireClean && state.active.revision !== pin)
      throw new Error("Update T3 before applying a mod for this version.");
    const before = requireClean ? await active.assertClean(state.saved) : await active.snapshot();
    await active.indexed(
      ["apply", ...(threeWay ? ["--3way"] : []), "--cached", "--whitespace=nowarn", "-"],
      input,
    );
    const after = await active.tree();
    if (before === after) throw new Error("The patch makes no changes.");
    // Calculate the exact change from the immutable trees before another editor can write.
    const expected = await active.patch(before, after);
    await history.staging(() => active.replace(before, after, state));
    await publish(state, { ...state, preview: undefined });
    return expected;
  }
  async function preview(
    reviewedPatch?: string,
    applyWorkspace?: string,
    personal?: State,
    recheck?: () => Promise<void>,
  ) {
    if (!personal) await prepare();
    const state = personal ?? (await recover(await read()));
    const active = checkout(state.active);
    if (
      applyWorkspace !== undefined &&
      (state.preview || state.pendingTree || active.workspace !== applyWorkspace || !reviewedPatch)
    )
      throw new Error("The workspace or preview changed. Review your changes again.");
    if (!personal) await verify(state.saved);
    const before = await active.snapshot();
    const latest = await active.patch(await active.savedTree(state.saved), before);
    if (reviewedPatch !== undefined && reviewedPatch !== latest)
      throw new Error("The draft changed. Review it again before building.");
    const adapted = state.saved
      ? await carryAdapted(await readAdapted(dir(state.saved)), active, before)
      : [];
    const candidate: Edition = {
      ...(await active.build(before, personal ? undefined : latest, adapted)),
      ...(state.saved?.order && { order: state.saved.order }),
    };
    try {
      if (applyWorkspace !== undefined) {
        await verify(candidate);
        if (before !== (await active.snapshot()))
          throw new Error("The draft changed during the build.");
        if (personal) await verify(state.saved);
        if (personal && (await active.hasStagedChanges()))
          throw new Error("Staged files changed during the build.");
        await recheck?.();
        await keep(state, personal ? { ...candidate, personal: true } : candidate);
      } else {
        await publish(state, { ...state, preview: candidate });
      }
      return dist(candidate);
    } catch (error) {
      await NodeFSP.rm(dir(candidate), { recursive: true, force: true });
      throw error;
    }
  }
  async function save() {
    const state = await read();
    const { preview: shown } = state;
    if (!shown) throw new Error("Preview the draft before saving.");
    const active = checkout(state.active);
    if (
      (await fingerprint(dir(shown))) !== shown.digest ||
      (await active.patch(state.active.revision, await active.snapshot())) !==
        (await NodeFSP.readFile(changes(shown), "utf8"))
    )
      throw new Error("Draft or preview changed. Preview again before saving.");
    await keep(state, shown);
    return dist(shown);
  }
  async function keep(state: State, shown: Edition) {
    const active = checkout(state.active);
    // Recorded before the version is committed: a kept change is never missing from history.
    const kind = await history.keeping(shown.id, state.saved?.id).catch(() => "edit" as const);
    await remember(shown, state.active.revision, kind);
    checkpointTitle ??= checkpointTitleForPatch(
      await NodeFSP.readFile(delta(shown), "utf8").catch(() => ""),
    );
    await publish(
      state,
      {
        active: state.active,
        saved: shown,
        previous: state.saved,
        skipAutomatic: state.skipAutomatic,
      },
      true,
    );
    await history.unstage().catch(() => undefined);
    await refresh(active.workspace);
  }
  async function rollback(failedUpgrade?: string) {
    const state = await recover(await read());
    const { saved, previous, prior } = state;
    if (!saved || (failedUpgrade && (!prior || dist(saved) !== failedUpgrade))) return;
    const active = checkout(state.active);
    const before = await active.assertClean(saved, true);
    if (prior) {
      await checkout(prior).assertClean(previous);
    } else {
      await verify(previous);
    }
    checkpointTitle = "Undid last change";
    await publish(
      state,
      {
        active: prior ?? state.active,
        saved: previous,
        skipAutomatic: prior ? state.active.revision : state.skipAutomatic,
      },
      false,
      prior
        ? undefined
        : async () => active.replace(before, await active.savedTree(previous), state),
    );
    return previous ? dist(previous) : undefined;
  }
  async function discard(reviewedPatch?: string) {
    const state = await read();
    const active = checkout(state.active);
    await verify(state.saved);
    const before = await active.snapshot();
    const saved = await active.savedTree(state.saved);
    if (reviewedPatch !== undefined && reviewedPatch !== (await active.patch(saved, before))) {
      if (
        !state.preview ||
        (await NodeFSP.readFile(delta(state.preview), "utf8").catch(() => undefined)) !==
          reviewedPatch
      )
        throw new Error("The draft changed. Review it again before discarding.");
      await publish(state, { ...state, preview: undefined });
      return { dirty: true };
    }
    await active.replace(before, saved, state);
    await publish(state, { ...state, preview: undefined, pendingTree: undefined });
    await community?.discard("t3");
    await history.unstage().catch(() => undefined);
  }

  async function verifiedSaved(readOnlyCatalog = false, allowRevisionMismatch = false) {
    const { active, saved } = await read();
    if (!saved || (!allowRevisionMismatch && active.revision !== pin)) return;
    await verify(saved);
    const repo = checkout(active);
    // The catalog reads the verified saved tree in a private index. An unrelated
    // draft can block builds without making installed mods disappear.
    if (readOnlyCatalog) await repo.checkCheckout();
    else await repo.checkWorkspace();
    await repo.savedTree(saved);
    return { repo, saved, active };
  }
  async function reviewedHistory(revision: string) {
    return (await history.list().catch(() => []))
      .filter((entry) => entry.kind === "reviewed" && entry.base === revision)
      .map((entry) => editedLines(entry.patch));
  }
  async function installedPatches(patches: readonly string[], changed?: Set<string>) {
    const verified = await verifiedSaved(true, true).catch(() => undefined);
    if (!verified) return [];
    const { saved, active, repo } = verified;
    const adapted = await readAdapted(dir(saved));
    const installed: string[] = [];
    let past: Set<string>[] | undefined;
    let current: Set<string> | undefined;
    const stock = new Map<string, Set<string>>();
    for (const text of patches) {
      if (Buffer.byteLength(text) > maxPatch || !validPatch(text)) continue;
      const id = modId(pin, text);
      const receipt = adapted.find((mod) => mod.id === id);
      if (active.revision !== pin && !receipt) continue;
      const actual = receipt?.patch ?? text;
      const exact = await repo
        .indexed(["apply", "--cached", "--reverse", "--check", "-"], actual)
        .then(() => true, patchMismatch);
      if (!exact) {
        // Keep can change a hunk's context without removing the mod. Check the
        // recorded installation against the saved changes, never the live draft.
        const lines = [...editedLines(actual)];
        if (!receipt && !saved.order?.includes(id)) {
          // An older install can predate the first recorded order.
          past ??= await reviewedHistory(active.revision);
          if (!past.some((entry) => lines.every((line) => entry.has(line)))) continue;
        }
        current ??= editedLines(await NodeFSP.readFile(changes(saved), "utf8"));
        // Common context such as "import {" can outlive a manual removal.
        // Count only additions that distinguish this patch from the base file.
        const distinctive: string[] = [];
        for (const line of lines) {
          const [header, edit] = line.split("\n");
          if (!edit?.startsWith("+") || !/[\p{L}\p{N}]/u.test(edit)) continue;
          const path = header?.split(" b/")[1];
          if (!path) continue;
          let source = stock.get(path);
          if (!source) {
            const entry = await repo.indexed([
              "--literal-pathspecs",
              "ls-tree",
              active.revision,
              "--",
              path,
            ]);
            const blob = entry.split("\t")[0]?.split(" ")[2];
            source = new Set(
              blob
                ? (await repo.indexed(["cat-file", "blob", blob]))
                    .split("\n")
                    .map((value) => value.trim())
                : [],
            );
            stock.set(path, source);
          }
          if (!source.has(edit.slice(1).trim())) distinctive.push(line);
        }
        const evidence = distinctive.length
          ? distinctive
          : lines.filter((line) => line.includes("\n-"));
        if (evidence.filter((line) => current?.has(line)).length * 2 <= evidence.length) continue;
        changed?.add(text);
      }
      installed.push(text);
    }
    return installed;
  }
  // The catalog lists mods in its own order, and can be older than the saved version. Keep only
  // the patches that are in it now, in the order they went in.
  async function inInstallOrder(state: State, patches: readonly string[]) {
    const receipts = await readAdapted(state.saved && dir(state.saved));
    const order = state.saved?.order ?? [];
    // Versions saved before the order was kept only have the history of their changes.
    const past = await reviewedHistory(state.active.revision);
    const place = (text: string) => {
      const at = order.indexOf(modId(pin, text));
      if (at >= 0) return past.length + at;
      const lines = [...editedLines(text)];
      return past.findLastIndex((entry) => lines.every((line) => entry.has(line)));
    };
    return (await installedPatches([...new Set(patches)]))
      .map((text) => ({
        at: place(text),
        patch: receipts.find((mod) => mod.id === modId(pin, text))?.patch ?? text,
      }))
      .toSorted((a, b) => a.at - b.at)
      .map(({ patch }) => patch);
  }
  async function teamUpdatePatch(input: string, team: TeamUpdate) {
    const revisions = createTeamRevisions(NodePath.join(root, "team-revisions.json"));
    const next = sourceModKey({ app: "t3", base: pin, patch: input });
    await revisions.add(team, next);
    // A first revision replaces nothing, so it never needs to read the checkout.
    const verified = team.supersedesKey ? await verifiedSaved() : undefined;
    if (!verified) return input;
    const { repo, saved } = verified;
    const patch = await NodeFSP.readFile(changes(saved), "utf8");
    const kept = sourceModKey({ app: "t3", base: pin, patch });
    if (!(await revisions.canReplace(team, kept, next))) return input;
    // Build the replacement against stock in the temporary index. Only Apply may touch the draft.
    const before = await repo.tree();
    await repo.indexed(["read-tree", pin]);
    await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], input);
    return repo.patch(before, await repo.tree());
  }
  async function shareDiff(): Promise<string> {
    try {
      const verified = await verifiedSaved();
      if (!verified) return "";
      const { repo, saved } = verified;
      const latest = await NodeFSP.readFile(delta(saved), "utf8");
      if (Buffer.byteLength(latest) > maxPatch || !validPatch(latest)) return "";
      await repo.indexed(["apply", "--cached", "--reverse", "--check", "-"], latest);
      // Regenerate context and blob IDs from stock so other mods never travel with this one.
      await repo.indexed(["read-tree", pin]);
      await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], latest);
      return await repo.patch(pin, await repo.tree());
    } catch {
      return "";
    }
  }
  async function checkpoints(): Promise<{
    checkpoints: CheckpointEntry[];
    dirty: boolean;
    savedDigest?: string | undefined;
  }> {
    const state = await read();
    const repo = checkout(state.active);
    if (!state.saved && !(await exists(repo.workspace))) return { checkpoints: [], dirty: false };
    const baseTree = await repo.savedTree();
    const saved = await repo.savedTree(state.saved);
    const draft = await repo.snapshot();
    return {
      checkpoints: await createCheckpoints(repo.git).entries(saved, baseTree, state.saved?.origins),
      dirty: draft !== saved,
      savedDigest: state.saved
        ? await history.authoredDigest(delta(state.saved)).catch(() => undefined)
        : undefined,
    };
  }
  async function saveCheckpoint() {
    const state = await read();
    const repo = checkout(state.active);
    const saved = await repo.savedTree(state.saved);
    const draft = await repo.snapshot();
    await createCheckpoints(repo.git).record({
      tree: draft,
      origins: await community?.origins("t3", state.saved, draft !== saved),
      personal: state.saved?.personal,
      baseTree: await repo.savedTree(),
      baseRevision: state.active.revision,
      title:
        draft === saved ? "Checkpoint" : checkpointTitleForPatch(await repo.patch(saved, draft)),
    });
  }
  async function personalEdition(state: State): Promise<PersonalEdition> {
    const repo = checkout(state.active);
    if (
      !state.saved &&
      !state.preview &&
      !(await exists(stateFile)) &&
      !(await exists(repo.workspace))
    )
      return { base: pin, patch: "" };
    if (state.pendingTree) throw new Error("Finish saving the app before syncing.");
    if (state.active.revision !== pin) throw new Error("Update T3 before syncing your changes.");
    await repo.checkCheckout();
    if (!state.saved) return { base: pin, patch: "" };
    await verify(state.saved);
    const patch = await NodeFSP.readFile(changes(state.saved), "utf8");
    if (state.saved.sourceDigest && NodeCrypto.hash("sha256", patch) !== state.saved.sourceDigest)
      throw new Error("The saved source patch is invalid.");
    validatePersonalPatch(patch, validPatch);
    const origins = await community?.origins("t3", state.saved);
    return { base: pin, patch, ...(origins && { origins }) };
  }

  async function restoreCheckpoint(target: RestoreTarget) {
    const existing = await read();
    const state = typeof target === "string" ? await recover(existing) : existing;
    if (state.preview || state.pendingTree)
      throw new Error("Keep or discard the current preview first.");
    const repo = checkout(state.active);
    if (typeof target === "string") await verify(state.saved);
    const client = await restoreSource(target, state, repo, {
      ...(community && {
        legacyOrigins: (digest) => community!.legacyOrigins("t3", digest),
        draftOrigins: () => community!.origins("t3", state.saved, true),
        async sameSource(rows) {
          if (
            state.saved &&
            rows &&
            JSON.stringify(rows) !== JSON.stringify(state.saved.origins ?? [])
          ) {
            restoring = rows;
            try {
              await publish(state, { ...state, saved: { ...state.saved, origins: rows } }, true);
            } finally {
              restoring = undefined;
            }
          } else if (await community?.pending("t3")) await community?.discard("t3");
        },
        checkRestore: (...args) => community!.checkRestore("t3", ...args),
      }),
      personalEdition: () => personalEdition(state),
      valid: validPatch,
      history,
      async build(patch, personal, title, rows, from, recheck) {
        restoring = rows;
        checkpointTitle = title;
        restoredFrom = from;
        try {
          return await preview(patch, repo.workspace, personal ? state : undefined, recheck);
        } finally {
          checkpointTitle = undefined;
          restoredFrom = undefined;
          restoring = undefined;
        }
      },
    });
    return client ?? (state.saved && dist(state.saved));
  }

  registerModProposalHost(root, (): ModProposalHost => ({
    app: "t3",
    root,
    revision: pin,
    version: t3Guest.version,
    valid: validPatch,
    history,
    git: (cwd, args, options) => run(cwd, "git", args, options?.input, options?.index),
    read: async () => {
      const state = await read();
      await verify(state.saved);
      return {
        id: state.active.id,
        revision: state.active.revision,
        basePatches: [],
        saved: state.saved ? await NodeFSP.readFile(changes(state.saved), "utf8") : undefined,
      };
    },
  }));
  let tail: Promise<void> | undefined;
  function serial<A extends unknown[], T>(fn: (...args: A) => Promise<T>) {
    return (...args: A) => {
      const result = (tail ?? initialRepair()).then(() => fn(...args));
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
  }
  function mutation<A extends unknown[], T>(fn: (...args: A) => Promise<T>) {
    const queued = serial(fn);
    return (...args: A) => withLocalModWork(() => queued(...args));
  }
  async function applyReviewed(change: ReviewedChange, addition?: AdaptedMod) {
    const state = await read();
    const stored = await readAdapted(state.saved && dir(state.saved));
    const adaptedMatch =
      !!addition ||
      change.operation === "undo" ||
      (change.operation === "remove" &&
        change.patches.every((item) => stored.some((mod) => mod.id === item.id)));
    if (
      (!adaptedMatch && state.active.revision !== pin) ||
      change.patches.some((item) => !validPatch(item.patch))
    )
      throw new Error("The reviewed patch or T3 version changed.");
    const repo = checkout(state.active);
    await verify(state.saved);
    if (
      !addition &&
      state.saved &&
      (change.operation === "install" || change.operation === "remove")
    ) {
      const changed = new Set<string>();
      const installed = await installedPatches(
        change.patches.map((item) => item.patch),
        changed,
      );
      if (change.operation === "install" && installed.length) throw reviewedBlock("stale-revision");
      const uncertain = change.patches.find((item) => changed.has(item.patch));
      if (uncertain)
        throw new ReviewedConflict({
          modId: uncertain.id,
          unclearPlace: true,
          cause: undefined,
          message:
            "Your saved changes overlap this mod. Nothing was changed. Ask for help in chat to remove it.",
        });
    }
    const resolved = adaptedChange(stored, change, addition);
    if (change.installed) resolved.change.installed = await inInstallOrder(state, change.installed);
    const ids = change.patches.map((item) => item.id);
    const before = state.saved?.order ?? [];
    const order =
      change.operation === "update"
        ? before.map((item) =>
            item === ids[0] ? (change.patches[0]?.replacement?.id ?? item) : item,
          )
        : before.filter((item) => !ids.includes(item));
    if (change.operation === "install") order.push(...(change.combinedIds ?? ids));
    checkpointTitle = reviewedTitle(change);
    await commitReviewed<Edition, State>(state, repo, resolved.change, {
      verify,
      publish: (old, next) =>
        publish(
          old,
          next,
          false,
          undefined,
          change.operation === "remove"
            ? change.patches.map((item) => NodeCrypto.hash("sha256", item.patch))
            : undefined,
        ),
      build: async (tree, delta) => ({
        ...(await repo.build(tree, delta, resolved.mods, change.signal)),
        order: [...new Set(order)],
      }),
      retire: (edition) => NodeFSP.rm(dir(edition), { recursive: true, force: true }),
    });
    const installed = (await read()).saved;
    if (change.operation !== "undo" && installed && installed.id !== state.saved?.id) {
      await remember(installed, state.active.revision, "reviewed");
      await refresh(repo.workspace);
    }
    return installed && dist(installed);
  }
  return {
    /** Drops builds that have not started. A running build finishes. */
    stopQueuedBuilds: () => queued.abort(),
    adapt: mutation(async (request: AdaptationRequest): ReturnType<typeof adaptSource> => {
      const state = await recover(await read());
      if (!state || state.preview || state.pendingTree)
        throw new Error("Finish the current source change first.");
      const repo = checkout(state.active);
      const original = await repo.assertClean(state.saved);
      const marked: typeof repo = {
        ...repo,
        replace: (...args) => history.staging(() => repo.replace(...args)),
      };
      const result = await adaptSource(state, marked, state.active.revision, original, request);
      if (request.action !== "reviewedApply") return result;
      const target = request.mods[0];
      if (!result.patch || !target || target.app !== "t3" || target.base !== pin)
        throw new Error("This adaptation no longer matches T3.");
      const addition = await adaptationFor(
        target,
        result.patch,
        repo,
        original,
        original,
        [],
        request.mods.slice(0, request.requested ?? 1),
        result.removals,
      );
      const clientDir = await applyReviewed(
        {
          operation: "install",
          ...(addition.members && { combinedIds: addition.members.map((mod) => mod.id) }),
          patches: [{ id: addition.id, name: target.name, patch: target.patch }],
          signal: new AbortController().signal,
        },
        addition,
      );
      return { applied: true, clientDir };
    }),
    reviewedUndo: async () => (await read()).reviewedUndo,
    applyReviewed: mutation((change: ReviewedChange) => applyReviewed(change)),
    ensureTools: mutation(ensureTools),
    reviewNeedsTools: serial(async () => {
      const { active } = await read();
      return !!(await exists(checkout(active).workspace)) && !(await tools.hasGit());
    }),
    prepare: mutation(prepare),
    upgrade: mutation(upgrade),
    installedPatches: serial(installedPatches),
    shareDiff: serial(shareDiff),
    teamUpdatePatch: serial(teamUpdatePatch),
    apply: mutation(
      (input: string, requireClean?: boolean, threeWay?: boolean, origin?: CommunityModOrigin) => {
        const land = () => apply(input, requireClean, threeWay);
        return origin && community ? community.stage("t3", origin, land) : land();
      },
    ),
    rebuild: mutation(async () => {
      const state = await read();
      if (!state.saved || state.preview || state.pendingTree || state.active.revision !== pin)
        throw new Error("Finish reviewing or updating T3 before rebuilding.");
      const active = checkout(state.active);
      const candidate = await rebuildSaved(state.saved, dir, {
        clean: () => active.assertClean(state.saved),
        build: active.build,
        verify,
        publish: (saved) => publish(state, { ...state, saved }),
      });
      return dist(candidate);
    }),
    preview: mutation((patch?: string) => preview(patch)),
    applyDraft: mutation((workspace: string, patch: string) => preview(patch, workspace)),
    save: mutation(save),
    rollback: mutation(rollback),
    discard: mutation(discard),
    checkpoints: serial(checkpoints),
    saveCheckpoint: mutation(saveCheckpoint),
    personalEdition: serial(async () => personalEdition(await read())),
    restorePersonal: mutation((edition: PersonalEdition, expectedPatch: string) =>
      restoreCheckpoint({ edition, expectedPatch }),
    ),
    restoreCheckpoint: mutation((id: string) => restoreCheckpoint(id)),
    // Published pointers change atomically and replay retains the working edition. Opening it need not wait on a build.
    savedModVersion: async () => (await readStored()).saved,
    phoneVersion: async () => (await read()).saved?.id,
    async phoneAssets(version: string) {
      const { saved } = await read();
      if (!saved || saved.id !== version) throw new Error("Saved app changed");
      return { files: await savedAssets(dir(saved), saved.digest), clientDir: dist(saved) };
    },
    current: async () => {
      const { saved, previous } = await read();
      for (const edition of [saved, saved ? previous : undefined]) {
        if (
          edition &&
          (await verify(edition).then(
            () => true,
            () => false,
          ))
        ) {
          if (edition === previous && saved) {
            try {
              await community?.checkFallback("t3", edition, saved);
            } catch (error) {
              if (isModCheckUnavailable(error)) return undefined;
              throw error;
            }
          }
          return dist(edition);
        }
      }
      return undefined;
    },
    diff: serial(async (expectedWorkspace?: string) => {
      const state = await read();
      const active = checkout(state.active);
      if (
        !(await exists(active.workspace)) ||
        (expectedWorkspace !== undefined && active.workspace !== expectedWorkspace)
      ) {
        if (expectedWorkspace !== undefined) throw new Error("Source workspace unavailable.");
        return "";
      }
      await recover(state);
      const draft = await active.snapshot();
      return active.patch(await active.savedTree(state.saved), draft);
    }),
    latestDiff: serial(async () => {
      const { saved } = await read();
      return saved ? NodeFSP.readFile(changes(saved), "utf8") : "";
    }),
    status: serial(async (loaded?: { clientDir: string | undefined }) => {
      const state = await read();
      const prepared = await checkout(state.active).prepared();
      return {
        prepared,
        ...(prepared && state.active.revision !== pin ? { updatePending: true } : {}),
        ...(prepared && state.active.revision !== pin && state.skipAutomatic === pin
          ? { skipAutomatic: true }
          : {}),
        ...(loaded && loaded.clientDir !== (state.saved && dist(state.saved))
          ? { reopenRequired: true }
          : {}),
        saved: !!state.saved,
        canRollback: !!state.saved,
        preview: !!state.preview,
      };
    }),
  };
}
