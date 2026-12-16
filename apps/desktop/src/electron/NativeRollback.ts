// @effect-diagnostics nodeBuiltinImport:off -- Native editions are macOS app bundles on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export interface EditionState {
  active: string | null;
  previous: string | null;
  preview: string | null;
  previewDigest: string | null;
  /** The commit each edition was built from. */
  commits: Record<string, string>;
}

export function createNativeRollback(options: {
  editionsDir: string;
  product: string;
  executable?: string;
  runtimeReady?: () => Promise<boolean>;
  checkoutReady: () => Promise<boolean>;
  git: (args: readonly string[]) => Promise<string>;
  writeEditions: (next: EditionState) => Promise<void>;
  dropUnusedEditions: (next: EditionState) => Promise<void>;
}) {
  async function targetReady({ active, previous }: EditionState) {
    // A null target intentionally returns to stock. A missing saved bundle must never do so.
    if (previous === null) return active !== null;
    if (previous === active || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(previous))
      return false;
    const { product, executable = product } = options;
    try {
      const root = await NodeFSP.realpath(options.editionsDir);
      const binary = NodePath.join(
        root,
        previous,
        product + ".app",
        "Contents",
        "MacOS",
        executable,
      );
      if ((await NodeFSP.realpath(binary)) !== binary) return false;
      const stat = await NodeFSP.stat(binary);
      if (!stat.isFile() || stat.size === 0) return false;
      await NodeFSP.access(binary, NodeFSP.constants.X_OK);
      return options.runtimeReady ? await options.runtimeReady() : true;
    } catch {
      return false;
    }
  }

  async function rollback(editions: EditionState) {
    if (editions.preview !== null) {
      throw new Error("Keep or discard your preview before rolling back.");
    }
    const { git, writeEditions } = options;
    const target = editions.previous;
    let commit: string | undefined;
    if (await options.checkoutReady()) {
      if (
        (
          await git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"])
        ).trim()
      ) {
        throw new Error("Discard or save your unsaved source changes before rolling back.");
      }
      commit = target ? editions.commits[target] : "agent-native-base";
      if (!commit) throw new Error("The previous edition's source commit is missing.");
      await git(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
    }
    if (!(await targetReady(editions))) {
      throw new Error(
        "The previous saved edition is missing or damaged on disk. Keep your current build or restore the missing edition from backup.",
      );
    }
    const next: EditionState = { ...editions, active: target, previous: null, previewDigest: null };
    await writeEditions(next);
    if (commit) {
      try {
        await git(["reset", "-q", "--hard", commit]);
        await git(["clean", "-q", "-fd"]);
      } catch (error) {
        await writeEditions(editions).catch(() => {});
        throw error;
      }
    }
    await options.dropUnusedEditions(next);
  }

  return { targetReady, rollback };
}
