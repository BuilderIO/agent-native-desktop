// oxlint-disable effecttsgo/node-builtin-import -- Native editions are macOS app bundles on disk.
import * as NodeCrypto from "node:crypto";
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

const digestOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

export function createNativeEditions(options: {
  base: string;
  editionsDir: string;
  statePath: string;
  product: string;
  executable?: string;
  commitMessage: string;
  runtimeReady?: () => Promise<boolean>;
  checkoutReady: () => Promise<boolean>;
  diff: () => Promise<string>;
  git: (args: readonly string[]) => Promise<string>;
}) {
  async function readEditions(): Promise<EditionState> {
    try {
      const parsed = JSON.parse(
        await NodeFSP.readFile(options.statePath, "utf8"),
      ) as Partial<EditionState>;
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
    await NodeFSP.mkdir(options.base, { recursive: true, mode: 0o700 });
    const temp = NodePath.join(options.base, `.editions-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, options.statePath);
  }

  async function dropUnusedEditions(editions: EditionState) {
    const keep = new Set([editions.active, editions.previous, editions.preview].filter(Boolean));
    const entries = await NodeFSP.readdir(options.editionsDir).catch(() => [] as string[]);
    await Promise.all(
      entries
        .filter((entry) => !keep.has(entry))
        .map((entry) =>
          NodeFSP.rm(NodePath.join(options.editionsDir, entry), { recursive: true, force: true }),
        ),
    );
  }

  async function statusPorcelain() {
    return (
      await options.git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"])
    ).trim();
  }

  async function save(): Promise<void> {
    const editions = await readEditions();
    if (!editions.preview) throw new Error("Build a preview before saving.");
    if (digestOf(await options.diff()) !== editions.previewDigest) {
      throw new Error("The changes moved after the preview. Build the preview again.");
    }
    await options.git(["add", "-A"]);
    await options.git(["commit", "-q", "--allow-empty", "-m", options.commitMessage]);
    const commit = (await options.git(["rev-parse", "HEAD"])).trim();
    const next: EditionState = {
      active: editions.preview,
      previous: editions.active,
      preview: null,
      previewDigest: null,
      commits: { ...editions.commits, [editions.preview]: commit },
    };
    await writeEditions(next);
    await dropUnusedEditions(next);
  }

  async function discard(reviewedPatch?: string): Promise<void> {
    const editions = await readEditions();
    if (await options.checkoutReady()) {
      if (reviewedPatch !== undefined && (await options.diff()) !== reviewedPatch) {
        throw new Error("The changes moved after review. Review them again before discarding.");
      }
      const porcelain = await statusPorcelain();
      if (porcelain) {
        const lines = porcelain.split("\n");
        const hasTracked = lines.some((line) => !line.startsWith("?? "));
        if (hasTracked) await options.git(["reset", "-q", "--hard", "HEAD"]);
        const remaining = hasTracked ? await statusPorcelain() : porcelain;
        if (remaining && remaining.split("\n").some((line) => line.startsWith("?? "))) {
          await options.git(["clean", "-q", "-fd"]);
        }
      }
    } else if (reviewedPatch !== undefined && reviewedPatch !== "") {
      throw new Error("The changes moved after review. Review them again before discarding.");
    }
    if (editions.preview !== null || editions.previewDigest !== null) {
      const next: EditionState = { ...editions, preview: null, previewDigest: null };
      await writeEditions(next);
      await dropUnusedEditions(next);
    }
  }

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

  async function rollback(): Promise<void> {
    const editions = await readEditions();
    if (editions.preview !== null) {
      throw new Error("Keep or discard your preview before rolling back.");
    }
    const { git } = options;
    const target = editions.previous;
    let commit: string | undefined;
    if (await options.checkoutReady()) {
      if (await statusPorcelain()) {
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
    await dropUnusedEditions(next);
  }

  return { readEditions, writeEditions, dropUnusedEditions, save, discard, targetReady, rollback };
}
