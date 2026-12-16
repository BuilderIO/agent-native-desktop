// @effect-diagnostics nodeBuiltinImport:off -- Agent Native Git source editing runs pinned Git and the user's own Node inside the isolated launcher profile.
import {
  githubDesktopSource,
  type GithubDesktopSourceSpec,
} from "@agent-native/shell/githubDesktopSource";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { cleanEnv, readVerifiedPatches } from "./GitDesktopApp.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const digestOf = (text: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex");

const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const BUILD_TIMEOUT_MS = 30 * 60_000;
const BASE_TAG = "agent-native-base";
const UPSTREAM_TAG = "agent-native-upstream";
const checkoutBytes = 150_000_000;

export interface GitDesktopSetupPlan {
  readonly appId: "agent-native-git";
  readonly appName: string;
  readonly downloadBytes: number;
  readonly checkout: boolean;
}

export interface GitDesktopSourceMod {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** The reviewed patch is part of the source right now, applied or kept. */
  readonly applied: boolean;
}

export interface GitDesktopSourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
  readonly mods: readonly GitDesktopSourceMod[];
}

export interface GitDesktopEdition {
  readonly appPath: string;
}

interface EditionState {
  active: string | null;
  previous: string | null;
  preview: string | null;
  /** Digest of the reviewed diff the preview was built from. */
  previewDigest: string | null;
  /** The commit each edition was built from; rollback returns the checkout to it. */
  commits: Record<string, string>;
}

export interface GitDesktopSourceExec {
  readonly run: (
    file: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeout: number },
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
}

const defaultExec: GitDesktopSourceExec = {
  run: (file, args, options) =>
    execFileAsync(file, [...args], { ...options, maxBuffer: 64 * 1024 * 1024 }),
};

export interface GitDesktopSourceOptions {
  readonly root: string;
  /** The folder holding `node` and `npm`, or an error that says what to install. */
  readonly findNode: () => Promise<string>;
  /** The bundled folder holding the reviewed patches (agent-native/mods/github-desktop). */
  readonly patchesDir: () => string | undefined;
  readonly exec?: GitDesktopSourceExec;
  /** Replaces the pin, for tests that use a local repository and their own patches. */
  readonly spec?: GithubDesktopSourceSpec;
  readonly git?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Why source editing is off here (unsupported platform). Everything but reading state throws it. */
  readonly unavailable?: string | null;
}

