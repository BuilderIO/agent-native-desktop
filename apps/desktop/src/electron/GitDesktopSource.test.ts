// @effect-diagnostics nodeBuiltinImport:off -- Unit tests run real Git on temp repositories with fake build tools.
import {
  githubDesktopSource,
  type GithubDesktopSourceSpec,
} from "@agent-native/shell/githubDesktopSource";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { readVerifiedPatches } from "./GitDesktopApp.ts";
import {
  createGitDesktopSource,
  patchPaths,
  type GitDesktopSourceExec,
} from "./GitDesktopSource.ts";
import { checkNativeDiscard, checkNativeRollback } from "./NativeRollback.testHelpers.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cleanupDirs: string[] = [];
const UI = "app/src/ui";
const MOD_FILE = `${UI}/review.tsx`;
const modsDir = NodePath.resolve(
  import.meta.dirname,
  "../../../../agent-native/mods/github-desktop",
);

async function temp() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "git-desktop-source-test-"));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanupDirs.length) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

const gitIn = (cwd: string, ...args: string[]) =>
  execFile("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });

const sha = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const newFilePatch = (file: string, line: string) =>
  [
    `diff --git a/${file} b/${file}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${file}`,
    "@@ -0,0 +1 @@",
    `+${line}`,
    "",
  ].join("\n");

/** A local repository standing in for upstream, with a base patch and an optional mod. */
async function upstream() {
  const root = await temp();
  const repo = NodePath.join(root, "upstream");
  await NodeFSP.mkdir(NodePath.join(repo, UI), { recursive: true });
  await gitIn(repo, "init", "-q");
  await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'stock';\n");
  await NodeFSP.writeFile(NodePath.join(repo, "package.json"), '{"name":"fixture"}\n');
  await NodeFSP.writeFile(NodePath.join(repo, "package-lock.json"), '{"lockfileVersion":3}\n');
  await NodeFSP.writeFile(NodePath.join(repo, ".gitignore"), "node_modules/\ndist/\n");
  await gitIn(repo, "add", "-A");
  await gitIn(repo, "commit", "-q", "-m", "upstream");
  const commit = (await gitIn(repo, "rev-parse", "HEAD")).stdout.trim();
  const patches = NodePath.join(root, "patches");
  await NodeFSP.mkdir(patches);
  const base = newFilePatch(`${UI}/bridge.tsx`, "export const bridge = 'reviewed';");
  const mod = newFilePatch(MOD_FILE, "export const review = 'progress';");
  await NodeFSP.writeFile(NodePath.join(patches, "001-bridge.patch"), base);
  await NodeFSP.mkdir(NodePath.join(patches, "review-progress"));
  await NodeFSP.writeFile(NodePath.join(patches, "review-progress/changes.patch"), mod);
  const spec: GithubDesktopSourceSpec = {
    ...githubDesktopSource,
    upstream: repo,
    revision: commit,
    patches: [{ name: "001-bridge.patch", sha256: sha(base) }],
    optionalPatches: [
      {
        id: "review-progress",
        name: "review-progress/changes.patch",
        title: "Review progress",
        description: "Fixture mod",
        sha256: sha(mod),
      },
    ],
    // The mod's file lives under app/src/ui here, but the real one also reaches outside the roots.
    editableRoots: ["app/src/ui/"],
  };
  return { repo, commit, patches, spec };
}

async function fixture() {
  const up = await upstream();
  const base = NodePath.join(await temp(), "source");
  const nodeDir = NodePath.join(base, "..", "node");
  await NodeFSP.mkdir(nodeDir, { recursive: true });
  const installs: string[] = [];
  const builds: string[] = [];
  const exec: GitDesktopSourceExec = {
    run: async (file, args, options) => {
      if (NodePath.basename(file) === "npm") {
        if (args[0] === "ci") {
          installs.push(options.cwd);
          await NodeFSP.mkdir(NodePath.join(options.cwd, "node_modules"), { recursive: true });
          return { stdout: "", stderr: "" };
        }
        builds.push(args.join(" "));
        const app = NodePath.join(
          options.cwd,
          "dist",
          `${up.spec.productName}-darwin-arm64`,
          `${up.spec.productName}.app`,
        );
        await NodeFSP.mkdir(NodePath.join(app, "Contents", "MacOS"), { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(app, "Contents", "MacOS", up.spec.productName),
          `build ${builds.length}`,
          { mode: 0o755 },
        );
        return { stdout: "", stderr: "" };
      }
      // macOS-only tools are simulated so the suite also runs on Linux CI.
      if (file === "/usr/bin/ditto") {
        await NodeFSP.cp(args[0]!, args[1]!, { recursive: true });
        return { stdout: "", stderr: "" };
      }
      return execFile(file, [...args], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
      });
    },
  };
  const source = createGitDesktopSource({
    root: base,
    findNode: async () => nodeDir,
    patchesDir: () => up.patches,
    spec: up.spec,
    git: "git",
    env: { ...process.env },
    exec,
  });
  return { base, repo: NodePath.join(base, "src"), source, installs, builds, up };
}

async function prepared() {
  const f = await fixture();
  expect(await f.source.prepare(async () => true)).toEqual({});
  return f;
}

describe("Agent Native Git source pin", () => {
  it("ships the optional patch with the hash the pin names, apart from the Store patches", async () => {
    const optional = await readVerifiedPatches(
      modsDir,
      githubDesktopSource.optionalPatches.map(({ name, sha256 }) => ({ name, sha256 })),
    );
    expect(optional.map((patch) => patch.name)).toEqual([
      "review-progress/changes.patch",
      "ask-agent/changes.patch",
      "review-since/changes.patch",
      "github-desktop-pr-checklist/changes.patch",
    ]);
    expect(githubDesktopSource.patches.map((patch) => patch.name)).toEqual([
      "002-rebrand-and-gates.patch",
    ]);
    await readVerifiedPatches(modsDir, [githubDesktopSource.agentBridge!]);
    await expect(
      readVerifiedPatches(modsDir, [{ name: optional[0]!.name, sha256: "0".repeat(64) }]),
    ).rejects.toThrow(/does not match the reviewed version/);
  });

  it("keeps the optional patch off every file the Store patches own", async () => {
    const owned = new Set<string>();
    for (const patch of await readVerifiedPatches(modsDir)) {
      for (const path of patchPaths(patch.text)) owned.add(path);
    }
    const optionalMods = await readVerifiedPatches(
      modsDir,
      githubDesktopSource.optionalPatches.map(({ name, sha256 }) => ({ name, sha256 })),
    );
    for (const mod of optionalMods) {
      const touched = patchPaths(mod.text);
      expect(touched.length, mod.name).toBeGreaterThan(0);
      expect(
        touched.filter((path) => owned.has(path)),
        mod.name,
      ).toEqual([]);
    }
  });

  it("never lets edits reach the main process, build scripts or package files", () => {
    for (const root of githubDesktopSource.editableRoots) {
      expect(root.endsWith("/")).toBe(true);
      expect(root).not.toMatch(/main-process|script|package/);
    }
    expect(githubDesktopSource.editableRoots).not.toContain("app/src/lib/agent-native/");
  });
});

describe("Agent Native Git source setup", () => {
  it("asks before fetching and stops when the person declines", async () => {
    const { source } = await fixture();
    let asked = 0;
    const result = await source.prepare(async (plan) => {
      asked += 1;
      expect(plan.checkout).toBe(true);
      return false;
    });
    expect(asked).toBe(1);
    expect(result.setupIssue).toMatch(/cancelled/);
    expect((await source.status()).prepared).toBe(false);
  });

  it("checks out the pin, applies only the Store patches and does not ask again", async () => {
    const { source, repo, up } = await prepared();
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "bridge.tsx"), "utf8")).toContain(
      "reviewed",
    );
    await expect(NodeFSP.stat(NodePath.join(repo, MOD_FILE))).rejects.toThrow();
    expect((await gitIn(repo, "rev-parse", "agent-native-upstream")).stdout.trim()).toBe(up.commit);
    expect(await source.status()).toMatchObject({
      prepared: true,
      changed: false,
      hasSaved: false,
      previewReady: false,
      mods: [{ id: "review-progress", applied: false }],
    });
    expect(await source.prepare(async () => false)).toEqual({});
  });

  it("refuses a bundled patch that is not the reviewed one and leaves nothing behind", async () => {
    const f = await fixture();
    await NodeFSP.appendFile(NodePath.join(f.up.patches, "001-bridge.patch"), "+tampered\n");
    await expect(f.source.prepare(async () => true)).rejects.toThrow(/reviewed version/);
    expect((await f.source.status()).prepared).toBe(false);
  });

  it("removes a half-made checkout when the fetched commit is not the pin", async () => {
    const f = await fixture();
    const source = createGitDesktopSource({
      root: f.base,
      findNode: async () => "/nowhere",
      patchesDir: () => f.up.patches,
      spec: { ...f.up.spec, revision: "0".repeat(40) },
      git: "git",
      env: { ...process.env },
    });
    await expect(source.prepare(async () => true)).rejects.toThrow();
    expect((await source.status()).prepared).toBe(false);
  });
});

