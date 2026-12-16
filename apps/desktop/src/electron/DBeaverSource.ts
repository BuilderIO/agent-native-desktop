// @effect-diagnostics nodeBuiltinImport:off -- DBeaver source editing runs pinned Git, JDK and Maven inside the isolated launcher profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import type { DBeaverEdition } from "./DBeaverApp.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

/** Full Community source at the commit that built the pinned release. Siblings are required by the Tycho build. */
export const DBEAVER_SOURCE = {
  version: "26.3.0",
  license: "Apache-2.0",
  repos: [
    {
      dir: "dbeaver",
      url: "https://github.com/dbeaver/dbeaver.git",
      commit: "152768e134fedc4c03c0a5c6e8181343e39a914b",
    },
    {
      dir: "dbeaver-common",
      url: "https://github.com/dbeaver/dbeaver-common.git",
      commit: "4cf28367bd8de1ef0c25ed6b7ec475a44d4ae88a",
    },
    {
      dir: "datadam-api",
      url: "https://github.com/dbeaver/datadam-api.git",
      commit: "8a4b5b59397385d1059ae366b23dfe46d68da835",
    },
  ],
  product:
    "product/community/target/products/org.jkiss.dbeaver.core.product/macosx/cocoa/aarch64/DBeaver.app",
  buildArgs: [
    "-B",
    "package",
    "-f",
    "product/aggregate/pom.xml",
    "-T1C",
    "-Pproduct-dbeaver-ce",
    "-DskipTests",
  ],
  checkoutBytes: 120_000_000,
} as const;

const jdkRelease = {
  title: "Java 25 (Temurin)",
  url: "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jdk_aarch64_mac_hotspot_25.0.5.1_2.tar.gz",
  bytes: 136_452_381,
  hash: "248353ea41be39d5d2c1c67c7ce0ae4d1668966aacd0c5308464bc1be42f677b",
} as const;

const mavenRelease = {
  title: "Apache Maven 3.9.11",
  url: "https://archive.apache.org/dist/maven/maven-3/3.9.11/binaries/apache-maven-3.9.11-bin.tar.gz",
  bytes: 9_160_848,
  hash: "4b7195b6a4f5c81af4c0212677a32ee8143643401bc6e1e8412e6b06ea82beac",
} as const;

const digestOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const BUILD_TIMEOUT_MS = 45 * 60_000;

export interface DBeaverSetupPlan {
  readonly appId: "dbeaver";
  readonly appName: "DBeaver";
  readonly tools: string[];
  readonly downloadBytes: number;
  readonly checkout: boolean;
}

export interface DBeaverSourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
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

export interface DBeaverSourceExec {
  readonly run: (
    file: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeout: number },
  ) => Promise<{ readonly stdout: string; readonly stderr: string }>;
  readonly download: (
    tool: { url: string; bytes: number; hash: string },
    dest: string,
  ) => Promise<void>;
}

const defaultExec: DBeaverSourceExec = {
  run: (file, args, options) =>
    execFileAsync(file, [...args], { ...options, maxBuffer: 64 * 1024 * 1024 }),
  download: async (tool, dest) => {
    // @effect-diagnostics-next-line globalFetch:off -- Public, SHA-pinned build tool archives independent of Electron sessions.
    const response = await fetch(tool.url, {
      credentials: "omit",
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok || !response.body)
      throw new Error(`Could not download build tool (${response.status}).`);
    let bytes = 0;
    await NodeStreamPromises.pipeline(
      response.body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.byteLength;
          if (bytes > tool.bytes + 1024) throw new Error("The build tool download is too large.");
          yield chunk;
        }
      },
      NodeFS.createWriteStream(dest, { flags: "wx", mode: 0o600 }),
    );
    const hash = NodeCrypto.createHash("sha256");
    await NodeStreamPromises.pipeline(NodeFS.createReadStream(dest), hash);
    if (hash.digest("hex") !== tool.hash) throw new Error("The build tool checksum did not match.");
  },
};