/** Paths a patch creates or changes, from its `diff --git` headers. */
export function patchPaths(patch: string) {
  return [...patch.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map((match) => match[1]!);
}

export function createGitDesktopSource(options: GitDesktopSourceOptions) {
  const exec = options.exec ?? defaultExec;
  const spec = options.spec ?? githubDesktopSource;
  const gitProgram = options.git ?? "/usr/bin/git";
  const base = NodePath.resolve(options.root);
  const repoDir = NodePath.join(base, "src");
  const editionsDir = NodePath.join(base, "editions");
  const statePath = NodePath.join(base, "editions.json");
  const productApp = `${spec.productName}.app`;
  const builtApp = NodePath.join(repoDir, "dist", `${spec.productName}-darwin-arm64`, productApp);
  let busy: Promise<unknown> | null = null;

  async function serialize<T>(work: () => Promise<T>): Promise<T> {
    if (options.unavailable) throw new Error(options.unavailable);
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

  async function git(cwd: string, args: readonly string[]) {
    const identity = [
      "-c",
      "user.name=Agent Native Desktop",
      "-c",
      "user.email=desktop@localhost",
      "-c",
      "commit.gpgsign=false",
    ];
    const { stdout } = await exec.run(gitProgram, [...identity, ...args], {
      cwd,
      env: options.env ?? cleanEnv({}),
      timeout: 600_000,
    });
    return stdout;
  }

  async function readEditions(): Promise<EditionState> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as Partial<EditionState>;
      return {
        active: typeof parsed.active === "string" ? parsed.active : null,
        previous: typeof parsed.previous === "string" ? parsed.previous : null,
        preview: typeof parsed.preview === "string" ? parsed.preview : null,
        previewDigest: typeof parsed.previewDigest === "string" ? parsed.previewDigest : null,
        commits: parsed.commits && typeof parsed.commits === "object" ? parsed.commits : {},
      };
    } catch {
      return { active: null, previous: null, preview: null, previewDigest: null, commits: {} };
    }
  }

  async function writeEditions(next: EditionState) {
    await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(base, `.editions-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, statePath);
  }

  async function checkoutReady() {
    return isFile(NodePath.join(repoDir, ".git", "HEAD"));
  }

  /** The optional patch files, each checked against the hash the pin names. */
  async function optionalPatches() {
    const dir = options.patchesDir();
    if (!dir) throw new Error("The Agent Native Git patches are missing from this install.");
    const verified = await readVerifiedPatches(
      dir,
      spec.optionalPatches.map(({ name, sha256 }) => ({ name, sha256 })),
    );
    return spec.optionalPatches.map((mod, index) => ({ mod, text: verified[index]!.text }));
  }

  async function bridgePatch() {
    const dir = options.patchesDir();
    if (!dir || !spec.agentBridge) throw new Error("Missing Git review support.");
    return (await readVerifiedPatches(dir, [spec.agentBridge]))[0]!.text;
  }

  async function plan(): Promise<GitDesktopSetupPlan> {
    const checkout = await checkoutReady();
    return {
      appId: "agent-native-git",
      appName: spec.name,
      downloadBytes: checkout ? 0 : checkoutBytes,
      checkout: !checkout,
    };
  }

  async function checkOut() {
    if (await checkoutReady()) return;
    const dir = options.patchesDir();
    if (!dir) throw new Error("The Agent Native Git patches are missing from this install.");
    const patches = await readVerifiedPatches(dir, spec.patches);
    await NodeFSP.rm(repoDir, { recursive: true, force: true });
    await NodeFSP.mkdir(repoDir, { recursive: true, mode: 0o700 });
    try {
      await git(repoDir, ["init", "-q"]);
      await git(repoDir, ["remote", "add", "origin", spec.upstream]);
      await git(repoDir, ["fetch", "-q", "--depth", "1", "origin", spec.revision]);
      await git(repoDir, ["checkout", "-q", "--detach", "FETCH_HEAD"]);
      const head = (await git(repoDir, ["rev-parse", "HEAD"])).trim();
      if (head !== spec.revision)
        throw new Error("Agent Native Git did not match its pinned source.");
      // The build bundles emoji, gitignore and license data from the pinned submodules.
      await git(repoDir, ["submodule", "update", "--init", "--quiet", "--depth", "1"]);
      await git(repoDir, ["tag", "-f", UPSTREAM_TAG, head]);
      // The reviewed patches are applied once and committed, so edits and the review diff sit on top.
      const patchDir = await NodeFSP.mkdtemp(NodePath.join(base, ".patch-"));
      try {
        for (const patch of patches) {
          const file = NodePath.join(patchDir, patch.name);
          await NodeFSP.writeFile(file, patch.text, { mode: 0o600 });
          await git(repoDir, ["apply", "--index", file]);
        }
      } finally {
        await NodeFSP.rm(patchDir, { recursive: true, force: true });
      }
      await git(repoDir, ["commit", "-q", "-m", "Reviewed Agent Native Git patches"]);
      await git(repoDir, ["tag", "-f", BASE_TAG, "HEAD"]);
    } catch (error) {
      await NodeFSP.rm(repoDir, { recursive: true, force: true });
      throw error;
    }
  }

  /** Fetches the pinned source and applies the reviewed patches after the person agrees to the plan. */
  async function prepare(
    confirm: (plan: GitDesktopSetupPlan) => Promise<boolean>,
  ): Promise<{ readonly setupIssue?: string }> {
    return serialize(async () => {
      const needed = await plan();
      if (!needed.checkout) return {};
      if (!(await confirm(needed))) return { setupIssue: "Source setup was cancelled." };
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

  async function isEditable(path: string) {
    if (path.includes("..") || path.includes("\\") || path.startsWith("/")) return false;
    if (spec.editableRoots.some((root) => path.startsWith(root))) return true;
    // A reviewed optional patch may reach its own files, and nothing else outside the roots.
    const mods = await optionalPatches().catch(() => []);
    if (mods.some(({ text }) => patchPaths(text).includes(path))) return true;
    return (
      mods.some(({ mod }) => mod.needsBridge) && patchPaths(await bridgePatch()).includes(path)
    );
  }

  async function applied(text: string) {
    const dir = await NodeFSP.mkdtemp(NodePath.join(base, ".mod-"));
    try {
      const file = NodePath.join(dir, "mod.patch");
      await NodeFSP.writeFile(file, text, { mode: 0o600 });
      return await git(repoDir, ["apply", "--check", "--reverse", file]).then(
        () => true,
        () => false,
      );
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  }

  async function mods(): Promise<readonly GitDesktopSourceMod[]> {
    const ready = await checkoutReady();
    const known = await optionalPatches().catch(() => []);
    return Promise.all(
      known.map(async ({ mod, text }) => ({
        id: mod.id,
        title: mod.title,
        description: mod.description,
        applied: ready ? await applied(text) : false,
      })),
    );
  }

  async function status(): Promise<GitDesktopSourceStatus> {
    const prepared = await checkoutReady();
    const editions = await readEditions();
    const changed = prepared ? (await changedFiles()).length > 0 : false;
    const head = prepared ? (await git(repoDir, ["rev-parse", "HEAD"])).trim() : "";
    return {
      prepared,
      workspace: repoDir,
      version: spec.version,
      commit: head || spec.revision,
      changed,
      hasSaved: editions.active !== null,
      previewReady: editions.preview !== null,
      canRollback:
        (editions.previous !== null || editions.active !== null) &&
        !changed &&
        editions.preview === null,
      editableRoots: spec.editableRoots,
      mods: await mods(),
    };
  }

  /** Puts a reviewed optional patch into, or takes it out of, the editable source. */
  async function setMod(id: string, enabled: boolean): Promise<void> {
    return serialize(async () => {
      if (!(await checkoutReady())) throw new Error("Set up source editing first.");
      const patches = await optionalPatches();
      const known = patches.find(({ mod }) => mod.id === id);
      if (!known) throw new Error("Choose one of the reviewed mods.");
      if ((await applied(known.text)) === enabled) return;
      const dir = await NodeFSP.mkdtemp(NodePath.join(base, ".mod-"));
      try {
        const file = NodePath.join(dir, "mod.patch");
        // Both review mods use the same bridge. Include its source in the reviewed
        // diff exactly once, and remove it when the last dependent mod is removed.
        const sibling = patches.find(({ mod }) => mod.needsBridge && mod.id !== id);
        const shared =
          known.mod.needsBridge && !(sibling && (await applied(sibling.text)))
            ? await bridgePatch()
            : "";
        await NodeFSP.writeFile(file, (enabled ? shared : "") + known.text, { mode: 0o600 });
        try {
          if (enabled) {
            await git(repoDir, ["apply", file]);
          } else {
            await git(repoDir, ["apply", "--reverse", file]);
            if (shared) {
              try {
                const support = NodePath.join(dir, "bridge.patch");
                await NodeFSP.writeFile(support, shared, { mode: 0o600 });
                await git(repoDir, ["apply", "--reverse", support]);
              } catch (error) {
                // Preserve the original switch if local edits prevented removal.
                await git(repoDir, ["apply", file]);
                throw error;
              }
            }
          }
        } catch (cause) {
          throw new Error("Your edits overlap this mod. Review your changes before switching it.", {
            cause,
          });
        }
      } finally {
        await NodeFSP.rm(dir, { recursive: true, force: true });
      }
      // A preview built before this change no longer matches the source.
      const editions = await readEditions();
      if (editions.preview) {
        const next = { ...editions, preview: null, previewDigest: null };
        await writeEditions(next);
        await dropUnusedEditions(next);
      }
    });
  }

  /** The reviewed diff of the edits on top of the patches. Anything outside the editable source is refused. */
  async function diff(): Promise<string> {
    if (options.unavailable) throw new Error(options.unavailable);
    const files = await changedFiles();
    const blocked: string[] = [];
    for (const file of files) if (!(await isEditable(file))) blocked.push(file);
    if (blocked.length) {
      throw new Error(
        `These changes are outside Agent Native Git's editable source: ${blocked.slice(0, 5).join(", ")}`,
      );
    }
    const patch = await git(repoDir, ["diff", "--no-color", "--binary", "HEAD"]);
    if (Buffer.byteLength(patch) > MAX_DIFF_BYTES)
      throw new Error("The changes are too large to review.");
    return patch;
  }

  /** The build can rewrite tracked files; the review diff only covers editable source, so put them back. */
  async function restoreBuildChurn() {
    const touched: string[] = [];
    for (const file of (await git(repoDir, ["diff", "--name-only", "HEAD"])).split("\n")) {
      if (file && !(await isEditable(file))) touched.push(file);
    }
    if (touched.length) await git(repoDir, ["checkout", "HEAD", "--", ...touched]);
  }

  async function build(): Promise<string> {
    const nodeDir = await options.findNode();
    const env = cleanEnv({
      PATH: `${nodeDir}${NodePath.delimiter}/usr/bin:/bin:/usr/sbin:/sbin`,
      // Production webpack needs more than Node's default heap.
      NODE_OPTIONS: "--max_old_space_size=8192",
      npm_config_update_notifier: "false",
    });
    const run = (file: string, args: string[]) =>
      exec.run(file, args, { cwd: repoDir, env, timeout: BUILD_TIMEOUT_MS });
    // Dependencies are installed once per lockfile, so later previews only rebuild.
    const lock = digestOf(await NodeFSP.readFile(NodePath.join(repoDir, "package-lock.json")));
    const marker = NodePath.join(repoDir, "node_modules", ".agent-native-lock");
    const installed = await NodeFSP.readFile(marker, "utf8").catch(() => "");
    if (installed !== lock) {
      await run(NodePath.join(nodeDir, "npm"), ["ci", "--no-audit", "--no-fund"]);
      await NodeFSP.writeFile(marker, lock, { mode: 0o600 });
    }
    await NodeFSP.rm(NodePath.join(repoDir, "dist"), { recursive: true, force: true });
    await run(NodePath.join(nodeDir, "npm"), ["run", "build:prod"]);
    await restoreBuildChurn();
    if (!(await isFile(NodePath.join(builtApp, "Contents", "MacOS", spec.productName)))) {
      throw new Error("The build finished without an app.");
    }
    return builtApp;
  }

  /** Builds the reviewed patches plus your edits as a separate edition; the installed app is not touched. */
  async function preview(reviewedPatch: string): Promise<{ readonly editionId: string }> {
    return serialize(async () => {
      if (!(await checkoutReady())) throw new Error("Set up source editing first.");
      const current = await diff();
      if (current !== reviewedPatch)
        throw new Error("The changes moved after review. Review them again.");
      const built = await build();
      const editionId = NodeCrypto.randomUUID();
      const editions = await readEditions();
      const target = NodePath.join(editionsDir, editionId, productApp);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
      // ditto keeps the signature the packager wrote, so the copy launches like the original.
      await exec.run("/usr/bin/ditto", [built, target], {
        cwd: base,
        env: { PATH: "/usr/bin:/bin" },
        timeout: 300_000,
      });
      if (editions.preview)
        await NodeFSP.rm(NodePath.join(editionsDir, editions.preview), {
          recursive: true,
          force: true,
        });
      await writeEditions({ ...editions, preview: editionId, previewDigest: digestOf(current) });
      return { editionId };
    });
  }

  async function dropUnusedEditions(editions: EditionState) {
    const keep = new Set([editions.active, editions.previous, editions.preview].filter(Boolean));
    const entries = await NodeFSP.readdir(editionsDir).catch(() => [] as string[]);
    await Promise.all(
      entries
        .filter((entry) => !keep.has(entry))
        .map((entry) =>
          NodeFSP.rm(NodePath.join(editionsDir, entry), { recursive: true, force: true }),
        ),
    );
  }

  /** Keeps the previewed build as the edition Launch uses and records its source as a local commit. */
  async function save(): Promise<void> {
    return serialize(async () => {
      const editions = await readEditions();
      if (!editions.preview) throw new Error("Build a preview before saving.");
      if (digestOf(await diff()) !== editions.previewDigest) {
        throw new Error("The changes moved after the preview. Build the preview again.");
      }
      await git(repoDir, ["add", "-A"]);
      await git(repoDir, ["commit", "-q", "--allow-empty", "-m", "Saved Agent Native Git edition"]);
      const commit = (await git(repoDir, ["rev-parse", "HEAD"])).trim();
      const next: EditionState = {
        active: editions.preview,
        previous: editions.active,
        preview: null,
        previewDigest: null,
        commits: { ...editions.commits, [editions.preview]: commit },
      };
      await writeEditions(next);
      await dropUnusedEditions(next);
    });
  }

  /** Drops unsaved edits and any preview, back to the last saved edition (or the reviewed patches). */
  async function discard(): Promise<void> {
    return serialize(async () => {
      const editions = await readEditions();
      if (await checkoutReady()) {
        await git(repoDir, ["reset", "-q", "--hard", "HEAD"]);
        await git(repoDir, ["clean", "-q", "-fd"]);
      }
      const next = { ...editions, preview: null, previewDigest: null };
      await writeEditions(next);
      await dropUnusedEditions(next);
    });
  }

  /** Returns to the edition before the active one, or to the Store build when none is left. */
  async function rollback(): Promise<void> {
    return serialize(async () => {
      const editions = await readEditions();
      if (editions.preview !== null) {
        throw new Error("Keep or discard your preview before rolling back.");
      }
      const target = editions.previous;
      const ready = await checkoutReady();
      let commit: string | undefined;
      if (ready) {
        const dirty = (
          await git(repoDir, ["status", "--porcelain", "--untracked-files=all"])
        ).trim();
        if (dirty) {
          throw new Error("Discard or save your unsaved source changes before rolling back.");
        }
        commit = target ? editions.commits[target] : BASE_TAG;
        if (!commit) {
          throw new Error("The previous edition's source commit is missing.");
        }
        await git(repoDir, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
      }
      const next: EditionState = {
        active: target,
        previous: null,
        preview: null,
        previewDigest: null,
        commits: editions.commits,
      };
      await writeEditions(next);
      if (ready && commit) {
        try {
          await git(repoDir, ["reset", "-q", "--hard", commit]);
          await git(repoDir, ["clean", "-q", "-fd"]);
        } catch (error) {
          await writeEditions(editions).catch(() => {});
          throw error;
        }
      }
      await dropUnusedEditions(next);
    });
  }

  async function editionAt(id: string | null): Promise<GitDesktopEdition | null> {
    if (!id) return null;
    const appPath = NodePath.join(editionsDir, id, productApp);
    return (await isFile(NodePath.join(appPath, "Contents", "MacOS", spec.productName)))
      ? { appPath }
      : null;
  }

  return {
    plan,
    prepare,
    status,
    diff,
    setMod,
    preview,
    save,
    discard,
    rollback,
    /** The kept edition, for Launch. */
    edition: async () => editionAt((await readEditions()).active),
    /** The built-but-unsaved edition, for a trial launch before Keep. */
    previewEdition: async () => editionAt((await readEditions()).preview),
  };
}

export type GitDesktopSource = ReturnType<typeof createGitDesktopSource>;