describe("Agent Native Git reviewed mod", () => {
  it("turns on as a reviewable diff, builds, is kept and rolls back", async () => {
    const { source, repo, builds } = await prepared();
    expect(await source.diff()).toBe("");

    await source.setMod("review-progress", true);
    expect((await source.status()).mods[0]!.applied).toBe(true);
    const review = await source.diff();
    expect(review).toContain(MOD_FILE);
    expect(review).toContain("progress");

    await source.preview(review);
    expect(builds).toEqual(["run build:prod"]);
    expect((await source.status()).previewReady).toBe(true);
    expect(await source.previewEdition()).not.toBeNull();
    expect(await source.edition()).toBeNull();

    await source.save();
    const kept = await source.status();
    expect(kept).toMatchObject({ changed: false, hasSaved: true, previewReady: false });
    expect(kept.mods[0]!.applied).toBe(true);
    expect((await source.edition())?.appPath).toMatch(/Agent Native Git\.app$/);

    await source.rollback();
    const back = await source.status();
    expect(back).toMatchObject({ changed: false, hasSaved: false, canRollback: false });
    expect(back.mods[0]!.applied).toBe(false);
    await expect(NodeFSP.stat(NodePath.join(repo, MOD_FILE))).rejects.toThrow();
    expect(await source.edition()).toBeNull();
  });

  it("turns off again as a reviewable removal", async () => {
    const { source, repo } = await prepared();
    await source.setMod("review-progress", true);
    await source.preview(await source.diff());
    await source.save();

    await source.setMod("review-progress", false);
    await expect(NodeFSP.stat(NodePath.join(repo, MOD_FILE))).rejects.toThrow();
    expect(await source.diff()).toContain(`-export const review = 'progress';`);
    await source.discard();
    expect((await source.status()).mods[0]!.applied).toBe(true);
  });

  it("does nothing when asked for what is already so, and only knows reviewed mods", async () => {
    const { source } = await prepared();
    await source.setMod("review-progress", false);
    await source.setMod("review-progress", true);
    await source.setMod("review-progress", true);
    expect(await source.diff()).toContain(MOD_FILE);
    await expect(source.setMod("anything-else", true)).rejects.toThrow(/reviewed mods/);
  });

  it("explains an overlap with your own edits instead of half applying", async () => {
    const { source, repo } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, MOD_FILE), "export const mine = 1;\n");
    await expect(source.setMod("review-progress", true)).rejects.toThrow(/overlap/);
    expect(await NodeFSP.readFile(NodePath.join(repo, MOD_FILE), "utf8")).toBe(
      "export const mine = 1;\n",
    );
  });

  it("drops a preview built before the mod changed", async () => {
    const { source, repo } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'edit';\n");
    await source.preview(await source.diff());
    expect((await source.status()).previewReady).toBe(true);
    await source.setMod("review-progress", true);
    expect((await source.status()).previewReady).toBe(false);
    expect(await source.previewEdition()).toBeNull();
  });
});