export interface DBeaverGit {
  readonly program: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface DBeaverSourceOptions {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly findGit: () => Promise<DBeaverGit | undefined>;
  readonly installGit: () => Promise<void>;
  readonly gitDownload: { readonly title: string; readonly bytes: number };
  readonly exec?: DBeaverSourceExec;
}

/** DBeaver source paths an edit may touch. Build files stay out so a rebuild never runs reviewed-looking scripts. */
export function isEditableDBeaverPath(path: string) {
  if (!path.startsWith("plugins/") || path.includes("..") || path.includes("\\")) return false;
  const name = NodePath.posix.basename(path);
  if (name === "pom.xml" || name === "build.properties" || name === ".gitignore") return false;
  return !path.split("/").includes(".mvn");
}

export function createDBeaverSource(options: DBeaverSourceOptions) {
  const exec = options.exec ?? defaultExec;
  const base = NodePath.resolve(options.root);
  const toolsDir = NodePath.join(base, "tools");
  const srcDir = NodePath.join(base, "src");
  const repoDir = NodePath.join(srcDir, "dbeaver");
  const m2Dir = NodePath.join(base, "m2");
  const editionsDir = NodePath.join(base, "editions");
  const statePath = NodePath.join(base, "editions.json");
  const jdkHome = NodePath.join(
    toolsDir,
    `jdk-${jdkRelease.hash.slice(0, 12)}`,
    "Contents",
    "Home",
  );
  const mavenBin = NodePath.join(toolsDir, `maven-${mavenRelease.hash.slice(0, 12)}`, "bin", "mvn");
  let busy: Promise<unknown> | null = null;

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

  async function git(cwd: string, args: readonly string[]) {
    const found = await options.findGit();
    if (!found) throw new Error("Set up DBeaver source editing to install Git.");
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

  async function toolsReady() {
    return (await isFile(NodePath.join(jdkHome, "bin", "java"))) && (await isFile(mavenBin));
  }

  async function checkoutReady() {
    for (const repo of DBEAVER_SOURCE.repos) {
      const dir = NodePath.join(srcDir, repo.dir);
      if (!(await isFile(NodePath.join(dir, ".git", "HEAD")))) return false;
    }
    return true;
  }

  async function plan(): Promise<DBeaverSetupPlan> {
    const [tools, checkout, hasGit] = await Promise.all([
      toolsReady(),
      checkoutReady(),
      options.findGit(),
    ]);
    const titles: string[] = [];
    let bytes = 0;
    if (!hasGit) {
      titles.push(options.gitDownload.title);
      bytes += options.gitDownload.bytes;
    }
    if (!tools) {
      titles.push(jdkRelease.title, mavenRelease.title);
      bytes += jdkRelease.bytes + mavenRelease.bytes;
    }
    if (!checkout) bytes += DBEAVER_SOURCE.checkoutBytes;
    return {
      appId: "dbeaver",
      appName: "DBeaver",
      tools: titles,
      downloadBytes: bytes,
      checkout: !checkout,
    };
  }

  async function installArchive(
    tool: typeof jdkRelease | typeof mavenRelease,
    destination: string,
  ) {
    await NodeFSP.mkdir(toolsDir, { recursive: true, mode: 0o700 });
    const stage = await NodeFSP.mkdtemp(NodePath.join(toolsDir, ".stage-"));
    try {
      const archive = NodePath.join(stage, "archive.tar.gz");
      await exec.download(tool, archive);
      const out = NodePath.join(stage, "out");
      await NodeFSP.mkdir(out);
      await exec.run("/usr/bin/tar", ["-xzf", archive, "-C", out, "--strip-components=1"], {
        cwd: stage,
        env: { PATH: "/usr/bin:/bin" },
        timeout: 120_000,
      });
      await NodeFSP.rm(destination, { recursive: true, force: true });
      await NodeFSP.rename(out, destination);
    } finally {
      await NodeFSP.rm(stage, { recursive: true, force: true });
    }
  }

  async function checkOut(repo: (typeof DBEAVER_SOURCE.repos)[number]) {
    const dir = NodePath.join(srcDir, repo.dir);
    if (await isFile(NodePath.join(dir, ".git", "HEAD"))) return;
    await NodeFSP.rm(dir, { recursive: true, force: true });
    await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
    await git(dir, ["init", "-q"]);
    await git(dir, ["remote", "add", "origin", repo.url]);
    await git(dir, ["fetch", "-q", "--depth", "1", "origin", repo.commit]);
    await git(dir, ["checkout", "-q", "--detach", "FETCH_HEAD"]);
    const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
    if (head !== repo.commit) {
      await NodeFSP.rm(dir, { recursive: true, force: true });
      throw new Error(`${repo.dir} did not match its pinned source.`);
    }
    // Every edition starts and returns to this commit; later saves are local commits on top of it.
    await git(dir, ["tag", "-f", "agent-native-base", repo.commit]);
  }

  /** Downloads missing tools and the pinned sources after the user agrees to the plan. */
  async function prepare(
    confirm: (plan: DBeaverSetupPlan) => Promise<boolean>,
  ): Promise<{ readonly setupIssue?: string }> {
    return serialize(async () => {
      const needed = await plan();
      if (!needed.tools.length && !needed.checkout) return {};
      if (!(await confirm(needed))) return { setupIssue: "DBeaver source setup was cancelled." };
      if (!(await options.findGit())) await options.installGit();
      if (!(await toolsReady())) {
        await Promise.all([
          installArchive(jdkRelease, NodePath.dirname(NodePath.dirname(jdkHome))),
          installArchive(mavenRelease, NodePath.dirname(NodePath.dirname(mavenBin))),
        ]);
      }
      await NodeFSP.mkdir(srcDir, { recursive: true, mode: 0o700 });
      for (const repo of DBEAVER_SOURCE.repos) await checkOut(repo);
      return {};
    });
  }

  async function changedFiles() {
    if (!(await checkoutReady())) return [];
    // Intent-to-add makes new files part of the diff without staging their content.
    await git(repoDir, ["add", "-A", "-N", "."]);
    return (await git(repoDir, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean);
  }

  async function status(): Promise<DBeaverSourceStatus> {
    const prepared = await checkoutReady();
    const editions = await readEditions();
    const changed = prepared ? (await changedFiles()).length > 0 : false;
    const head = prepared ? (await git(repoDir, ["rev-parse", "HEAD"])).trim() : "";
    return {
      prepared,
      workspace: repoDir,
      version: DBEAVER_SOURCE.version,
      commit: head || DBEAVER_SOURCE.repos[0].commit,
      changed,
      hasSaved: editions.active !== null,
      previewReady: editions.preview !== null,
      canRollback:
        (editions.previous !== null || editions.active !== null) &&
        !changed &&
        editions.preview === null,
      editableRoots: ["plugins/"],
    };
  }

  /** The reviewed diff. Anything outside the editable source roots is refused, not skipped. */
  async function diff(): Promise<string> {
    const files = await changedFiles();
    const blocked = files.filter((file) => !isEditableDBeaverPath(file));
    if (blocked.length)
      throw new Error(
        `These changes are outside DBeaver's editable source: ${blocked.slice(0, 5).join(", ")}`,
      );
    const patch = await git(repoDir, ["diff", "--no-color", "--binary", "HEAD"]);
    if (Buffer.byteLength(patch) > MAX_DIFF_BYTES)
      throw new Error("The changes are too large to review.");
    return patch;
  }

  async function build(): Promise<string> {
    const env: NodeJS.ProcessEnv = {
      ...options.env,
      JAVA_HOME: jdkHome,
      PATH: [NodePath.join(jdkHome, "bin"), NodePath.dirname(mavenBin), "/usr/bin", "/bin"].join(
        NodePath.delimiter,
      ),
    };
    await NodeFSP.mkdir(m2Dir, { recursive: true, mode: 0o700 });
    await exec.run(mavenBin, [...DBEAVER_SOURCE.buildArgs, `-Dmaven.repo.local=${m2Dir}`], {
      cwd: repoDir,
      env,
      timeout: BUILD_TIMEOUT_MS,
    });
    const built = NodePath.join(repoDir, DBEAVER_SOURCE.product);
    if (!(await isFile(NodePath.join(built, "Contents", "MacOS", "dbeaver")))) {
      throw new Error("The DBeaver build finished without an app.");
    }
    return built;
  }

  /** Builds the reviewed changes as a separate edition; the installed app is not touched. */
  async function preview(reviewedPatch: string): Promise<{ readonly editionId: string }> {
    return serialize(async () => {
      if (!(await toolsReady()) || !(await checkoutReady()))
        throw new Error("Set up DBeaver source editing first.");
      const current = await diff();
      if (current !== reviewedPatch)
        throw new Error("The changes moved after review. Review them again.");
      const built = await build();
      const editionId = NodeCrypto.randomUUID();
      const editions = await readEditions();
      const target = NodePath.join(editionsDir, editionId, "DBeaver.app");
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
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
      await git(repoDir, ["commit", "-q", "--allow-empty", "-m", "Saved DBeaver edition"]);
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

  /** Drops unsaved edits and any preview, back to the last saved edition (or the pinned source). */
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

  /** Returns to the edition before the active one, or to the stock release when none is left. */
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
        commit = target ? editions.commits[target] : "agent-native-base";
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

  /** The kept edition, with the Java runtime it needs, for DBeaverApp to launch. */
  async function edition(): Promise<DBeaverEdition | null> {
    const editions = await readEditions();
    if (!editions.active) return null;
    const appPath = NodePath.join(editionsDir, editions.active, "DBeaver.app");
    if (!(await isFile(NodePath.join(appPath, "Contents", "MacOS", "dbeaver")))) return null;
    const vm = NodePath.join(jdkHome, "lib", "libjli.dylib");
    return (await isFile(vm)) ? { appPath, vm } : null;
  }

  /** The built-but-unsaved edition, for a trial launch before Keep. */
  async function previewEdition(): Promise<DBeaverEdition | null> {
    const editions = await readEditions();
    if (!editions.preview) return null;
    const appPath = NodePath.join(editionsDir, editions.preview, "DBeaver.app");
    const vm = NodePath.join(jdkHome, "lib", "libjli.dylib");
    return (await isFile(NodePath.join(appPath, "Contents", "MacOS", "dbeaver"))) &&
      (await isFile(vm))
      ? { appPath, vm }
      : null;
  }

  return { plan, prepare, status, diff, preview, save, discard, rollback, edition, previewEdition };
}
