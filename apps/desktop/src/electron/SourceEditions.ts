// @effect-diagnostics nodeBuiltinImport:off -- Git index transactions, Node child processes and atomic edition publication in Electron.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { validPatch } from "./SourceModStore.ts";

const revision = "38bf07b48706076ac2138b0cb508312acc2feb15";
const source = "apps/web/src";
const maxPatch = 2 * 1024 * 1024;

interface Edition {
  id: string;
  digest: string;
}
interface State {
  saved?: Edition | undefined;
  previous?: Edition | undefined;
  preview?: Edition | undefined;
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

async function fingerprint(path: string) {
  const hash = NodeCrypto.createHash("sha256");
  async function visit(dir: string) {
    const files = await NodeFSP.readdir(dir, { withFileTypes: true });
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = NodePath.join(dir, file.name);
      if (file.isDirectory()) await visit(name);
      else if (file.isFile()) {
        hash
          .update(NodePath.relative(path, name))
          .update("\0")
          .update(NodeCrypto.hash("sha256", await NodeFSP.readFile(name)));
      } else throw new Error("A preview cannot contain links or special files.");
    }
  }
  await checkDirectory(path);
  await visit(path);
  return hash.digest("hex");
}

export function createSourceEditions(root: string) {
  const workspace = NodePath.join(root, "workspace");
  const web = NodePath.join(workspace, "apps/web");
  const home = NodePath.join(root, "home");
  const temp = NodePath.join(root, "tmp");
  const stateFile = NodePath.join(root, "editions.json");
  const vp = NodePath.join(web, "node_modules/.bin/vp");
  const dir = (edition: Edition) => NodePath.join(root, edition.id);
  const dist = (edition: Edition) => NodePath.join(dir(edition), "dist");
  const changes = (edition: Edition) => NodePath.join(dir(edition), "changes.patch");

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
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    CI: "1",
    DO_NOT_TRACK: "1",
    T3CODE_BUILT_DEV: "0",
    T3CODE_WEB_SOURCEMAP: "0",
  };

  function run(cwd: string, program: string, args: string[], input?: string, gitIndex?: string) {
    return new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        program,
        args,
        {
          cwd,
          env: gitIndex ? { ...env, GIT_INDEX_FILE: gitIndex } : env,
          timeout: 300_000,
          maxBuffer: 12 * 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error) {
            const message =
              error.code === "ENOENT"
                ? "Install Git, Node.js 26 and npm to build T3 Code."
                : (stderr.trim() || stdout.trim() || error.message).slice(-1400);
            reject(new Error(`${NodePath.basename(program)} failed. ${message}`));
          } else resolve(stdout);
        },
      );
      child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") reject(err);
      });
      child.stdin?.end(input);
    });
  }
  const git = (args: string[], input?: string) =>
    run(workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], input);
  async function read(): Promise<State> {
    if (!(await exists(stateFile))) return {};
    const state: State = JSON.parse(await NodeFSP.readFile(stateFile, "utf8"));
    for (const edition of [state.preview, state.saved, state.previous]) {
      if (
        edition !== undefined &&
        (!/^edition-[a-zA-Z0-9]{6}$/.test(edition.id) || !/^[a-f0-9]{64}$/.test(edition.digest))
      )
        throw new Error("Invalid local T3 edition.");
    }
    return state;
  }
  async function publish(next: State) {
    const old = await read();
    const stage = NodePath.join(root, NodeCrypto.randomUUID());
    await NodeFSP.writeFile(stage, JSON.stringify(next), { flag: "wx" });
    await NodeFSP.rename(stage, stateFile);
    for (const item of [old.preview, old.saved, old.previous]) {
      if (item && ![next.preview, next.saved, next.previous].some((e) => e?.id === item.id))
        await NodeFSP.rm(dir(item), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function checkWorkspace() {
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
    const outside = ["--", ".", ":(exclude)apps/web/src/**"];
    if (
      (await git(["diff", "--no-ext-diff", "--name-only", revision, ...outside])).trim() ||
      (
        await git([
          "ls-files",
          "--others",
          "--exclude=node_modules",
          "--exclude=.DS_Store",
          ...outside,
        ])
      ).trim()
    )
      throw new Error(
        "Only apps/web/src can be customized. Restore changes outside this folder before building.",
      );
  }
  async function prepare() {
    await NodeFSP.mkdir(root, { recursive: true });
    await checkDirectory(root);
    for (const path of [home, temp]) {
      await NodeFSP.mkdir(path, { recursive: true });
      await checkDirectory(path);
    }
    if (!(await exists(workspace))) {
      const stage = await NodeFSP.mkdtemp(NodePath.join(root, "fetch-"));
      try {
        await run(stage, "git", ["init", "--quiet"]);
        await run(stage, "git", [
          "fetch",
          "--quiet",
          "--no-tags",
          "--depth=1",
          "https://github.com/pingdotgg/t3code.git",
          revision,
        ]);
        await run(stage, "git", ["checkout", "--quiet", "--detach", revision]);
        await NodeFSP.rename(stage, workspace);
      } finally {
        await NodeFSP.rm(stage, { recursive: true, force: true });
      }
    }
    await checkWorkspace();
    const installed = await exists(vp);
    if (installed && !installed.isFile()) throw new Error("The build tool must be a regular file.");
    if (!installed) {
      const install = await NodeFSP.mkdtemp(NodePath.join(root, "install-"));
      try {
        await run(install, "npm", [
          "install",
          "--prefix",
          install,
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--no-package-lock",
          "pnpm@12.26.0",
        ]);
        await run(workspace, NodePath.join(install, "node_modules/.bin/pnpm"), [
          "install",
          "--frozen-lockfile",
          "--ignore-scripts",
          "--filter",
          "@t3tools/web...",
          "--filter",
          "@t3tools/monorepo",
          "--store-dir",
          NodePath.join(install, "store"),
          "--reporter=append-only",
        ]);
      } finally {
        await NodeFSP.rm(install, { recursive: true, force: true });
        await NodeFSP.rm(NodePath.join(root, "cache"), { recursive: true, force: true });
      }
    }
    return workspace;
  }

  // Use a private index to capture new files without staging anything in the editor's index.
  const index = NodePath.join(root, "draft.index");
  function indexed(args: string[], input?: string) {
    return run(workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], input, index);
  }
  async function tree() {
    return (await indexed(["write-tree"])).trim();
  }
  async function snapshot() {
    await checkWorkspace();
    await indexed(["read-tree", revision]);
    await indexed(["add", "--all", "--force", "--", source]);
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
        "Only regular web source files in apps/web/src are supported. Use a plain-text patch up to 2 MB.",
      );
    return text;
  }
  async function savedTree(saved?: Edition) {
    if (!saved) return revision;
    await indexed(["read-tree", revision]);
    const text = await NodeFSP.readFile(changes(saved), "utf8");
    if (text && !validPatch(text)) throw new Error("The stored source patch is invalid.");
    if (text) await indexed(["apply", "--cached", "--whitespace=nowarn", "-"], text);
    return tree();
  }
  async function replace(before: string, after: string) {
    const text = await patch(before, after);
    if (text) await git(["apply", "--whitespace=nowarn", "-"], text);
  }
  async function apply(input: string) {
    if (Buffer.byteLength(input) > maxPatch || !validPatch(input))
      throw new Error("Choose a plain-text Git patch for apps/web/src up to 2 MB.");
    const state = await read();
    const before = await snapshot();
    await indexed(["apply", "--cached", "--whitespace=nowarn", "-"], input);
    const after = await tree();
    if (before === after) throw new Error("The patch makes no changes.");
    await replace(before, after);
    await publish({ saved: state.saved, previous: state.previous });
  }
  async function preview(reviewedPatch?: string) {
    await prepare();
    const state = await read();
    await publish({ saved: state.saved, previous: state.previous });
    const before = await snapshot();
    if (
      reviewedPatch !== undefined &&
      reviewedPatch !== (await patch(await savedTree(state.saved), before))
    )
      throw new Error("The draft changed. Review it again before building.");
    const text = await patch(revision, before);
    const stage = await NodeFSP.mkdtemp(NodePath.join(root, "edition-"));
    const candidate = { id: NodePath.basename(stage), digest: "" };
    try {
      await NodeFSP.writeFile(changes(candidate), text);
      await run(web, vp, ["build", "--outDir", dist(candidate)]);
      if (!(await exists(NodePath.join(dist(candidate), "index.html")))?.isFile())
        throw new Error("T3 build did not produce index.html.");
      if (before !== (await snapshot()))
        throw new Error("The draft changed during the build. Preview it again.");
      candidate.digest = await fingerprint(stage);
      await publish({ ...state, preview: candidate });
      return dist(candidate);
    } catch (error) {
      await NodeFSP.rm(stage, { recursive: true, force: true });
      throw error;
    }
  }
  async function save() {
    const { preview: shown, saved } = await read();
    if (!shown) throw new Error("Preview the draft before saving.");
    if (
      (await fingerprint(dir(shown))) !== shown.digest ||
      (await patch(revision, await snapshot())) !== (await NodeFSP.readFile(changes(shown), "utf8"))
    )
      throw new Error("Draft or preview changed. Preview again before saving.");
    await publish({ saved: shown, previous: saved });
    return dist(shown);
  }
  async function rollback() {
    const { saved, previous } = await read();
    if (!saved) return;
    const before = await snapshot();
    if (before !== (await savedTree(saved)))
      throw new Error("Discard or save your draft before rolling back.");
    if (previous && (await fingerprint(dir(previous))) !== previous.digest)
      throw new Error("The previous edition has changed.");
    await replace(before, await savedTree(previous));
    await publish({ saved: previous });
    return previous ? dist(previous) : undefined;
  }
  async function discard() {
    const { saved, previous } = await read();
    await replace(await snapshot(), await savedTree(saved));
    await publish({ saved, previous });
  }
  let tail = Promise.resolve();
  function serial<A extends unknown[], T>(fn: (...args: A) => Promise<T>) {
    return (...args: A) => {
      const result = tail.then(() => fn(...args));
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
  }
  return {
    prepare: serial(prepare),
    apply: serial(apply),
    preview: serial(preview),
    save: serial(save),
    rollback: serial(rollback),
    discard: serial(discard),
    current: serial(async () => {
      const { saved } = await read();
      return saved ? dist(saved) : undefined;
    }),
    diff: serial(async () => {
      if (!(await exists(workspace))) return "";
      const draft = await snapshot();
      return patch(await savedTree((await read()).saved), draft);
    }),
    latestDiff: serial(async () => {
      const { saved } = await read();
      return saved ? NodeFSP.readFile(changes(saved), "utf8") : "";
    }),
    status: serial(async () => {
      const state = await read();
      return {
        prepared: !!(await exists(vp))?.isFile(),
        saved: !!state.saved,
        canRollback: !!state.saved,
        preview: !!state.preview,
      };
    }),
  };
}