describe("Agent Native Git edit, preview, keep and discard", () => {
  it("refuses edits outside the editable roots and names them", async () => {
    const { source, repo } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, "package.json"), '{"name":"changed"}\n');
    await expect(source.diff()).rejects.toThrow(/outside Agent Native Git's editable source/);
    await NodeFSP.writeFile(NodePath.join(repo, "package.json"), '{"name":"fixture"}\n');
    expect(await source.diff()).toBe("");
  });

  it("only builds the diff that was reviewed", async () => {
    const { source, repo, builds } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'one';\n");
    const reviewed = await source.diff();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'two';\n");
    await expect(source.preview(reviewed)).rejects.toThrow(/moved after review/);
    expect(builds).toHaveLength(0);
  });

  it("refuses to keep a build when the source moved after the preview", async () => {
    const { source, repo } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'one';\n");
    await source.preview(await source.diff());
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'two';\n");
    await expect(source.save()).rejects.toThrow(/moved after the preview/);
    await expect(source.edition()).resolves.toBeNull();
  });

  it("installs dependencies once and only rebuilds for later previews", async () => {
    const { source, repo, installs, builds } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'one';\n");
    await source.preview(await source.diff());
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'two';\n");
    await source.preview(await source.diff());
    expect(installs).toHaveLength(1);
    expect(builds).toHaveLength(2);
  });

  it("keeps two editions at most and rolls back one step at a time", async () => {
    const { source, repo, base } = await prepared();
    const edit = async (value: string) => {
      await NodeFSP.writeFile(
        NodePath.join(repo, UI, "home.tsx"),
        `export const home = '${value}';\n`,
      );
      await source.preview(await source.diff());
      await source.save();
    };
    await edit("one");
    await edit("two");
    await edit("three");
    const editions = await NodeFSP.readdir(NodePath.join(base, "editions"));
    expect(editions).toHaveLength(2);

    await source.rollback();
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "home.tsx"), "utf8")).toContain("two");
    expect((await source.status()).hasSaved).toBe(true);
    await source.rollback();
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "home.tsx"), "utf8")).toContain("stock");
    expect((await source.status()).hasSaved).toBe(false);
  });

  it("discards unsaved edits and the preview, back to the last kept edition", async () => {
    const { source, repo } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'one';\n");
    await source.preview(await source.diff());
    await NodeFSP.writeFile(NodePath.join(repo, UI, "new.tsx"), "export const extra = 1;\n");
    await source.discard();
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "home.tsx"), "utf8")).toContain("stock");
    await expect(NodeFSP.stat(NodePath.join(repo, UI, "new.tsx"))).rejects.toThrow();
    expect(await source.previewEdition()).toBeNull();
  });

  it("protects pending changes and refuses rollback until the previous edition is usable", async () => {
    const { source, repo, base } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'one';\n");
    await source.preview(await source.diff());
    await source.save();
    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'two';\n");
    await source.preview(await source.diff());
    await source.save();
    const activeBefore = (await source.edition())!.appPath;

    await NodeFSP.writeFile(NodePath.join(repo, UI, "home.tsx"), "export const home = 'draft';\n");
    await NodeFSP.writeFile(NodePath.join(repo, UI, "untracked.tsx"), "export const u = 1;\n");
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/unsaved source changes/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "home.tsx"), "utf8")).toContain("draft");
    expect(await NodeFSP.readFile(NodePath.join(repo, UI, "untracked.tsx"), "utf8")).toContain(
      "u = 1",
    );

    await source.preview(await source.diff());
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/preview before rolling back/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    await source.discard();

    await checkNativeDiscard(
      source,
      NodePath.join(repo, UI, "home.tsx"),
      NodePath.join(repo, UI, "extra.tsx"),
      "export const home = 'guard';\n",
      "export const extra = 1;\n",
    );
    await checkNativeRollback(
      source,
      base,
      NodePath.join(repo, UI, "home.tsx"),
      "Agent Native Git",
    );
  });
});

describe("Agent Native Git source gating", () => {
  it("runs nothing on an unsupported Mac", async () => {
    const f = await upstream();
    const calls: string[] = [];
    const source = createGitDesktopSource({
      root: NodePath.join(await temp(), "source"),
      findNode: async () => "/nowhere",
      patchesDir: () => f.patches,
      spec: f.spec,
      git: "git",
      unavailable: "Agent Native Git is available on Apple silicon Macs for now.",
      exec: {
        run: async (file, args) => {
          calls.push([file, ...args].join(" "));
          return { stdout: "", stderr: "" };
        },
      },
    });
    const refused = /Apple silicon/;
    await expect(source.prepare(async () => true)).rejects.toThrow(refused);
    await expect(source.setMod("review-progress", true)).rejects.toThrow(refused);
    await expect(source.diff()).rejects.toThrow(refused);
    await expect(source.preview("")).rejects.toThrow(refused);
    await expect(source.save()).rejects.toThrow(refused);
    await expect(source.discard()).rejects.toThrow(refused);
    await expect(source.rollback()).rejects.toThrow(refused);
    expect(calls).toEqual([]);
    expect(await source.edition()).toBeNull();
    expect((await source.status()).prepared).toBe(false);
  });
});

it.each(["ask-agent", "review-since"])(
  "shares support only while a review mod is enabled, starting with %s",
  async (first) => {
    const f = await fixture();
    const second = first === "ask-agent" ? "review-since" : "ask-agent";
    const bridge = "app/src/lib/agent-native/bridge.ts";
    const patch = await NodeFSP.readFile(NodePath.join(modsDir, "001-agent-bridge.patch"), "utf8");
    const support = patch.slice(0, patch.indexOf("diff --git", 10));
    await NodeFSP.writeFile(NodePath.join(f.up.patches, "support.patch"), support);
    const features = githubDesktopSource.optionalPatches.filter((mod) => mod.needsBridge);
    for (const mod of features) {
      await NodeFSP.mkdir(NodePath.join(f.up.patches, mod.id));
      await NodeFSP.copyFile(
        NodePath.join(modsDir, mod.name),
        NodePath.join(f.up.patches, mod.name),
      );
    }
    const source = createGitDesktopSource({
      root: f.base,
      findNode: async () => "/unused",
      git: "git",
      env: { ...process.env },
      patchesDir: () => f.up.patches,
      spec: {
        ...f.up.spec,
        agentBridge: { name: "support.patch", sha256: sha(support) },
        optionalPatches: features,
      },
    });
    await source.prepare(async () => true);
    expect((await source.status()).mods.map((mod) => mod.applied)).toEqual([false, false]);
    await source.setMod(first, true);
    expect(await source.diff()).toContain(bridge);
    await source.setMod(second, true);
    expect((await source.status()).mods.map((mod) => mod.applied)).toEqual([true, true]);
    await source.setMod(first, false);
    expect((await source.status()).mods.filter((mod) => mod.applied).map((mod) => mod.id)).toEqual([
      second,
    ]);
    await source.setMod(second, false);
    expect(await source.diff()).toBe("");
    await expect(NodeFSP.stat(NodePath.join(f.repo, bridge))).rejects.toThrow();
  },
);
