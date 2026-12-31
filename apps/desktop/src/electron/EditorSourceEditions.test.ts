// oxlint-disable effecttsgo/node-builtin-import -- Exercise real Git checkouts, base patches, builds, save, restart, rollback and upgrade replay.
import { packageForPatch, sourcePackages } from "@agent-native/shell/sourcePackages";
import {
  drawingCapabilities,
  editorSourceById,
  nativeAppSpec,
  type EditorSourceSpec,
} from "@agent-native/shell/editorSources";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { mailCraftSourcePatch } from "./MailCraftSource.ts";
import { createCommunitySafety, patchSha } from "./CommunitySafety.ts";
import type { GetStage } from "./BackgroundGet.ts";
import { buildSlots } from "./buildSlots.ts";
import {
  type EditorSourceEditionsOptions,
  BUILD_DISK_FLOOR,
  BuildDiskSpaceError,
  buildStartBytes,
  createEditorSourceEditions,
  editorCommandDeadline,
  validEditorPatch,
} from "./EditorSourceEditions.ts";
import * as AppleTools from "./AppleTools.ts";
import * as AdaptedMods from "./AdaptedMods.ts";
import * as ReviewedTransaction from "./ReviewedTransaction.ts";
import { createReviewedInstaller } from "./ReviewedInstaller.ts";
import { reviewedFailure } from "./ReviewedFailure.ts";
import { createSourceLauncher } from "./SourceLauncher.ts";
import { sourceModRows } from "./LiveSourceMods.ts";
import { createLauncherPackages, type LauncherPackageHooks } from "./LauncherPackages.ts";
import { localModWorkActive } from "./LocalModActivity.ts";
import { preimages } from "./modPreimages.ts";
import { shouldAutoApplyUpdate } from "../updates/autoApply.ts";

// Records every temporary directory made, so a test can tell that a stopped build wrote nothing.
const madeTemps = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    mkdtemp: ((prefix: string, ...rest: never[]) => {
      madeTemps.push(prefix);
      return real.mkdtemp(prefix, ...rest);
    }) as typeof real.mkdtemp,
    mkdtempDisposable: ((prefix: string, ...rest: never[]) => {
      madeTemps.push(prefix);
      return real.mkdtempDisposable(prefix, ...rest);
    }) as typeof real.mkdtempDisposable,
  };
});

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

// A single install runs hundreds of Git commands. Resolve the real binary once so
// each index operation skips the macOS developer tools shim.
const gitBinary = execFile("git", ["--exec-path"]).then(async ({ stdout }) => {
  const binary = NodePath.join(stdout.trim(), "git");
  return (await NodeFSP.stat(binary).catch(() => undefined))?.isFile()
    ? binary
    : (await execFile("which", ["git"])).stdout.trim();
});

async function writeFixtureGit(bin: string) {
  await NodeFSP.writeFile(
    NodePath.join(bin, "git"),
    `#!/bin/sh\nexec "${await gitBinary}" "$@"\n`,
    { mode: 0o755, flag: "wx" },
  );
}

async function git(cwd: string, args: string[]) {
  const { stdout } = await execFile(await gitBinary, args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@localhost",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@localhost",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return stdout.trim();
}

async function makeFixtureRepo(dir: string, files: Record<string, string>) {
  await NodeFSP.mkdir(dir, { recursive: true });
  await git(dir, ["init", "--quiet"]);
  for (const [rel, content] of Object.entries(files)) {
    const full = NodePath.join(dir, rel);
    await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
    await NodeFSP.writeFile(full, content);
  }
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "--quiet", "-m", "initial"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

async function makeFakeTools(binDir: string, sysroot: string) {
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  // Direct sysroot binaries delegate to the PATH fakes below, mirroring a real toolchain
  // sysroot whose bin/rustc and bin/cargo are the binaries builds actually run.
  await NodeFSP.mkdir(NodePath.join(sysroot, "bin"), { recursive: true });
  for (const name of ["rustc", "cargo"]) {
    await NodeFSP.writeFile(
      NodePath.join(sysroot, "bin", name),
      `#!/bin/sh\nexec "${NodePath.join(binDir, name)}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(binDir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await writeExe(
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.101.0 (test)"; fi`,
  );
  await writeExe("cargo", `echo "cargo 1.101.0 (test)"`);
  await writeExe("trunk", `echo "trunk 0.22.2"`);
  await writeExe("wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  return [binDir, NodePath.dirname(await gitBinary)].join(NodePath.delimiter);
}

type BuildCommand = NonNullable<
  NonNullable<Parameters<typeof createEditorSourceEditions>[1]>["buildCommand"]
>;

function renderPreimages(patches: string[], extra: Record<string, string>) {
  const files: Record<string, string> = { ...extra };
  for (const [file, lines] of preimages(patches)) {
    files[file] = Array.from(lines, (line, index) => line ?? `// gap ${index}`).join("\n") + "\n";
  }
  return files;
}

async function createTestHarness(
  basePath: string,
  earlierFooter = "Default",
  patches: string[] = [],
  community?: EditorSourceEditionsOptions["community"],
) {
  const upstreamDir = NodePath.join(basePath, "upstream");
  const fontsDir = NodePath.join(basePath, "fonts");
  const patchesDir = NodePath.join(basePath, "patches");
  const binDir = NodePath.join(basePath, "bin");
  const sysroot = NodePath.join(basePath, "sysroot");
  const storeRoot = NodePath.join(basePath, "store");
  const toolPath = await makeFakeTools(binDir, sysroot);

  const rev1 = await makeFixtureRepo(
    upstreamDir,
    renderPreimages(patches, {
      "Cargo.toml": "[workspace]\n",
      "enterprise/LICENSE": "another license\n",
      "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
      "apps/figcraft-web/src/web.rs": `pub const TITLE: &str = "Stock";\n`,
      "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
    }),
  );
  const fontsRev = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });

  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(patchesDir, "001-native.patch"),
    [
      "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
      "--- a/crates/ui-egui/src/menus.rs",
      "+++ b/crates/ui-egui/src/menus.rs",
      "@@ -1,2 +1,2 @@",
      `-pub const MENU: &str = "Copy";`,
      `+pub const MENU: &str = "Edit copy in PhotoCraft";`,
      ` pub const FOOTER: &str = "Default";`,
      "",
    ].join("\n"),
  );

  const optionalPatch = [
    "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
    "--- a/crates/ui-egui/src/menus.rs",
    "+++ b/crates/ui-egui/src/menus.rs",
    "@@ -1,2 +1,2 @@",
    ' pub const MENU: &str = "Edit copy in PhotoCraft";',
    '-pub const FOOTER: &str = "Default";',
    '+pub const FOOTER: &str = "Custom V1";',
    "",
  ].join("\n");
  await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"));
  const earlierPatch = optionalPatch
    .replace("Default", earlierFooter)
    .replace("Custom V1", "Custom V0");
  const earlier = NodeCrypto.hash("sha256", earlierPatch);
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", earlier + ".patch"), earlierPatch);
  const reviewedFile = NodePath.join(patchesDir, "reviewed", rev1 + ".patch");
  await NodeFSP.writeFile(reviewedFile, optionalPatch);
  const other = [
    "diff --git a/apps/figcraft-web/src/web.rs b/apps/figcraft-web/src/web.rs",
    "--- a/apps/figcraft-web/src/web.rs",
    "+++ b/apps/figcraft-web/src/web.rs",
    "@@ -1 +1 @@",
    '-pub const TITLE: &str = "Stock";',
    '+pub const TITLE: &str = "Other";',
    "",
  ].join("\n");
  const extra = NodeCrypto.hash("sha256", other);
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", extra + ".patch"), other);
  let currentSource = upstreamDir;
  let currentRev = rev1;
  let currentVersion = "0.20.0";
  const additions: Array<{
    name: string;
    description: string;
    sha256: string;
    previousPatchIds?: readonly string[];
  }> = [{ name: "Title", description: "Change title", sha256: extra }];
  let sparseRules: readonly string[] | undefined;
  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === "figcraft"
      ? {
          kind: "rust-trunk",
          id: "figcraft",
          name: "FigCraft",
          source: currentSource,
          ...(sparseRules && { sparseRules }),
          version: currentVersion,
          revision: currentRev,
          reviewedPatchSha256: NodeCrypto.hash("sha256", optionalPatch),
          previousReviewedPatchSha256: [earlier],
          additionalReviewedPatches: additions,
          webDir: "apps/figcraft-web",
          cargoBin: "figcraft-web",
          cargoProfile: "web-release",
          wasmBindgen: "0.2.129" as const,
          minRustMinor: 95,
          fontsSource: fontsDir,
          fontsRevision: fontsRev,
          canvasId: "figcraft_canvas",
          editableRoots: ["apps/figcraft-web/", "crates/"],
        }
      : undefined;

  const buildCommand = async ({ workspace, distDir }: { workspace: string; distDir: string }) => {
    await NodeFSP.mkdir(distDir, { recursive: true });
    const html = await NodeFSP.readFile(
      NodePath.join(workspace, "apps/figcraft-web/index.html"),
      "utf8",
    );
    const menus = await NodeFSP.readFile(
      NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "index.html"), html);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), menus);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  };

  return {
    upstreamDir,
    buildCommand,
    reviewedFile,
    earlierPatch,
    async add(name: string, patch: string, previousPatches: readonly string[] = []) {
      const sha256 = NodeCrypto.hash("sha256", patch);
      const previousPatchIds: string[] = [];
      for (const prev of previousPatches) {
        const prevSha = NodeCrypto.hash("sha256", prev);
        previousPatchIds.push(prevSha);
        await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", prevSha + ".patch"), prev);
      }
      additions.push({
        name,
        description: name,
        sha256,
        ...(previousPatchIds.length > 0 ? { previousPatchIds } : {}),
      });
      await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", sha256 + ".patch"), patch);
      return sha256;
    },
    revision: () => currentRev,
    extra,
    leaveOut(rules: readonly string[]) {
      sparseRules = rules;
    },
    setRelease(rev: string, version: string, source = upstreamDir) {
      currentSource = source;
      currentRev = rev;
      currentVersion = version;
    },
    makeManager(
      customBuild: BuildCommand | null = buildCommand,
      profile = storeRoot,
      onStage?: (app: string, stage: GetStage | null, startedAt: number) => void,
      bundledStock?: (
        id: string,
      ) => { dir: string; verifyAsset?: (name: string, data: Uint8Array) => boolean } | undefined,
      disk?: { freeBytes: () => Promise<number>; diskPollMs: number; autoInstall?: boolean },
      livePatch?: (spec: EditorSourceSpec, digest: string) => Promise<string | undefined>,
    ) {
      return createEditorSourceEditions(profile, {
        ...(community && { community }),
        ...(onStage && { onStage }),
        ...(bundledStock && { bundledStock }),
        // Cold Rust builds ask for 10 GiB. Tests never depend on the runner's disk.
        freeBytes: async () => 64 * 1024 ** 3,
        ...disk,
        ...(livePatch && { livePatch }),
        resolveSpec,
        basePatchesDir: (id) => (id === "figcraft" ? patchesDir : undefined),
        env: { PATH: toolPath },
        ...(customBuild && { buildCommand: customBuild }),
      });
    },
  };
}

it("never writes the folders a sparse source leaves out, including for View original", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  harness.leaveOut(["/*", "!/enterprise/"]);
  const leftOutWritten: boolean[] = [];
  const mgr = harness.makeManager(async (input) => {
    const found = await NodeFSP.stat(NodePath.join(input.workspace, "enterprise")).catch(
      () => null,
    );
    leftOutWritten.push(found !== null);
    await harness.buildCommand(input);
  });
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  await NodeFSP.writeFile(
    NodePath.join(workspace, "apps/figcraft-web/src/web.rs"),
    `pub const TITLE: &str = "Mine";\n`,
  );
  await mgr.preview("figcraft", await mgr.diff("figcraft"));
  await mgr.save("figcraft");
  const before = leftOutWritten.length;
  await mgr.ensureOriginal("figcraft");
  expect(leftOutWritten.length).toBe(before + 1);
  expect(leftOutWritten).not.toContain(true);
});

it("refuses a mod edit to any file AFFiNE's install rewrites", () => {
  const spec = editorSourceById("affine")!;
  const edit = (file: string) =>
    `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`;
  expect(validEditorPatch(spec, edit("packages/frontend/core/src/index.ts"))).toBe(true);
  for (const file of [
    "tsconfig.json",
    "tools/revert-update/tsconfig.json",
    "tools/utils/src/workspace.gen.ts",
  ]) {
    expect(validEditorPatch(spec, edit(file)), file).toBe(false);
  }
});

it("validates allowed editor paths and rejects build scripts or Cargo manifests", () => {
  const spec: EditorSourceSpec = {
    kind: "rust-trunk",
    id: "figcraft",
    name: "FigCraft",
    source: "https://example.invalid/figcraft",
    version: "0.20.0",
    revision: "a".repeat(40),
    webDir: "apps/figcraft-web",
    cargoBin: "figcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129" as const,
    minRustMinor: 95,
    fontsSource: "https://example.invalid/fonts",
    fontsRevision: "b".repeat(40),
    canvasId: "figcraft_canvas",
    editableRoots: ["apps/figcraft-web/", "crates/"],
  };
  const good = [
    "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
    "--- a/crates/ui-egui/src/menus.rs",
    "+++ b/crates/ui-egui/src/menus.rs",
    "@@ -1 +1 @@",
    `-let label = "Old";`,
    `+let label = "New";`,
    "",
  ].join("\n");
  expect(validEditorPatch(spec, good)).toBe(true);
  const context = good.replace("@@ -1 +1 @@", "@@ -1,2 +1,2 @@");
  expect(validEditorPatch(spec, context + "\n")).toBe(true);
  expect(validEditorPatch(spec, context + " \n")).toBe(true);
  expect(validEditorPatch(spec, context)).toBe(false);
  expect(validEditorPatch(spec, good + "\n")).toBe(false);

  for (const badPath of [
    "Cargo.toml",
    "crates/ui-egui/build.rs",
    "apps/figcraft-web/Trunk.toml",
    "scripts/release.sh",
  ]) {
    const bad = [
      `diff --git a/${badPath} b/${badPath}`,
      `--- a/${badPath}`,
      `+++ b/${badPath}`,
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    expect(validEditorPatch(spec, bad)).toBe(false);
  }
});

it("reports the first download to the Store and clears it when setup ends", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const stages = vi.fn();
  const mgr = harness.makeManager(harness.buildCommand, undefined, stages);
  await mgr.ensureTools("figcraft", async () => true);
  await mgr.prepare("figcraft");
  const reported = stages.mock.calls.map(([app, stage]) => [app, stage]);
  expect(reported[0]).toEqual(["figcraft", "downloading"]);
  expect(reported.at(-1)).toEqual(["figcraft", null]);
  expect(reported.filter(([, stage]) => stage === null)).toHaveLength(1);
  const startedAt = new Set(stages.mock.calls.map(([, , at]) => at));
  expect(startedAt.size).toBe(1);
  stages.mockClear();
  await mgr.prepare("figcraft");
  expect(stages).not.toHaveBeenCalled();
});

it("reports a reviewed apply build to the Store like a first build, then clears it", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const stages = vi.fn();
  const mgr = harness.makeManager(harness.buildCommand, undefined, stages);
  await mgr.ensureTools("figcraft", async () => true);
  await mgr.prepare("figcraft");
  stages.mockClear();
  await mgr.preview("figcraft", await mgr.stageReviewed("figcraft"));
  const reported = stages.mock.calls.map(([app, stage]) => [app, stage]);
  expect(reported[0]).toEqual(["figcraft", "downloading"]);
  expect(reported.at(-1)).toEqual(["figcraft", null]);
  expect(reported.filter(([, stage]) => stage === null)).toHaveLength(1);
});

it("leaves a dirty draft intact and rejects changed bundled source", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const mgr = harness.makeManager();
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  const path = NodePath.join(workspace, "apps/figcraft-web/src/web.rs");
  await NodeFSP.writeFile(path, "user edit");
  await expect(mgr.stageReviewed("figcraft")).rejects.toThrow("Discard or keep");
  expect(await NodeFSP.readFile(path, "utf8")).toBe("user edit");
  await mgr.discard("figcraft", await mgr.diff("figcraft"));
  await NodeFSP.appendFile(harness.reviewedFile, "tampered");
  expect(await mgr.reviewedIds()).toEqual([]);
  expect((await mgr.status("figcraft")).hasReviewedPatch).toBeFalsy();
  await expect(mgr.stageReviewed("figcraft")).rejects.toThrow("stock edition");
  expect(await mgr.diff("figcraft")).toBe("");
});

it("supports base patches, reviewed edits, preview, keep, cold restart, discard and rollback to stock", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const mgr = harness.makeManager();
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");

  await expect(mgr.diff("figcraft", workspace + "-stale")).rejects.toThrow("workspace unavailable");
  expect(await mgr.diff("figcraft", workspace)).toBe("");
  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Edit copy in PhotoCraft");
  expect(await mgr.diff("figcraft")).toBe("");

  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n# bad\n");
  await expect(mgr.diff("figcraft")).rejects.toThrow("Cargo.toml");
  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n");

  expect((await mgr.status("figcraft")).hasReviewedPatch).toBe(true);
  const diff1 = await mgr.stageReviewed("figcraft");
  expect(await mgr.diff("figcraft", workspace)).toBe(diff1);
  expect(diff1).toContain("Custom V1");
  expect(diff1).not.toContain("Copy");

  const previewed = await mgr.preview("figcraft", diff1);
  expect((await mgr.status("figcraft")).previewing).toBe(true);
  const activePreview = await mgr.activeDist("figcraft");
  expect(activePreview?.preview).toBe(true);
  expect(activePreview?.dir).toBe(previewed.distDir);

  await mgr.save("figcraft");
  const relaunched = harness.makeManager();
  expect((await relaunched.status("figcraft")).hasReviewedPatch).toBeFalsy();
  await expect(relaunched.stageReviewed("figcraft")).rejects.toThrow("stock edition");
  const afterRelaunch = await relaunched.activeDist("figcraft");
  expect(afterRelaunch?.preview).toBe(false);
  expect(
    await NodeFSP.readFile(NodePath.join(afterRelaunch!.dir, "figcraft-web.js"), "utf8"),
  ).toContain("Custom V1");

  await NodeFSP.writeFile(
    menusPath,
    `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Discarded";\n`,
  );
  await relaunched.discard("figcraft", await relaunched.diff("figcraft"));
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Custom V1");

  await relaunched.rollback("figcraft");
  expect((await relaunched.status("figcraft")).saved).toBe(false);
  expect(await relaunched.activeDist("figcraft")).toBeUndefined();
});

async function keptEditionOnOldNativePatch(root: string) {
  const harness = await createTestHarness(root);
  let builds = 0;
  let failBuilds = false;
  const build: typeof harness.buildCommand = async (input) => {
    builds++;
    if (failBuilds) throw new Error("build failed");
    await harness.buildCommand(input);
  };
  const store = NodePath.join(root, "store");
  const mgr = harness.makeManager(build, store);
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  await NodeFSP.writeFile(
    NodePath.join(workspace, "apps/figcraft-web/src/web.rs"),
    `pub const TITLE: &str = "Mine";\n`,
  );
  await mgr.preview("figcraft", await mgr.diff("figcraft"));
  await mgr.save("figcraft");
  expect(await mgr.nativeBaseChanged("figcraft")).toBe(false);
  // The next Desktop release ships a changed native patch for the same FigCraft version.
  const nativePatch = NodePath.join(root, "patches/001-native.patch");
  const text = await NodeFSP.readFile(nativePatch, "utf8");
  await NodeFSP.writeFile(nativePatch, text.replace("Edit copy in PhotoCraft", "Edit copy v2"));
  const shown = async (manager = mgr) => {
    const active = await manager.activeDist("figcraft");
    return {
      dir: active!.dir,
      js: await NodeFSP.readFile(NodePath.join(active!.dir, "figcraft-web.js"), "utf8"),
      title: await NodeFSP.readFile(
        NodePath.join(NodePath.dirname(active!.dir), "changes.patch"),
        "utf8",
      ),
    };
  };
  return {
    relaunch: () => harness.makeManager(build, store),
    builds: () => builds,
    failBuilds: (fail = true) => {
      failBuilds = fail;
    },
    shown,
    state: () => NodeFSP.readFile(NodePath.join(store, "figcraft/editions.json"), "utf8"),
  };
}

it("rebuilds a kept edition made on an older native patch and keeps the user's edits", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const kept = await keptEditionOnOldNativePatch(tmp.path);
  const upgraded = kept.relaunch();
  expect(await upgraded.nativeBaseChanged("figcraft")).toBe(true);
  expect((await upgraded.status("figcraft")).updatePending).toBe(true);
  expect((await kept.shown(upgraded)).js).not.toContain("Edit copy v2");

  await upgraded.upgrade("figcraft", true);
  const priorIndex = NodePath.join(tmp.path, "store/figcraft/workspace/.git/draft.index");
  await NodeFSP.writeFile(priorIndex, "preserve prior index");
  const refreshed = await kept.shown(upgraded);
  expect(refreshed.js).toContain("Edit copy v2");
  expect(refreshed.title).toContain(`+pub const TITLE: &str = "Mine";`);
  const status = await upgraded.status("figcraft");
  expect(status.updatePending).toBeUndefined();
  expect(status.canRollback).toBe(true);
  expect(await NodeFSP.readFile(priorIndex, "utf8")).toBe("preserve prior index");

  // Later launches find the edition current and build nothing.
  const built = kept.builds();
  const later = kept.relaunch();
  expect(await later.nativeBaseChanged("figcraft")).toBe(false);
  await later.upgrade("figcraft", true);
  expect(kept.builds()).toBe(built);
  expect((await kept.shown(later)).js).toContain("Edit copy v2");
});

it("keeps the last good edition serving when the native patch refresh fails", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const kept = await keptEditionOnOldNativePatch(tmp.path);
  const upgraded = kept.relaunch();
  const before = { shown: await kept.shown(upgraded), state: await kept.state() };
  kept.failBuilds();
  await expect(upgraded.upgrade("figcraft", true)).rejects.toThrow("build failed");
  expect(await kept.shown(upgraded)).toEqual(before.shown);
  expect(await kept.state()).toBe(before.state);
  // Mods still offers the update, and the next launch tries again.
  expect(await upgraded.nativeBaseChanged("figcraft")).toBe(true);
});

it("builds the original once more, on the new native patch, after the kept edition updates", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const kept = await keptEditionOnOldNativePatch(tmp.path);
  const mgr = kept.relaunch();
  const original = async () => {
    await mgr.viewOriginal("figcraft", true);
    const shown = await kept.shown(mgr);
    await mgr.viewOriginal("figcraft", false);
    return shown.js;
  };
  // An original built before the update matches the edition then serving.
  await mgr.ensureOriginal("figcraft");
  expect(await original()).toContain("Edit copy in PhotoCraft");

  await mgr.upgrade("figcraft", true);
  const built = kept.builds();
  expect((await mgr.status("figcraft")).canViewOriginal).toBe(true);
  await mgr.ensureOriginal("figcraft");
  await mgr.ensureOriginal("figcraft");
  expect(kept.builds()).toBe(built + 1);
  const rebuilt = await original();
  expect(rebuilt).toContain("Edit copy v2");
  expect(rebuilt).not.toContain("Mine");
  expect((await kept.shown(mgr)).title).toContain(`+pub const TITLE: &str = "Mine";`);
});

it("keeps the original available when the native patch update fails", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const kept = await keptEditionOnOldNativePatch(tmp.path);
  const mgr = kept.relaunch();
  const serving = await kept.shown(mgr);
  kept.failBuilds();
  await expect(mgr.upgrade("figcraft", true)).rejects.toThrow("build failed");
  kept.failBuilds(false);
  await mgr.ensureOriginal("figcraft");
  // A switch whose open views changed while it waited keeps the version shown.
  const skip = () => {};
  expect(await mgr.viewOriginal("figcraft", true, skip)).not.toMatchObject({
    viewingOriginal: true,
  });
  expect(await kept.shown(mgr)).toEqual(serving);
  expect(await mgr.viewOriginal("figcraft", true)).toMatchObject({ viewingOriginal: true });
  expect((await kept.shown(mgr)).js).toContain("Edit copy in PhotoCraft");
  expect(await mgr.viewOriginal("figcraft", false, skip)).toMatchObject({ viewingOriginal: true });
  await mgr.viewOriginal("figcraft", false);
  expect(await kept.shown(mgr)).toEqual(serving);
});

it("compares the original with the kept version across two edits and a restart without rebuilding", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  let builds = 0;
  const counted: typeof harness.buildCommand = async (input) => {
    builds++;
    await harness.buildCommand(input);
  };
  const store = NodePath.join(tmp.path, "store");
  const mgr = harness.makeManager(counted, store);
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  const footer = (text: string) =>
    NodeFSP.writeFile(
      menusPath,
      `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "${text}";\n`,
    );
  const shown = async (manager = mgr) => {
    const active = await manager.activeDist("figcraft");
    return NodeFSP.readFile(NodePath.join(active!.dir, "figcraft-web.js"), "utf8");
  };
  const keep = async (text: string) => {
    await footer(text);
    await mgr.preview("figcraft", await mgr.diff("figcraft"));
    await mgr.save("figcraft");
  };

  // Nothing is kept yet, so there is nothing to compare.
  expect((await mgr.status("figcraft")).canViewOriginal).toBeUndefined();
  await expect(mgr.viewOriginal("figcraft", true)).rejects.toThrow("original");
  await keep("Edit one");
  // The workspace holds the edit, so the original is built once from a private checkout.
  await mgr.ensureOriginal("figcraft");
  await mgr.ensureOriginal("figcraft");
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Edit one");
  await keep("Edit two");
  expect(await shown()).toContain("Edit two");

  // A draft being previewed is neither version, so the switch waits until it is kept or discarded.
  await footer("Edit three");
  await mgr.preview("figcraft", await mgr.diff("figcraft"));
  expect((await mgr.status("figcraft")).canViewOriginal).toBeUndefined();
  await mgr.discard("figcraft", await mgr.diff("figcraft"));

  const appDir = NodePath.join(store, "figcraft");
  const snapshot = async () => ({
    state: await NodeFSP.readFile(NodePath.join(appDir, "editions.json"), "utf8"),
    files: (await NodeFSP.readdir(appDir, { recursive: true })).sort(),
  });
  const before = await snapshot();
  const built = builds;
  const cycle = async (manager: typeof mgr) => {
    for (let round = 0; round < 2; round++) {
      expect(await manager.viewOriginal("figcraft", true)).toMatchObject({
        canViewOriginal: true,
        viewingOriginal: true,
      });
      const original = await shown(manager);
      expect(original).toContain(`FOOTER: &str = "Default"`);
      expect(original).toContain("Edit copy in PhotoCraft");
      expect((await manager.viewOriginal("figcraft", false)).viewingOriginal).toBeUndefined();
      expect(await shown(manager)).toContain("Edit two");
    }
  };
  await cycle(mgr);
  await mgr.viewOriginal("figcraft", true);
  const relaunched = harness.makeManager(counted, store);
  // A restart shows the user's version again.
  expect(await relaunched.status("figcraft")).toMatchObject({ canViewOriginal: true });
  expect((await relaunched.status("figcraft")).viewingOriginal).toBeUndefined();
  expect(await shown(relaunched)).toContain("Edit two");
  await cycle(relaunched);
  expect(builds).toBe(built);
  expect(await snapshot()).toEqual(before);
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Edit two");

  // Keeping another change shows it, not the original.
  await relaunched.viewOriginal("figcraft", true);
  await footer("Edit four");
  await relaunched.preview("figcraft", await relaunched.diff("figcraft"));
  await relaunched.save("figcraft");
  expect((await relaunched.status("figcraft")).viewingOriginal).toBeUndefined();
  expect(await shown(relaunched)).toContain("Edit four");
});

it("uses the build shipped with the app as the original and never builds one", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const bundled = NodePath.join(tmp.path, "bundled");
  await NodeFSP.mkdir(bundled);
  await NodeFSP.writeFile(NodePath.join(bundled, "index.html"), "<!doctype html>shipped\n");
  const verifyAsset = () => true;
  let builds = 0;
  const mgr = harness.makeManager(
    async (input) => {
      builds++;
      await harness.buildCommand(input);
    },
    NodePath.join(tmp.path, "store"),
    undefined,
    (id) => (id === "figcraft" ? { dir: bundled, verifyAsset } : undefined),
  );
  await mgr.ensureTools("figcraft", async () => true);
  await mgr.prepare("figcraft");
  expect((await mgr.status("figcraft")).canViewOriginal).toBeUndefined();
  await mgr.preview("figcraft", await mgr.stageReviewed("figcraft"));
  await mgr.save("figcraft");
  await mgr.ensureOriginal("figcraft");
  expect(builds).toBe(1);
  await mgr.viewOriginal("figcraft", true);
  expect(await mgr.activeDist("figcraft")).toMatchObject({
    dir: bundled,
    original: true,
    preview: false,
    verifyAsset,
  });
  await mgr.viewOriginal("figcraft", false);
  expect((await mgr.activeDist("figcraft"))?.dir).not.toBe(bundled);
  expect(builds).toBe(1);
});

it("shares only the saved edition and stages an import for review in a second clean profile", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-share-"),
  );
  const harness = await createTestHarness(tmp.path);
  const sender = harness.makeManager();
  await sender.ensureTools("figcraft", async () => true);
  const senderWorkspace = await sender.prepare("figcraft");
  const menus = (workspace: string) => NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  const edit = (footer: string) =>
    `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "${footer}";\n`;

  // Nothing is shareable before the first keep, and a draft alone never is.
  expect(await sender.shareDiff("figcraft")).toBeUndefined();
  await NodeFSP.writeFile(menus(senderWorkspace), edit("Shared goal"));
  expect(await sender.shareDiff("figcraft")).toBeUndefined();
  await sender.preview("figcraft", await sender.diff("figcraft"));
  expect(await sender.shareDiff("figcraft")).toBeUndefined();
  await sender.save("figcraft");

  const shared = await sender.shareDiff("figcraft");
  expect(shared?.patch).toContain("Shared goal");
  expect(shared?.base).toBe(harness.revision());

  // A later unsaved draft never reaches the package.
  await NodeFSP.writeFile(menus(senderWorkspace), edit("Private draft"));
  const again = await sender.shareDiff("figcraft");
  expect(again).toEqual(shared);
  expect(again?.patch).not.toContain("Private draft");

  // A second, never-edited profile receives it as a draft to review, not an installed edition.
  const recipient = harness.makeManager(undefined, NodePath.join(tmp.path, "profile-b"));
  await recipient.ensureTools("figcraft", async () => true);
  const recipientWorkspace = await recipient.prepare("figcraft");
  await expect(recipient.stageImported("figcraft", shared!.patch, "0".repeat(40))).rejects.toThrow(
    "another version",
  );
  await expect(recipient.stageImported("figcraft", "not a patch", shared!.base)).rejects.toThrow(
    "not a valid",
  );
  expect(await recipient.diff("figcraft")).toBe("");
  const staged = await recipient.stageImported("figcraft", shared!.patch, shared!.base);
  expect(staged).toContain("Shared goal");
  expect(await NodeFSP.readFile(menus(recipientWorkspace), "utf8")).toContain("Shared goal");
  expect((await recipient.status("figcraft")).saved).toBe(false);
  expect(await recipient.shareDiff("figcraft")).toBeUndefined();
  expect(await recipient.activeDist("figcraft")).toBeUndefined();

  // The recipient still builds, keeps, and cold-reopens it like their own change.
  await recipient.preview("figcraft", staged);
  await recipient.save("figcraft");
  const reopened = harness.makeManager(undefined, NodePath.join(tmp.path, "profile-b"));
  const active = await reopened.activeDist("figcraft");
  expect(await NodeFSP.readFile(NodePath.join(active!.dir, "figcraft-web.js"), "utf8")).toContain(
    "Shared goal",
  );
  await expect(reopened.stageImported("figcraft", shared!.patch, shared!.base)).rejects.toThrow(
    "apply cleanly",
  );
  await expect(
    reopened.stageImported("figcraft", shared!.patch, shared!.base, {
      lineage: "author@example.test\nshared",
      supersedesKey: "0".repeat(64),
    }),
  ).rejects.toThrow("apply cleanly");
  expect(await reopened.diff("figcraft")).toBe("");
  await reopened.rollback("figcraft");
  expect((await reopened.status("figcraft")).saved).toBe(false);
  expect(await reopened.activeDist("figcraft")).toBeUndefined();
});

it.each(["team", "linked"])(
  "stages a %s change beside a kept mod and preserves independent changes after reopening",
  async (source) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "fig-import-"),
    );
    const fixture = await createTestHarness(tmp.path);
    const app = "figcraft";
    const mgr = fixture.makeManager();
    await mgr.ensureReviewed(app, async () => true);
    const cwd = await mgr.prepare(app);
    const menu = NodePath.join(cwd, "crates/ui-egui/src/menus.rs");
    const title = NodePath.join(cwd, "apps/figcraft-web/src/web.rs");
    const local = 'pub const TITLE: &str = "Mine";\n';
    const patch = (await mgr.batchPatch(app))!.text;
    const change = {
      patches: [{ id: app + ":" + NodeCrypto.hash("sha256", patch), name: "Footer", patch }],
      signal: new AbortController().signal,
    };
    if (source === "team") {
      await mgr.stageReviewed(app);
      await NodeFSP.writeFile(title, local);
      await mgr.preview(app, await mgr.diff(app));
      await mgr.save(app);
    } else {
      await mgr.applyReviewed(app, { ...change, operation: "install" });
    }
    const kept = await NodeFSP.readFile(menu, "utf8");
    const active = await mgr.activeDist(app);
    const stage = async (text: string) =>
      source === "team"
        ? (await mgr.stageTeam(app, text, fixture.revision(), { lineage: "team\nmenu" })).patch
        : mgr.stageImported(app, text, fixture.revision());
    if (source === "team") {
      await expect(stage(patch.replace("Custom V1", "Conflicting"))).rejects.toThrow(
        "apply cleanly",
      );
      expect(await mgr.diff(app)).toBe("");
      expect(await NodeFSP.readFile(menu, "utf8")).toBe(kept);
    }

    const incoming = [
      "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
      "--- a/crates/ui-egui/src/menus.rs",
      "+++ b/crates/ui-egui/src/menus.rs",
      "@@ -1,2 +1,2 @@",
      '-pub const MENU: &str = "Edit copy in PhotoCraft";',
      '+pub const MENU: &str = "Actions";',
      ' pub const FOOTER: &str = "Default";',
      "",
    ].join("\n");
    const staged = await stage(incoming);
    expect(staged).toBe(await mgr.diff(app));
    expect(staged).not.toContain("Mine");
    expect(await mgr.activeDist(app)).toEqual(active);
    const combined = kept.replace("Edit copy in PhotoCraft", "Actions");
    expect(await NodeFSP.readFile(menu, "utf8")).toBe(combined);
    await mgr.preview(app, staged);
    await mgr.save(app);

    const cold = fixture.makeManager();
    expect((await cold.batchPatch(app))?.installed).toBe(true);
    const dist = (await cold.activeDist(app))!;
    expect(await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8")).toBe(
      combined,
    );
    if (source === "team") {
      expect(await NodeFSP.readFile(title, "utf8")).toBe(local);
      await cold.rollback(app);
      expect(await NodeFSP.readFile(menu, "utf8")).toBe(kept);
    } else {
      // The person changed this file too, and its lines aren't inside a block of their own.
      await expect(
        cold.applyReviewed(app, { ...change, operation: "remove" }),
      ).rejects.toMatchObject({ unclearPlace: true });
      expect(await NodeFSP.readFile(menu, "utf8")).toBe(combined);
      expect((await cold.batchPatch(app))?.installed).toBe(true);
    }
    expect(await cold.diff(app)).toBe("");
  },
);

it("reports non-blocking mid-build status and replays saved edits onto newer upstream pins", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-up-"));
  const harness = await createTestHarness(tmp.path);
  const started = Promise.withResolvers<void>();
  const finishBuild = Promise.withResolvers<void>();
  let holdFirstBuild = true;

  const mgr = harness.makeManager(async ({ workspace, distDir }) => {
    if (holdFirstBuild) {
      holdFirstBuild = false;
      started.resolve();
      await finishBuild.promise;
    }
    await NodeFSP.mkdir(distDir, { recursive: true });
    const html = await NodeFSP.readFile(
      NodePath.join(workspace, "apps/figcraft-web/index.html"),
      "utf8",
    );
    const menus = await NodeFSP.readFile(
      NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "index.html"), html);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), menus);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  });

  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  await NodeFSP.writeFile(
    menusPath,
    `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Custom V1";\n`,
  );
  const diff1 = await mgr.diff("figcraft");

  const building = mgr.preview("figcraft", diff1);
  await started.promise;
  // Status must resolve immediately while the preview build is in flight.
  const midBuild = await mgr.status("figcraft");
  expect(midBuild.building).toBe(true);
  expect(midBuild.buildAction).toBe("preview");
  expect(midBuild.coldBuild).toBe(true);
  finishBuild.resolve();
  await building;
  await mgr.save("figcraft");

  await NodeFSP.writeFile(
    NodePath.join(harness.upstreamDir, "apps/figcraft-web/src/web.rs"),
    `pub const TITLE: &str = "Upstream 0.21";\n`,
  );
  await git(harness.upstreamDir, ["add", "."]);
  await git(harness.upstreamDir, ["commit", "--quiet", "-m", "upstream 0.21"]);
  harness.setRelease(await git(harness.upstreamDir, ["rev-parse", "HEAD"]), "0.21.0");

  expect((await mgr.status("figcraft")).updatePending).toBe(true);
  await mgr.upgrade("figcraft", false);
  expect((await mgr.status("figcraft")).updatePending).toBeUndefined();
  const upgraded = await mgr.activeDist("figcraft");
  expect(await NodeFSP.readFile(NodePath.join(upgraded!.dir, "figcraft-web.js"), "utf8")).toContain(
    "Custom V1",
  );
});

it("merges contextual saved edits across separate repos with base patches and rolls back cleanly", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-3way-"));
  const harness = await createTestHarness(tmp.path);
  const webSourceV1 = [
    "//! The browser shell.",
    "",
    "use figcraft_engine::Session;",
    "use figcraft_engine::cmd::file::FileSnapshot;",
    "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services};",
    "use wasm_bindgen::JsCast as _;",
    "",
  ].join("\n");
  const webSourceV2 = [
    "//! The browser shell.",
    "",
    "use figcraft_engine::Session;",
    "use figcraft_engine::cmd::file::FileSnapshot;",
    "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services, Theme};",
    "use wasm_bindgen::JsCast as _;",
    "",
  ].join("\n");

  const repoV1 = NodePath.join(tmp.path, "upstream-019");
  const revV1 = await makeFixtureRepo(repoV1, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": webSourceV1,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });
  const repoV2 = NodePath.join(tmp.path, "upstream-020");
  const revV2 = await makeFixtureRepo(repoV2, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": webSourceV2,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });

  harness.setRelease(revV1, "0.19.0", repoV1);
  const mgr = harness.makeManager(async ({ workspace, distDir }) => {
    await NodeFSP.mkdir(distDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(distDir, "index.html"),
      await NodeFSP.readFile(NodePath.join(workspace, "apps/figcraft-web/index.html"), "utf8"),
    );
    const web = await NodeFSP.readFile(
      NodePath.join(workspace, "apps/figcraft-web/src/web.rs"),
      "utf8",
    );
    const menus = await NodeFSP.readFile(
      NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), `${web}\n${menus}`);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  });

  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  await NodeFSP.writeFile(
    NodePath.join(workspace, "apps/figcraft-web/src/web.rs"),
    webSourceV1.replace(
      "use figcraft_engine::Session;",
      "use figcraft_engine::Session; // QA session",
    ),
  );
  const diff = await mgr.diff("figcraft");
  await mgr.preview("figcraft", diff);
  await mgr.save("figcraft");

  harness.setRelease(revV2, "0.20.0", repoV2);
  expect((await mgr.status("figcraft")).updatePending).toBe(true);
  await mgr.upgrade("figcraft", false);

  expect((await mgr.status("figcraft")).updatePending).toBeUndefined();
  const upgraded = await mgr.activeDist("figcraft");
  const upgradedJs = await NodeFSP.readFile(
    NodePath.join(upgraded!.dir, "figcraft-web.js"),
    "utf8",
  );
  expect(upgradedJs).toContain("use figcraft_engine::Session; // QA session");
  expect(upgradedJs).toContain(
    "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services, Theme};",
  );
  expect(upgradedJs).toContain("Edit copy in PhotoCraft");

  await mgr.rollback("figcraft");
  const restored = await mgr.activeDist("figcraft");
  const restoredJs = await NodeFSP.readFile(
    NodePath.join(restored!.dir, "figcraft-web.js"),
    "utf8",
  );
  expect(restoredJs).toContain("use figcraft_engine::Session; // QA session");
  expect(restoredJs).not.toContain("Theme");
});

it("reports a clean merge conflict across separate repos and preserves the saved edition", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-conf-"));
  const harness = await createTestHarness(tmp.path);
  const webSourceV1 = [
    "//! The browser shell.",
    "",
    "use figcraft_engine::Session;",
    "use figcraft_engine::cmd::file::FileSnapshot;",
    "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services};",
    "use wasm_bindgen::JsCast as _;",
    "",
  ].join("\n");
  const webSourceV2 = [
    "//! The browser shell.",
    "",
    "use figcraft_engine::Session;",
    "use figcraft_engine::cmd::file::FileSnapshot;",
    "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services, Theme};",
    "use wasm_bindgen::JsCast as _;",
    "",
  ].join("\n");

  const repoV1 = NodePath.join(tmp.path, "upstream-019");
  const revV1 = await makeFixtureRepo(repoV1, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": webSourceV1,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });
  const repoV2 = NodePath.join(tmp.path, "upstream-020");
  const revV2 = await makeFixtureRepo(repoV2, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": webSourceV2,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });

  harness.setRelease(revV1, "0.19.0", repoV1);
  const mgr = harness.makeManager(async ({ workspace, distDir }) => {
    await NodeFSP.mkdir(distDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(distDir, "index.html"),
      await NodeFSP.readFile(NodePath.join(workspace, "apps/figcraft-web/index.html"), "utf8"),
    );
    const web = await NodeFSP.readFile(
      NodePath.join(workspace, "apps/figcraft-web/src/web.rs"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), web);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  });

  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  const webPath = NodePath.join(workspace, "apps/figcraft-web/src/web.rs");
  await NodeFSP.writeFile(
    webPath,
    webSourceV1.replace(
      "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services};",
      "use figcraft_ui_egui::{ContentsFuture, Delivery, FigApp, Services}; // Compatibility with the first editor host",
    ),
  );
  const diff = await mgr.diff("figcraft");
  await mgr.preview("figcraft", diff);
  await mgr.save("figcraft");
  const beforeDist = await mgr.activeDist("figcraft");

  harness.setRelease(revV2, "0.20.0", repoV2);
  await expect(mgr.upgrade("figcraft", false)).rejects.toThrow(
    "Could not merge saved FigCraft changes with the update. Check for conflicts.",
  );

  const afterStatus = await mgr.status("figcraft");
  expect(afterStatus.saved).toBe(true);
  expect(afterStatus.updatePending).toBe(true);
  const afterDist = await mgr.activeDist("figcraft");
  expect(afterDist?.id).toBe(beforeDist?.id);
  expect(await NodeFSP.readFile(webPath, "utf8")).toContain(
    "// Compatibility with the first editor host",
  );
});

function makeTestZip(files: Record<string, string>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [entryPath, text] of Object.entries(files)) {
    const name = Buffer.from(entryPath);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, ...directory, end]);
}

async function createCoordinatedHarness(
  basePath: string,
  app: {
    readonly id: "figcraft" | "photocraft" | "effectcraft" | "solidcraft";
    readonly name: string;
    readonly webDir: string;
    readonly canvasId: string;
    readonly wasmBindgen: "0.2.129" | "0.2.130";
    readonly v1: string;
    readonly v2: string;
    readonly basePatchesDir?: (id: string) => string | undefined;
  },
) {
  const binDir = NodePath.join(basePath, `bin-${app.id}`);
  const sysroot = NodePath.join(basePath, `sysroot-${app.id}`);
  const fontsDir = NodePath.join(basePath, `fonts-${app.id}`);
  const repoV1 = NodePath.join(basePath, `repo-${app.id}-v1`);
  const repoV2 = NodePath.join(basePath, `repo-${app.id}-v2`);
  const storeRoot = NodePath.join(basePath, "editor-source");
  const pkgRoot = NodePath.join(basePath, `pkg-${app.id}`);

  const toolPath = await makeFakeTools(binDir, sysroot);
  await NodeFSP.writeFile(
    NodePath.join(binDir, "wasm-bindgen"),
    `#!/bin/sh\necho "wasm-bindgen ${app.wasmBindgen}"\n`,
    { mode: 0o755 },
  );
  const fontsRev = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });
  const rev1 = await makeFixtureRepo(repoV1, {
    "Cargo.toml": "[workspace]\n",
    [`${app.webDir}/index.html`]: `<!doctype html><body><canvas id="${app.canvasId}"></canvas></body>\n`,
    [`${app.webDir}/src/web.rs`]: `pub const RELEASE: &str = "${app.v1}";\n// separator\npub const LABEL: &str = "Stock";\n`,
    "crates/export/src/encode.rs": 'pub const CODEC: &str = "none";\n',
    "crates/ui-egui/src/lib.rs": "// ui\n",
  });
  const rev2 = await makeFixtureRepo(repoV2, {
    "Cargo.toml": "[workspace]\n",
    [`${app.webDir}/index.html`]: `<!doctype html><body><canvas id="${app.canvasId}"></canvas></body>\n`,
    [`${app.webDir}/src/web.rs`]: `pub const RELEASE: &str = "${app.v2}";\n// separator\npub const LABEL: &str = "Stock";\n`,
    "crates/export/src/encode.rs": 'pub const CODEC: &str = "none";\n',
    "crates/ui-egui/src/lib.rs": "// ui\n",
  });

  const zip1 = makeTestZip({
    "index.html": `<!doctype html><body><canvas id="${app.canvasId}"></canvas>stock-${app.v1}</body>`,
    "app.wasm": `stock-wasm-${app.v1}`,
  });
  const zip2 = makeTestZip({
    "index.html": `<!doctype html><body><canvas id="${app.canvasId}"></canvas>stock-${app.v2}</body>`,
    "app.wasm": `stock-wasm-${app.v2}`,
  });
  const release1 = {
    version: app.v1,
    url: `https://example.invalid/${app.id}-${app.v1}.zip`,
    sha256: NodeCrypto.createHash("sha256").update(zip1).digest("hex"),
  };
  const release2 = {
    version: app.v2,
    url: `https://example.invalid/${app.id}-${app.v2}.zip`,
    sha256: NodeCrypto.createHash("sha256").update(zip2).digest("hex"),
  };

  let activeVersion = app.v1;
  let activeRev = rev1;
  let activeSource = repoV1;
  const catalog = [{ id: app.id, web: release1 }];

  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === app.id
      ? {
          kind: "rust-trunk",
          id: app.id,
          name: app.name,
          source: activeSource,
          version: activeVersion,
          revision: activeRev,
          webDir: app.webDir,
          cargoBin: `${app.id}-web`,
          cargoProfile: app.id === "figcraft" ? "web-release" : "wasm-release",
          wasmBindgen: app.wasmBindgen,
          minRustMinor: 95,
          fontsSource: fontsDir,
          fontsRevision: fontsRev,
          canvasId: app.canvasId,
          editableRoots: [`${app.webDir}/`, "crates/"],
        }
      : undefined;

  const makeStack = (now = 1000, desktopVersion?: string) => {
    const options = {
      resolveSpec,
      ...(app.basePatchesDir ? { basePatchesDir: app.basePatchesDir } : {}),
      env: { PATH: toolPath },
      freeBytes: async () => 64 * 1024 ** 3,
      buildCommand: async ({ workspace, distDir, spec }) => {
        await NodeFSP.mkdir(distDir, { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(distDir, "index.html"),
          await NodeFSP.readFile(NodePath.join(workspace, `${spec.webDir}/index.html`), "utf8"),
        );
        const webRs = await NodeFSP.readFile(
          NodePath.join(workspace, `${spec.webDir}/src/web.rs`),
          "utf8",
        );
        const encodeRs = await NodeFSP.readFile(
          NodePath.join(workspace, "crates/export/src/encode.rs"),
          "utf8",
        ).catch(() => "");
        await NodeFSP.writeFile(
          NodePath.join(distDir, "app.wasm"),
          `built:${spec.version}:${webRs}:${encodeRs}`,
        );
      },
    } satisfies EditorSourceEditionsOptions;
    const editions = createEditorSourceEditions(storeRoot, options);
    const packages = createLauncherPackages(pkgRoot, "t3code-dev://app", catalog, () => now, {
      ...(desktopVersion ? { desktopVersion } : {}),
      resolveEdition: async (id, packageVersion) => {
        if (!editions.supported(id)) return undefined;
        const active = await editions.activeDist(id);
        if (!active) return undefined;
        if (packageVersion && active.version && active.version !== packageVersion) {
          return undefined;
        }
        return { dir: active.dir, id: active.id };
      },
      onBeforeRemove: (id) => editions.remove(id),
      onBeforeUpgrade: async ({ id, automatic, from, to }) => {
        if (from.version === to.version || !editions.supported(id)) return;
        const st = await editions.status(id);
        if (!st.prepared && !st.saved) return;
        await editions.upgrade(id, automatic);
      },
      onBeforeRollback: ({ id, from, to }) =>
        editions.preparePackageRollback(id, { fromVersion: from.version, toVersion: to.version }),
      reconcileRollback: ({ id, from, to }) =>
        editions.reconcilePackageRollback(id, {
          fromVersion: from.version,
          toVersion: to.version,
        }),
      inspectStatus: ({ id, version, previousVersion }) =>
        editions.inspectPackageStatus(id, {
          version,
          ...(previousVersion ? { previousVersion } : {}),
        }),
    });
    return { editions, packages, options };
  };

  return {
    pkgRoot,
    storeRoot,
    rev1,
    rev2,
    zip1,
    zip2,
    release1,
    release2,
    setV2() {
      activeVersion = app.v2;
      activeRev = rev2;
      activeSource = repoV2;
      catalog[0] = { id: app.id, web: release2 };
    },
    makeStack,
  };
}

it("asks before keeping conflicting FigCraft edits and cancels both the package and source update", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "replay-"));
  const id = "figcraft";
  const webDir = "apps/figcraft-web";
  const h = await createCoordinatedHarness(tmp.path, {
    id,
    name: "FigCraft",
    webDir,
    canvasId: "figcraft_canvas",
    wasmBindgen: "0.2.129",
    v1: "0.19.0",
    v2: "0.20.0",
    basePatchesDir: () => undefined,
  });
  using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(h.zip1));
  const old = h.makeStack();
  const file = webDir + "/src/web.rs";
  try {
    await old.packages.ensure(id, "weekly");
    await old.editions.ensureTools(id, async () => true);
    const path = NodePath.join(await old.editions.prepare(id), file);
    await NodeFSP.writeFile(
      path,
      (await NodeFSP.readFile(path, "utf8")).replace("0.19.0", "Custom"),
    );
    await old.editions.preview(id, await old.editions.diff(id));
    await old.editions.save(id);
  } finally {
    old.packages.close();
  }
  const prior = await old.editions.activeDist(id);
  h.setV2();
  const hooks: LauncherPackageHooks = {};
  const origin = "t3code-dev://app";
  const packages = createLauncherPackages(
    h.pkgRoot,
    origin,
    [{ id, web: h.release2 }],
    () => 2000,
    hooks,
  );
  const confirmReplay = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const launcher = createSourceLauncher(
    tmp.path,
    origin,
    packages.version,
    true,
    undefined,
    packages,
    undefined,
    undefined,
    { ...old.options, confirmReplay },
  );
  Object.assign(hooks, { onBeforeUpgrade: launcher.beforeEditorUpgrade });
  const update = () => launcher.handle({ action: "editorUpgrade", id });
  try {
    await expect(
      launcher.beforeEditorUpgrade({
        id,
        from: h.release1,
        to: h.release2,
        automatic: true,
      }),
    ).rejects.toThrow(/merge saved/);
    expect(confirmReplay).not.toHaveBeenCalled();
    fetch.mockImplementation(async () => new Response(h.zip2));
    expect(await update()).toMatchObject({ setupIssue: "cancelled" });
    expect(confirmReplay.mock.calls[0]?.[1]).toEqual([file]);
    expect(packages.version(id)).toBe("0.19.0");
    expect((await old.editions.activeDist(id))?.id).toBe(prior?.id);
    await update();
    expect(packages.version(id)).toBe("0.20.0");
    const next = await old.editions.activeDist(id);
    expect(await NodeFSP.readFile(NodePath.join(next!.dir, "app.wasm"), "utf8")).toContain(
      'built:0.20.0:pub const RELEASE: &str = "Custom";',
    );
  } finally {
    await launcher.dispose();
    packages.close();
  }
});

it("updates and restores the SolidCraft package and both saved changes inside the weekly interval", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "solid-update-"),
  );
  const id = "solidcraft";
  const webDir = "apps/solidcraft-web";
  const h = await createCoordinatedHarness(tmp.path, {
    id,
    name: "SolidCraft",
    webDir,
    canvasId: "solidcraft_canvas",
    basePatchesDir: () => undefined,
    wasmBindgen: "0.2.129",
    v1: "0.61.0",
    v2: "0.62.0",
  });
  using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(h.zip1));
  const old = h.makeStack();
  try {
    await old.packages.ensure(id, "weekly");
    await old.editions.ensureTools(id, async () => true);
    const ws = await old.editions.prepare(id);
    const file = NodePath.join(ws, webDir, "src/web.rs");
    await NodeFSP.writeFile(
      file,
      (await NodeFSP.readFile(file, "utf8")).replace("Stock", "Check bed fit"),
    );
    await NodeFSP.writeFile(
      NodePath.join(ws, "crates/export/src/encode.rs"),
      "// Compare blanks\n",
    );
    await old.editions.preview(id, await old.editions.diff(id));
    await old.editions.save(id);
  } finally {
    old.packages.close();
  }
  h.setV2();
  const origin = "t3code-dev://app";
  let open = false;
  const hooks: LauncherPackageHooks = { isOpen: () => open };
  const packages = createLauncherPackages(
    h.pkgRoot,
    origin,
    [{ id, web: h.release2 }],
    () => 2000,
    hooks,
  );
  const launcher = createSourceLauncher(
    tmp.path,
    origin,
    packages.version,
    true,
    undefined,
    packages,
    undefined,
    undefined,
    old.options,
  );
  Object.assign(hooks, {
    onBeforeUpgrade: launcher.beforeEditorUpgrade,
    onBeforeRollback: launcher.beforeEditorRollback,
    resolveEdition: launcher.editorEdition,
  });
  const url = "t3code-dev://solidcraft.artcraft.invalid/";
  const checkPage = async (version: string) => {
    const wasm = await (await packages.serve(new Request(url + "app.wasm"))).text();
    expect(wasm).toContain("built:" + version);
    expect(wasm).toContain("Check bed fit");
    expect(wasm).toContain("Compare blanks");
  };
  const check = async (version: string) => {
    const installed = await NodeFSP.readFile(
      NodePath.join(h.pkgRoot, id, "installed.json"),
      "utf8",
    );
    expect(JSON.parse(installed)).toMatchObject({ version });
    await packages.ensure(id, "open");
    expect(packages.version(id)).toBe(version);
    const html = await (await packages.serve(new Request(url))).text();
    expect(html).toContain("agent-native:dirty");
    open = true;
    await checkPage(version);
  };
  const update = () => launcher.handle({ action: "editorUpgrade", id });
  try {
    await check("0.61.0");
    fetch.mockResolvedValueOnce(new Response(h.zip2));
    await update();
    await checkPage("0.61.0");
    await check("0.62.0");
    await launcher.handle({ action: "editorRollback", id });
    await checkPage("0.62.0");
    await check("0.61.0");

    fetch.mockResolvedValueOnce(new Response(h.zip1));
    await expect(update()).rejects.toThrow();
    await checkPage("0.61.0");
    fetch.mockResolvedValueOnce(new Response(h.zip2));
    await update();
    await checkPage("0.61.0");
    packages.close();
    open = false;
    await check("0.62.0");
    await launcher.handle({ action: "editorRollback", id });
    await checkPage("0.62.0");
    packages.close();
    open = false;
    await check("0.61.0");
    open = false;
    fetch.mockResolvedValueOnce(new Response(h.zip2));
    // A previous Desktop updated the edition alone.
    await old.editions.upgrade(id, false);
    expect(await launcher.handle({ action: "editorStatus", id })).toMatchObject({
      updatePending: true,
    });
    await update();
    await check("0.62.0");

    // A source-only rollback left the newer package installed.
    open = false;
    await old.editions.rollback(id);
    await update();
    await check("0.62.0");
    expect(fetch).toHaveBeenCalledTimes(5);
  } finally {
    await launcher.dispose();
    packages.close();
  }
});

it.each([
  {
    id: "figcraft" as const,
    name: "FigCraft",
    webDir: "apps/figcraft-web",
    canvasId: "figcraft_canvas",
    wasmBindgen: "0.2.129" as const,
    v1: "0.19.0",
    v2: "0.20.0",
  },
  {
    id: "photocraft" as const,
    name: "PhotoCraft",
    webDir: "apps/photocraft-web",
    canvasId: "photocraft_canvas",
    wasmBindgen: "0.2.130" as const,
    v1: "0.24.5",
    v2: "0.24.6",
  },
])("coordinates package and kept source rollback with cold restart for $name", async (app) => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), `editor-coord-${app.id}-`),
  );
  const h = await createCoordinatedHarness(tmp.path, app);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(new Uint8Array(url === h.release1.url ? h.zip1 : h.zip2));
  });
  try {
    const s1 = h.makeStack();
    await s1.packages.ensure(app.id, "weekly");
    await s1.editions.ensureTools(app.id, async () => true);
    const ws = await s1.editions.prepare(app.id);
    const webFile = NodePath.join(ws, `${app.webDir}/src/web.rs`);
    await NodeFSP.writeFile(
      webFile,
      `pub const RELEASE: &str = "${app.v1}";\n// separator\npub const LABEL: &str = "User Keep";\n`,
    );
    await s1.editions.preview(app.id, await s1.editions.diff(app.id));
    await s1.editions.save(app.id);

    h.setV2();
    await s1.packages.ensure(app.id, "now");
    const servedWasm = async (stack: typeof s1) => {
      const request = new Request(`t3code-dev://${app.id}.artcraft.invalid/app.wasm`);
      return (await stack.packages.serve(request)).text();
    };
    const v2Wasm = await servedWasm(s1);
    expect(v2Wasm).toContain(`built:${app.v2}:`);
    expect(v2Wasm).toContain("User Keep");
    expect(await s1.packages.status(app.id)).toMatchObject({
      version: app.v2,
      previousVersion: app.v1,
      canRollback: true,
      sourceVersion: app.v2,
    });

    await s1.packages.rollback(app.id);
    s1.packages.close();

    // The weekly check is due, so only the rollback preference can skip this release.
    const s2 = h.makeStack(8 * 86_400_000);
    try {
      expect(await s2.packages.status(app.id)).toMatchObject({
        version: app.v1,
        canRollback: false,
        sourceVersion: app.v1,
      });
      await s2.packages.ensure(app.id, "weekly");
      const coldWasm = await servedWasm(s2);
      expect(coldWasm).toContain(`built:${app.v1}:`);
      expect(coldWasm).toContain("User Keep");
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      await NodeFSP.rename(ws, ws + "-offline");
      await expect(s2.packages.ensure(app.id, "now")).rejects.toThrow(/repair/i);
      expect(await s2.packages.status(app.id)).toMatchObject({
        version: app.v1,
        sourceVersion: app.v1,
      });
      expect(await servedWasm(s2)).toBe(coldWasm);
      await NodeFSP.rename(ws + "-offline", ws);
      await s2.packages.ensure(app.id, "now");
      const updated = await servedWasm(s2);
      expect(updated).toContain(`built:${app.v2}:`);
      expect(updated).toContain("User Keep");
    } finally {
      s2.packages.close();
    }
  } finally {
    fetchSpy.mockRestore();
  }
});

it("keeps EffectCraft saved and unsaved edits across a same-version build and offers Update in Mods for the new base patch", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-build-"),
  );
  const id = "effectcraft";
  const webDir = "apps/effectcraft-web";
  const patchesDir = NodePath.join(tmp.path, "base-patches");
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  const h = await createCoordinatedHarness(tmp.path, {
    id,
    name: "EffectCraft",
    webDir,
    canvasId: "effectcraft_canvas",
    wasmBindgen: "0.2.129",
    v1: "0.26.0",
    v2: "0.27.0",
    basePatchesDir: () => patchesDir,
  });
  let bytes = h.zip1;
  using _download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(new Uint8Array(bytes)));
  const wasm = async (stack: ReturnType<typeof h.makeStack>) => {
    const request = new Request(`t3code-dev://${id}.artcraft.invalid/app.wasm`);
    return (await stack.packages.serve(request)).text();
  };
  const kept = `pub const RELEASE: &str = "0.26.0";\n// separator\npub const LABEL: &str = "User Keep";\n`;
  const draft = `pub const RELEASE: &str = "0.26.0";\n// separator\npub const LABEL: &str = "Unsaved";\n`;
  const h264Patch = [
    "diff --git a/crates/export/src/encode.rs b/crates/export/src/encode.rs",
    "--- a/crates/export/src/encode.rs",
    "+++ b/crates/export/src/encode.rs",
    "@@ -1 +1 @@",
    '-pub const CODEC: &str = "none";',
    '+pub const CODEC: &str = "h264";',
    "",
  ].join("\n");
  let saved: string;
  let webFile: string;

  const first = h.makeStack(1000, "0.2.2125");
  try {
    await first.packages.ensure(id, "weekly");
    await first.editions.ensureTools(id, async () => true);
    webFile = NodePath.join(await first.editions.prepare(id), `${webDir}/src/web.rs`);
    await NodeFSP.writeFile(webFile, kept);
    await first.editions.preview(id, await first.editions.diff(id));
    await first.editions.save(id);
    await NodeFSP.writeFile(webFile, draft);
    saved = await wasm(first);
    expect(saved).toContain("User Keep");
    expect(saved).toContain('CODEC: &str = "none"');
    expect((await first.editions.status(id)).updatePending).toBeFalsy();
  } finally {
    first.packages.close();
  }

  // A newer Desktop adds the bundled H.264 base patch and ships a rebuilt same-version archive.
  await NodeFSP.writeFile(NodePath.join(patchesDir, "001-wasm-h264.patch"), h264Patch);
  bytes = makeTestZip({
    "index.html": `<!doctype html><body><canvas id="effectcraft_canvas"></canvas>rebuilt</body>`,
    "app.wasm": "rebuilt-wasm",
  });
  h.release1.sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");

  const second = h.makeStack(2000, "0.2.2126");
  try {
    await second.packages.ensure(id, "open");
    const archive = NodePath.join(h.pkgRoot, id, h.release1.sha256 + ".zip");
    await vi.waitFor(() => NodeFSP.access(archive));
  } finally {
    second.packages.close();
  }

  const third = h.makeStack(3000, "0.2.2126");
  try {
    await third.packages.ensure(id, "open");
    const index = JSON.parse(
      await NodeFSP.readFile(NodePath.join(h.pkgRoot, id, "installed.json"), "utf8"),
    );
    expect(index.sha256).toBe(h.release1.sha256);
    expect(index.desktopVersion).toBe("0.2.2126");
    expect(await wasm(third)).toBe(saved);
    expect(await NodeFSP.readFile(webFile, "utf8")).toBe(draft);
    // Mods detects the new base patch and offers Update without touching local edits automatically.
    expect(await third.editions.status(id)).toMatchObject({ saved: true, updatePending: true });
  } finally {
    third.packages.close();
  }

  // Check now on a still-newer Desktop also preserves the unsaved draft and saved edition.
  bytes = makeTestZip({
    "index.html": `<!doctype html><body><canvas id="effectcraft_canvas"></canvas>rebuilt-2</body>`,
    "app.wasm": "rebuilt-wasm-2",
  });
  h.release1.sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const fourth = h.makeStack(4000, "0.2.2127");
  try {
    await fourth.packages.ensure(id, "now");
    expect(await wasm(fourth)).toBe(saved);
    expect(await NodeFSP.readFile(webFile, "utf8")).toBe(draft);
    expect(await fourth.editions.status(id)).toMatchObject({ saved: true, updatePending: true });

    // Choosing Update in Mods replays the saved edit onto the new H.264 base patch.
    await NodeFSP.writeFile(webFile, kept);
    await fourth.editions.upgrade(id);
    expect((await fourth.editions.status(id)).updatePending).toBeFalsy();
    const replayed = await wasm(fourth);
    expect(replayed).toContain("User Keep");
    expect(replayed).toContain('CODEC: &str = "h264"');
  } finally {
    fourth.packages.close();
  }
});

it("uninstalls PhotoCraft and its saved mod across restart", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-uninstall-"),
  );
  const id = "photocraft";
  const h = await createCoordinatedHarness(tmp.path, {
    id,
    name: "PhotoCraft",
    webDir: "apps/photocraft-web",
    canvasId: "photocraft_canvas",
    wasmBindgen: "0.2.130",
    v1: "0.24.5",
    v2: "0.24.6",
  });
  using _fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(new Uint8Array(h.zip1)));
  const { editions, packages } = h.makeStack();
  try {
    await packages.ensure(id, "weekly");
    await editions.ensureTools(id, async () => true);
    const workspace = await editions.prepare(id);
    await NodeFSP.appendFile(
      NodePath.join(workspace, "apps/photocraft-web/src/web.rs"),
      "\n// Mod\n",
    );
    await editions.preview(id, await editions.diff(id));
    await editions.save(id);
    expect(await editions.activeDist(id)).toBeDefined();

    await packages.remove(id);
    expect(await editions.activeDist(id)).toBeUndefined();
    await expect(NodeFSP.stat(NodePath.join(h.pkgRoot, id))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(NodeFSP.stat(NodePath.join(h.storeRoot, id))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const cold = h.makeStack();
    try {
      expect(await cold.editions.activeDist(id)).toBeUndefined();
      expect(await cold.packages.status(id)).not.toHaveProperty("version");
    } finally {
      cold.packages.close();
    }
  } finally {
    packages.close();
  }
});

it("blocks mismatched rollback when no prior source edition exists", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-noprior-"),
  );
  const app = {
    id: "figcraft" as const,
    name: "FigCraft",
    webDir: "apps/figcraft-web",
    canvasId: "figcraft_canvas",
    wasmBindgen: "0.2.129" as const,
    v1: "0.19.0",
    v2: "0.20.0",
  };
  const h = await createCoordinatedHarness(tmp.path, app);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(new Uint8Array(url === h.release1.url ? h.zip1 : h.zip2));
  });
  const s = h.makeStack();
  try {
    await s.packages.ensure(app.id, "weekly");
    h.setV2();
    await s.packages.ensure(app.id, "now");
    await s.editions.ensureTools(app.id, async () => true);
    const ws = await s.editions.prepare(app.id);
    await NodeFSP.writeFile(
      NodePath.join(ws, `${app.webDir}/src/web.rs`),
      `pub const RELEASE: &str = "0.20.0";\n// separator\npub const LABEL: &str = "V2 Only Edit";\n`,
    );
    await s.editions.preview(app.id, await s.editions.diff(app.id));
    await s.editions.save(app.id);

    expect(await s.packages.status(app.id)).toMatchObject({
      version: "0.20.0",
      canRollback: false,
      sourceVersion: "0.20.0",
      rollbackBlockedReason: expect.stringContaining("have no saved 0.19.0 edition"),
    });
    await expect(s.packages.rollback(app.id)).rejects.toThrow("have no saved 0.19.0 edition");

    expect(await s.packages.status(app.id)).toMatchObject({ version: "0.20.0" });
    const wasm = await (
      await s.packages.serve(new Request("t3code-dev://figcraft.artcraft.invalid/app.wasm"))
    ).text();
    expect(wasm).toContain("V2 Only Edit");
  } finally {
    s.packages.close();
    fetchSpy.mockRestore();
  }
});

it("recovers from failure between writes and protects legacy mismatched profiles", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-legacy-"),
  );
  const app = {
    id: "figcraft" as const,
    name: "FigCraft",
    webDir: "apps/figcraft-web",
    canvasId: "figcraft_canvas",
    wasmBindgen: "0.2.129" as const,
    v1: "0.19.0",
    v2: "0.20.0",
  };
  const h = await createCoordinatedHarness(tmp.path, app);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(new Uint8Array(url === h.release1.url ? h.zip1 : h.zip2));
  });
  const s1 = h.makeStack();
  try {
    await s1.packages.ensure(app.id, "weekly");
    await s1.editions.ensureTools(app.id, async () => true);
    const ws = await s1.editions.prepare(app.id);
    await NodeFSP.writeFile(
      NodePath.join(ws, `${app.webDir}/src/web.rs`),
      `pub const RELEASE: &str = "0.19.0";\n// separator\npub const LABEL: &str = "Original 019";\n`,
    );
    await s1.editions.preview(app.id, await s1.editions.diff(app.id));
    await s1.editions.save(app.id);
    h.setV2();
    await s1.packages.ensure(app.id, "now");

    const tx = await s1.editions.preparePackageRollback(app.id, {
      fromVersion: "0.20.0",
      toVersion: "0.19.0",
    });
    expect(tx).toBeDefined();
    expect((await s1.editions.status(app.id)).rebuildable).toBe(true);
    const current = await s1.editions.prepare(app.id);
    async function protectDraft(workspace: string, change: () => Promise<void>, version: string) {
      const file = NodePath.join(workspace, app.webDir, "src/web.rs");
      const saved = await NodeFSP.readFile(file, "utf8");
      const draft = saved + "// edited while the package rollback was pending\n";
      await NodeFSP.writeFile(file, draft);
      await expect(change()).rejects.toThrow(/draft/);
      expect((await s1.editions.activeDist(app.id))?.version).toBe(version);
      expect(await NodeFSP.readFile(file, "utf8")).toBe(draft);
      await NodeFSP.writeFile(file, saved);
    }
    await protectDraft(current, tx!.commit, app.v2);
    await protectDraft(ws, tx!.commit, app.v2);
    await tx!.commit();
    expect(
      await s1.editions.reconcilePackageRollback(app.id, {
        fromVersion: "0.20.0",
        toVersion: "0.19.0",
      }),
    ).toBe("completed");
    s1.packages.close();
    const stateFile = NodePath.join(h.storeRoot, app.id, "editions.json");
    const directory = NodePath.join(h.pkgRoot, app.id);
    const index = NodePath.join(directory, "installed.json");
    const installed = JSON.parse(await NodeFSP.readFile(index, "utf8"));
    const pending = JSON.stringify({ ...installed, pendingRollback: installed.previous });
    await NodeFSP.writeFile(index, pending);
    await NodeFSP.rename(stateFile, stateFile + ".offline");
    const cold = h.makeStack();
    try {
      await expect(cold.packages.ensure(app.id, "now")).rejects.toThrow(/confirm/);
      await NodeFSP.mkdir(stateFile);
      await expect(cold.packages.status(app.id)).rejects.toThrow();
      await NodeFSP.rmdir(stateFile);
      expect(await NodeFSP.readFile(index, "utf8")).toBe(pending);
      for (const [pin, bytes] of [
        [h.release1, h.zip1],
        [h.release2, h.zip2],
      ] as const)
        expect(await NodeFSP.readFile(NodePath.join(directory, pin.sha256 + ".zip"))).toEqual(
          bytes,
        );
      await NodeFSP.rename(stateFile + ".offline", stateFile);
      expect(await cold.packages.status(app.id)).toMatchObject({
        version: app.v1,
        sourceVersion: app.v1,
      });
    } finally {
      cold.packages.close();
    }
    // The earlier saved edition returns with its changes, so it is still rebuildable.
    expect((await s1.editions.status(app.id)).rebuildable).toBe(true);
    await protectDraft(ws, tx!.revert, app.v1);
    await tx!.revert();
    expect((await s1.editions.status(app.id)).rebuildable).toBe(true);
    expect(
      await s1.editions.reconcilePackageRollback(app.id, {
        fromVersion: "0.20.0",
        toVersion: "0.19.0",
      }),
    ).toBe("reverted");
    expect((await s1.editions.activeDist(app.id))?.version).toBe("0.20.0");
    s1.packages.close();

    const edPath = NodePath.join(h.storeRoot, app.id, "editions.json");
    const rawEd = JSON.parse(await NodeFSP.readFile(edPath, "utf8")) as {
      active: Record<string, unknown>;
      prior?: Record<string, unknown>;
    };
    delete rawEd.active.version;
    if (rawEd.prior) delete rawEd.prior.version;
    await NodeFSP.writeFile(edPath, JSON.stringify(rawEd));
    await NodeFSP.writeFile(
      NodePath.join(h.pkgRoot, app.id, "installed.json"),
      JSON.stringify({
        version: "0.19.0",
        sha256: h.release1.sha256,
        checkedAt: 1000,
        skippedSha256: h.release2.sha256,
      }),
    );

    const s2 = h.makeStack();
    try {
      expect(await s2.packages.status(app.id)).toMatchObject({
        version: "0.19.0",
        canRollback: false,
        sourceVersion: "0.20.0",
      });
      await s2.packages.ensure(app.id, "weekly");
      const honestStock = await (
        await s2.packages.serve(new Request("t3code-dev://figcraft.artcraft.invalid/app.wasm"))
      ).text();
      expect(honestStock).toBe("stock-wasm-0.19.0");

      await s2.editions.rollback(app.id);
      const restored019 = await (
        await s2.packages.serve(new Request("t3code-dev://figcraft.artcraft.invalid/app.wasm"))
      ).text();
      expect(restored019).toContain("built:0.19.0:");
      expect(restored019).toContain("Original 019");
    } finally {
      s2.packages.close();
    }
  } finally {
    s1.packages.close();
    fetchSpy.mockRestore();
  }
});

it("gives backup advice and disables broken Mods rollback when state.previous directory is missing on disk", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-missing-prev-"),
  );
  const app = {
    id: "figcraft" as const,
    name: "FigCraft",
    webDir: "apps/figcraft-web",
    canvasId: "figcraft_canvas",
    wasmBindgen: "0.2.129" as const,
    v1: "0.19.0",
    v2: "0.20.0",
  };
  const h = await createCoordinatedHarness(tmp.path, app);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(new Uint8Array(url === h.release1.url ? h.zip1 : h.zip2));
  });
  const s = h.makeStack();
  try {
    await s.packages.ensure(app.id, "weekly");
    await s.editions.ensureTools(app.id, async () => true);
    const ws = await s.editions.prepare(app.id);
    await NodeFSP.writeFile(
      NodePath.join(ws, `${app.webDir}/src/web.rs`),
      `pub const RELEASE: &str = "0.19.0";\n// separator\npub const LABEL: &str = "Saved 019";\n`,
    );
    await s.editions.preview(app.id, await s.editions.diff(app.id));
    await s.editions.save(app.id);
    h.setV2();
    await s.packages.ensure(app.id, "now");

    const edPath = NodePath.join(h.storeRoot, app.id, "editions.json");
    const rawEd = JSON.parse(await NodeFSP.readFile(edPath, "utf8")) as {
      previous?: { id: string };
    };
    expect(rawEd.previous?.id).toBeTruthy();
    await NodeFSP.rm(NodePath.join(h.storeRoot, app.id, rawEd.previous!.id), {
      recursive: true,
      force: true,
    });

    const pkgStatus = await s.packages.status(app.id);
    expect(pkgStatus).toMatchObject({
      version: "0.20.0",
      previousVersion: "0.19.0",
      canRollback: false,
      sourceVersion: "0.20.0",
      rollbackBlockedReason: expect.stringContaining("restore the missing edition from backup"),
    });
    expect((pkgStatus as { rollbackBlockedReason?: string }).rollbackBlockedReason).not.toContain(
      "roll back to stock in Mods",
    );
    await expect(s.packages.rollback(app.id)).rejects.toThrow(
      "restore the missing edition from backup",
    );

    const modStatus = await s.editions.status(app.id);
    expect(modStatus.saved).toBe(true);
    expect(modStatus.canRollback).toBe(false);
    expect(modStatus.rollbackUnavailableReason).toContain(
      "restore the missing edition from backup",
    );
    await expect(s.editions.rollback(app.id)).rejects.toThrow(
      "restore the missing edition from backup",
    );

    const wasm = await (
      await s.packages.serve(new Request("t3code-dev://figcraft.artcraft.invalid/app.wasm"))
    ).text();
    expect(wasm).toContain("built:0.20.0:");
    expect(wasm).toContain("Saved 019");
  } finally {
    s.packages.close();
    fetchSpy.mockRestore();
  }
});

async function excalidrawBuildTools(
  root: string,
  html = "Excalidraw stock\n",
  files: Record<string, string> = {},
) {
  const upstream = NodePath.join(root, "upstream");
  const bin = NodePath.join(root, "bin");
  await NodeFSP.mkdir(bin);
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(bin, name), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
  await writeFixtureGit(bin);
  await writeExe(
    "yarn",
    `
    if [ "$1" = "--version" ]; then echo 1.22.22; exit; fi
    if [ "$1" = "--silent" ]; then exec node -v; fi
    test ! -e examples/next/package.json || { echo "install included example apps" >&2; exit 1; }
    test ! -f "$INSTALL_LOG.fail" || { echo "repair interrupted" >&2; exit 1; }
    test -f yarn.lock && test -f package.json && test -f excalidraw-app/package.json && test -f packages/utils/package.json || exit 1
    /bin/mkdir -p node_modules/vite/bin node_modules/vite/dist/node packages/utils/node_modules
    echo "import('../dist/node/cli.js')" > node_modules/vite/bin/vite.js
    : > node_modules/vite/dist/node/cli.js
    if [ ! -f "$INSTALL_LOG.incomplete" ]; then echo "export {}" > node_modules/vite/dist/node/cli.js; fi
    /bin/mkdir -p node_modules/@fixture/native
    echo binding > node_modules/@fixture/native/binding.node
    /bin/mkdir -p node_modules/@rollup/rollup-darwin-arm64
    if [ ! -f "$INSTALL_LOG.broken" ]; then
      echo binding > node_modules/@rollup/rollup-darwin-arm64/rollup.darwin-arm64.node
    fi
    : > packages/utils/node_modules/needed
    /bin/mkdir -p node_modules/@excalidraw
    /bin/ln -sfn ../../excalidraw-app node_modules/@excalidraw/app
    : > node_modules/.yarn-integrity
    if [ ! -e "$INSTALL_LOG" ]; then
      echo interrupted > "$INSTALL_LOG"
      echo "install interrupted" >&2
      exit 1
    fi
    echo installed >> "$INSTALL_LOG"
  `,
  );
  await writeExe(
    "node",
    `
    if [ "$1" = "-v" ]; then echo v22.24.0; exit; fi
    test -f ../packages/utils/node_modules/needed
    if [ -f "$INSTALL_LOG.error" ]; then /bin/cat "$INSTALL_LOG.error" >&2; exit 1; fi
    binding="$(cd .. && pwd)/node_modules/@rollup/rollup-darwin-arm64/rollup.darwin-arm64.node"
    if [ ! -f "$binding" ]; then
      echo "Error: Cannot find module @rollup/rollup-darwin-arm64" >&2
      echo "  [cause]: Error: Cannot find module '$binding'" >&2
      echo "  code: 'MODULE_NOT_FOUND'" >&2
      exit 1
    fi
    test -s "$1" && test -s ../node_modules/vite/dist/node/cli.js || exit 0
    while [ "$1" != "--outDir" ]; do shift; done
    /bin/mkdir -p "$2"
    /bin/cp index.html "$2/index.html"
    if [ -f ../node_modules/@excalidraw/app/codeWindow.ts ]; then echo CodeWindow >> "$2/index.html"; fi
  `,
  );
  const revision = await makeFixtureRepo(upstream, {
    "package.json": "{}",
    "yarn.lock": "# lockfile\n",
    "examples/next/package.json": "{}",
    "packages/utils/package.json": "{}",
    "packages/excalidraw/package.json": "{}",
    "excalidraw-app/package.json": "{}",
    "excalidraw-app/index.html": html,
    ...files,
  });
  const log = NodePath.join(root, "installs");
  return { upstream, revision, bin, log };
}

// A saved Excalidraw edition whose workspace has its packages installed once.
async function excalidrawWithDeps(root: string, files?: Record<string, string>) {
  const tools = await excalidrawBuildTools(root, undefined, files);
  // Only the first install of the shared fixture is interrupted.
  await NodeFSP.writeFile(tools.log, "");
  const patchesDir = NodePath.join(root, "patches");
  await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"), { recursive: true });
  const codeWindow = [
    "diff --git a/excalidraw-app/codeWindow.ts b/excalidraw-app/codeWindow.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/excalidraw-app/codeWindow.ts",
    "@@ -0,0 +1 @@",
    "+export const code = true;",
    "",
  ].join("\n");
  const digest = NodeCrypto.hash("sha256", codeWindow);
  let revision = tools.revision;
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", revision + ".patch"), codeWindow);
  const makeEditions = () =>
    createEditorSourceEditions(NodePath.join(root, "store"), {
      resolveSpec: () => ({
        ...editorSourceById("excalidraw")!,
        source: tools.upstream,
        revision,
        reviewedPatchSha256: digest,
      }),
      env: { PATH: tools.bin, INSTALL_LOG: tools.log },
      basePatchesDir: () => patchesDir,
    });
  const editions = makeEditions();
  await editions.ensureTools("excalidraw", async () => true);
  const workspace = await editions.prepare("excalidraw");
  const entry = NodePath.join(workspace, "excalidraw-app/index.html");
  await NodeFSP.writeFile(entry, "Excalidraw saved\n");
  await editions.preview("excalidraw", await editions.diff("excalidraw"));
  await editions.save("excalidraw");
  const installs = async () =>
    (await NodeFSP.readFile(tools.log, "utf8")).split("\n").filter(Boolean).length;
  expect(await installs()).toBe(1);
  return {
    ...tools,
    editions,
    makeEditions,
    workspace,
    entry,
    installs,
    codeWindow: { id: "excalidraw:" + digest, name: "Code window", patch: codeWindow },
    setRevision: (next: string) => (revision = next),
  };
}

const linkedApp = (workspace: string) =>
  NodeFSP.realpath(NodePath.join(workspace, "node_modules/@excalidraw/app"));

it("replays a saved Excalidraw menu and nested locale keys beside upstream changes", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "canvas-qa-"));
  const id = "excalidraw";
  const locale = "packages/excalidraw/locales/en.json";
  const menu = "excalidraw-app/menu.ts";
  const panel = "excalidraw-app/components/qa/Panel.ts";
  const labels = (extra: Record<string, string>) =>
    JSON.stringify({ menu: { open: "Open", ...extra } }, null, 2) + "\n";
  const fixture = await excalidrawWithDeps(tmp.path, {
    [locale]: labels({}),
    [menu]: "export const title = 'Canvas';\nexport const panel = false;\n",
  });
  const { editions, workspace, upstream } = fixture;
  await NodeFSP.mkdir(NodePath.dirname(NodePath.join(workspace, panel)), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspace, panel), "export const qa = true;\n");
  await NodeFSP.writeFile(NodePath.join(workspace, locale), labels({ qa: "Canvas QA Companion" }));
  await NodeFSP.writeFile(
    NodePath.join(workspace, menu),
    "export const title = 'Canvas';\nexport const panel = true;\n",
  );
  await editions.preview(id, await editions.diff(id));
  await editions.save(id);

  await NodeFSP.writeFile(NodePath.join(upstream, locale), labels({ share: "Share" }));
  await NodeFSP.writeFile(
    NodePath.join(upstream, menu),
    "export const title = 'Drawing';\nexport const panel = false;\n",
  );
  await git(upstream, ["commit", "-qam", "Update menu"]);
  fixture.setRevision(await git(upstream, ["rev-parse", "HEAD"]));
  await editions.upgrade(id, false);
  const next = await fixture.makeEditions().prepare(id);
  const read = (file: string) => NodeFSP.readFile(NodePath.join(next, file), "utf8");
  expect(JSON.parse(await read(locale))).toEqual({
    menu: { open: "Open", share: "Share", qa: "Canvas QA Companion" },
  });
  expect(await read(menu)).toBe("export const title = 'Drawing';\nexport const panel = true;\n");
  expect(await read(panel)).toBe("export const qa = true;\n");
});

it("updates Excalidraw on a new bundled base with the installed packages, linked to the new checkout", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "deps-copy-"));
  const fixture = await excalidrawWithDeps(tmp.path);
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  await fixture.editions.upgrade("excalidraw", false);
  const next = await fixture.editions.prepare("excalidraw");
  expect(next).not.toBe(fixture.workspace);
  expect(await fixture.installs()).toBe(1);
  expect(await linkedApp(next)).toBe(await NodeFSP.realpath(NodePath.join(next, "excalidraw-app")));
  const dist = (await fixture.editions.activeDist("excalidraw"))!;
  expect(await NodeFSP.readFile(NodePath.join(dist.dir, "index.html"), "utf8")).toContain(
    "Excalidraw saved",
  );
});

it("installs packages again when an update changes a package manifest", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "deps-new-"));
  const fixture = await excalidrawWithDeps(tmp.path);
  await NodeFSP.writeFile(
    NodePath.join(fixture.upstream, "packages/utils/package.json"),
    '{ "version": "2" }',
  );
  await git(fixture.upstream, ["commit", "-qam", "Bump utils"]);
  fixture.setRevision((await git(fixture.upstream, ["rev-parse", "HEAD"])).trim());
  await fixture.editions.upgrade("excalidraw", false);
  expect(await fixture.installs()).toBe(2);
  const next = await fixture.editions.prepare("excalidraw");
  expect(await linkedApp(next)).toBe(await NodeFSP.realpath(NodePath.join(next, "excalidraw-app")));
});

it("installs packages when copying the installed ones fails, leaving no partial copy", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "deps-fail-"));
  const fixture = await excalidrawWithDeps(tmp.path);
  const unreadable = NodePath.join(fixture.workspace, "node_modules/@fixture/native/binding.node");
  await NodeFSP.chmod(unreadable, 0o000);
  try {
    await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
    await fixture.editions.upgrade("excalidraw", false);
  } finally {
    await NodeFSP.chmod(unreadable, 0o644);
  }
  expect(await fixture.installs()).toBe(2);
  const next = await fixture.editions.prepare("excalidraw");
  expect(
    await NodeFSP.readFile(
      NodePath.join(next, "node_modules/@fixture/native/binding.node"),
      "utf8",
    ),
  ).toBe("binding\n");
  expect(await linkedApp(next)).toBe(await NodeFSP.realpath(NodePath.join(next, "excalidraw-app")));
});

it("builds a Get over a draft in its private checkout from that checkout's own source", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "deps-get-"));
  const fixture = await excalidrawWithDeps(tmp.path);
  // An unsaved edit sends the Get through a private checkout.
  await NodeFSP.writeFile(fixture.entry, "Excalidraw draft\n");
  await fixture.editions.applyReviewed("excalidraw", {
    operation: "install",
    patches: [fixture.codeWindow],
    signal: new AbortController().signal,
  });
  expect(await fixture.installs()).toBe(1);
  const dist = (await fixture.editions.activeDist("excalidraw"))!;
  expect(await NodeFSP.readFile(NodePath.join(dist.dir, "index.html"), "utf8")).toContain(
    "CodeWindow",
  );
  expect(await NodeFSP.readFile(fixture.entry, "utf8")).toBe("Excalidraw draft\n");
});

it.each(["success", "persistent", "cold", "cancel", "disk", "edit", "syntax", "source"] as const)(
  "bounds missing Rollup recovery during reviewed Excalidraw Get (%s)",
  async (scenario) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "excal-get-"));
    const { upstream, revision, bin, log } = await excalidrawBuildTools(tmp.path);
    const id = "excalidraw";
    const file = "excalidraw-app/reviewed.ts";
    const patch = [
      `diff --git a/${file} b/${file}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${file}`,
      "@@ -0,0 +1 @@",
      "+export const reviewed = true;",
      "",
    ].join("\n");
    const digest = NodeCrypto.hash("sha256", patch);
    const stop = new AbortController();
    const modId = id + ":" + digest;
    await NodeFSP.mkdir(NodePath.join(tmp.path, "reviewed"));
    await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", revision + ".patch"), patch);
    await NodeFSP.writeFile(log, "");
    const freeBytes = vi.fn(async () => 10_000_000_000);
    const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
      resolveSpec: () => ({
        ...editorSourceById(id)!,
        source: upstream,
        revision,
        reviewedPatchSha256: digest,
      }),
      env: { PATH: bin, INSTALL_LOG: log },
      basePatchesDir: () => tmp.path,
      freeBytes,
      diskPollMs: 600_000,
    });
    const get = (signal: AbortSignal) =>
      editions.applyReviewed(id, {
        operation: "install",
        signal,
        patches: [{ id: modId, name: "Test", patch }],
      });
    await editions.ensureTools(id, async () => true);
    const workspace = await editions.prepare(id);
    const entry = NodePath.join(workspace, "excalidraw-app/index.html");
    await NodeFSP.writeFile(entry, "Excalidraw saved\n");
    await editions.preview(id, await editions.diff(id));
    await editions.save(id);
    const prior = await editions.activeDist(id);
    const index = NodePath.join(workspace, ".git/index");
    const staged = await NodeFSP.readFile(index);
    const binding = NodePath.join(
      workspace,
      "node_modules/@rollup/rollup-darwin-arm64/rollup.darwin-arm64.node",
    );
    if (scenario === "syntax") await NodeFSP.writeFile(log + ".error", "SyntaxError: invalid edit");
    else if (scenario === "source")
      await NodeFSP.writeFile(
        log + ".error",
        "[vite:esbuild] Transform failed with 1 error:\n" +
          `${workspace}/${file}:12:4: ERROR: The symbol "privateName" has already been declared`,
      );
    else await NodeFSP.unlink(binding);
    if (scenario === "cold")
      await NodeFSP.unlink(NodePath.join(workspace, "node_modules/.yarn-integrity"));
    if (scenario === "persistent" || scenario === "cold")
      await NodeFSP.writeFile(log + ".broken", "");
    // The first check is the build's own start check. The rest are the Rollup repair checks.
    if (scenario === "disk")
      freeBytes.mockResolvedValueOnce(10_000_000_000).mockResolvedValueOnce(0);
    if (scenario === "cancel" || scenario === "edit") {
      freeBytes
        .mockResolvedValueOnce(10_000_000_000)
        .mockResolvedValueOnce(10_000_000_000)
        .mockImplementationOnce(async () => {
          if (scenario === "cancel") stop.abort();
          else await NodeFSP.writeFile(entry, "Excalidraw new draft\n");
          return 10_000_000_000;
        });
    }

    const result = get(stop.signal);
    if (scenario === "success") {
      await result;
      expect((await editions.batchPatch(id, digest))?.installed).toBe(true);
      expect((await editions.status(id)).coldBuild).toBe(false);
    } else if (scenario === "edit") {
      // The edit made during the build stays a draft. The mod is built privately and served
      // without it, and the draft keeps the mod beside the edit.
      await result;
      expect((await editions.batchPatch(id, digest))?.installed).toBe(true);
      const served = (await editions.activeDist(id))!;
      expect(served).not.toEqual(prior);
      expect(await NodeFSP.readFile(NodePath.join(served.dir, "index.html"), "utf8")).toContain(
        "Excalidraw saved",
      );
      expect(await NodeFSP.readFile(NodePath.join(workspace, file), "utf8")).toBe(
        "export const reviewed = true;\n",
      );
    } else {
      const error = {
        persistent: /MODULE_NOT_FOUND/,
        cold: /MODULE_NOT_FOUND/,
        syntax: /SyntaxError/,
        source: /^Fix the duplicate declaration or export at excalidraw-app\/reviewed\.ts:12:4\.$/,
        disk: /free space/,
        cancel: /abort/i,
      }[scenario];
      await expect(result).rejects.toThrow(error);
      expect(await editions.activeDist(id)).toEqual(prior);
      await expect(NodeFSP.stat(NodePath.join(workspace, file))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
    const installs = ["syntax", "source", "disk"].includes(scenario) ? 1 : 2;
    expect(await NodeFSP.readFile(log, "utf8")).toBe("installed\n".repeat(installs));
    expect(await NodeFSP.readFile(index)).toEqual(staged);
    expect(await NodeFSP.readFile(entry, "utf8")).toBe(
      scenario === "edit" ? "Excalidraw new draft\n" : "Excalidraw saved\n",
    );
    if (scenario === "persistent") {
      expect((await editions.status(id)).coldBuild).toBe(true);
      await NodeFSP.unlink(log + ".broken");
      await get(new AbortController().signal);
      expect((await editions.batchPatch(id, digest))?.installed).toBe(true);
      expect(await NodeFSP.readFile(log, "utf8")).toBe("installed\n".repeat(3));
    }
  },
);

it("serves the newest edition after a reviewed mod is removed and installed again", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "excal-redo-"));
  const stock = ["top", "a", "b", "c", "Excalidraw", "d", "e", "f", "footer"];
  const { upstream, revision, bin, log } = await excalidrawBuildTools(
    tmp.path,
    stock.join("\n") + "\n",
  );
  const id = "excalidraw";
  const edit = (line: number, to: string) => {
    const at = line === 0 ? 0 : 5;
    const lines = stock.slice(at, at + 4);
    const index = line === 0 ? 0 : 3;
    return [
      "diff --git a/excalidraw-app/index.html b/excalidraw-app/index.html",
      "--- a/excalidraw-app/index.html",
      "+++ b/excalidraw-app/index.html",
      `@@ -${at + 1},4 +${at + 1},4 @@`,
      ...lines.flatMap((text, i) => (i === index ? [`-${text}`, `+${to}`] : [` ${text}`])),
      "",
    ].join("\n");
  };
  const dark = edit(0, "Dark");
  const code = edit(1, "Code");
  const sha = (text: string) => NodeCrypto.hash("sha256", text);
  await NodeFSP.mkdir(NodePath.join(tmp.path, "reviewed"));
  await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", revision + ".patch"), dark);
  await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", sha(code) + ".patch"), code);
  await NodeFSP.writeFile(log, "");
  const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
    resolveSpec: () => ({
      ...editorSourceById(id)!,
      source: upstream,
      revision,
      reviewedPatchSha256: sha(dark),
      additionalReviewedPatches: [{ name: "Code", description: "", sha256: sha(code) }],
    }),
    env: { PATH: bin, INSTALL_LOG: log },
    basePatchesDir: () => tmp.path,
    freeBytes: async () => 10_000_000_000,
  });
  await editions.ensureTools(id, async () => true);
  await editions.prepare(id);
  const signal = new AbortController().signal;
  const change = (operation: "install" | "remove", text: string, name: string) => ({
    operation,
    patches: [{ id: id + ":" + sha(text), name, patch: text }],
    signal,
  });
  const served = async () =>
    (
      await NodeFSP.readFile(
        NodePath.join((await editions.activeDist(id))!.dir, "index.html"),
        "utf8",
      )
    )
      .split("\n")
      .filter((line) => line === "Dark" || line === "Code");
  await editions.applyReviewed(id, change("install", dark, "Dark"));
  await editions.applyReviewed(id, change("install", code, "Code"));
  expect(await served()).toEqual(["Dark", "Code"]);
  await editions.applyReviewed(id, change("remove", code, "Code"));
  expect(await served()).toEqual(["Dark"]);
  await editions.applyReviewed(id, change("install", code, "Code"));
  expect(await served()).toEqual(["Dark", "Code"]);
  expect((await editions.batchPatch(id, sha(code)))?.installed).toBe(true);

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const saved = await editions.activeDist(id);
  await NodeFSP.appendFile(NodePath.join(saved!.dir, "index.html"), "tampered");
  const fallback = await editions.activeDist(id);
  expect(fallback?.id).not.toBe(saved?.id);
  await editions.activeDist(id);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(saved!.id));
  warn.mockRestore();
});

it.each(["before", "during", "after", "before batch", "during batch"] as const)(
  "keeps an agent edit made %s two reviewed Gets and serves all three once it is saved",
  async (timing) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "excal-mix-"));
    const stock = ["top", "a", "b", "c", "Excalidraw", "d", "e", "f", "footer"];
    const { upstream, revision, bin, log } = await excalidrawBuildTools(
      tmp.path,
      stock.join("\n") + "\n",
    );
    const id = "excalidraw";
    const edit = (at: number, index: number, to: string) =>
      [
        "diff --git a/excalidraw-app/index.html b/excalidraw-app/index.html",
        "--- a/excalidraw-app/index.html",
        "+++ b/excalidraw-app/index.html",
        `@@ -${at + 1},4 +${at + 1},4 @@`,
        ...stock
          .slice(at, at + 4)
          .flatMap((text, i) => (i === index ? [`-${text}`, `+${to}`] : [` ${text}`])),
        "",
      ].join("\n");
    const dark = edit(0, 0, "Dark");
    const code = edit(5, 3, "Code");
    const sha = (text: string) => NodeCrypto.hash("sha256", text);
    await NodeFSP.mkdir(NodePath.join(tmp.path, "reviewed"));
    await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", revision + ".patch"), dark);
    await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", sha(code) + ".patch"), code);
    await NodeFSP.writeFile(log, "");
    // Runs once at the start of the next build, after the Get wrote its tree to the draft.
    let midBuild: (() => Promise<void>) | undefined;
    const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
      resolveSpec: () => ({
        ...editorSourceById(id)!,
        source: upstream,
        revision,
        reviewedPatchSha256: sha(dark),
        additionalReviewedPatches: [{ name: "Code", description: "", sha256: sha(code) }],
      }),
      env: { PATH: bin, INSTALL_LOG: log },
      basePatchesDir: () => tmp.path,
      freeBytes: async () => {
        const run = midBuild;
        midBuild = undefined;
        await run?.();
        return 10_000_000_000;
      },
      diskPollMs: 600_000,
    });
    await editions.ensureTools(id, async () => true);
    const workspace = await editions.prepare(id);
    const entry = NodePath.join(workspace, "excalidraw-app/index.html");
    // The agent's toolbar change, written straight into the draft as agent edits are.
    const toolbar = async () =>
      NodeFSP.writeFile(
        entry,
        (await NodeFSP.readFile(entry, "utf8")).replace(
          "\nExcalidraw\n",
          "\nExcalidraw\nToolbar\n",
        ),
      );
    const signal = new AbortController().signal;
    const get = (text: string, name: string) =>
      editions.applyReviewed(id, {
        operation: "install",
        patches: [{ id: id + ":" + sha(text), name, patch: text }],
        signal,
      });
    const marked = (text: string) =>
      text.split("\n").filter((line) => ["Dark", "Toolbar", "Code"].includes(line));
    const served = async () =>
      marked(
        await NodeFSP.readFile(
          NodePath.join((await editions.activeDist(id))!.dir, "index.html"),
          "utf8",
        ),
      );

    if (timing.startsWith("before")) await toolbar();
    if (timing.startsWith("during")) midBuild = toolbar;
    if (timing === "before batch") {
      // A second edit arrives after the first has already forced a private build.
      midBuild = async () => {
        const text = await NodeFSP.readFile(entry, "utf8");
        await NodeFSP.writeFile(entry, text.replace("Toolbar", "Toolbar\nBadge"));
      };
    }
    if (timing.endsWith("batch")) {
      const items = [dark, code].map((patch) => ({
        appId: id,
        id: id + ":" + sha(patch),
        patch,
        name: patch === dark ? "Dark" : "Code",
        description: "",
        installed: false,
        canUndo: false,
      }));
      const installer = createReviewedInstaller({
        catalog: async () => items,
        prepare: async () => {},
        freeBytes: async () => 10_000_000_000,
        apply: async (app, change) => {
          await editions.applyReviewed(app, change);
        },
      });
      try {
        await installer.handle(
          "reviewedInstall",
          items.map((item) => item.id),
        );
        await installer.idle(id);
        expect(items.every((item) => item.installed)).toBe(true);
      } finally {
        await installer.close();
      }
    } else {
      await get(dark, "Dark");
      await get(code, "Code");
    }
    expect(midBuild).toBeUndefined();
    if (timing === "after") await toolbar();
    // A Get never activates unsaved draft work, and never drops it either.
    expect(await served()).toEqual(["Dark", "Code"]);
    const live = await NodeFSP.readFile(entry, "utf8");
    expect(marked(live)).toEqual(["Dark", "Toolbar", "Code"]);
    if (timing === "before batch") {
      expect(live.match(/Badge/g)).toHaveLength(1);
      expect(await editions.diff(id)).toContain("+Badge");
    }

    await editions.preview(id, await editions.diff(id));
    await editions.save(id);
    expect(await editions.diff(id)).toBe("");
    expect(await served()).toEqual(["Dark", "Toolbar", "Code"]);
    expect((await editions.batchPatch(id, sha(dark)))?.installed).toBe(true);
    expect((await editions.batchPatch(id, sha(code)))?.installed).toBe(true);
  },
);

it("installs Excalidraw without example apps and rebuilds the reviewed source on repeat previews", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "excal-build-"));
  const { upstream, revision, bin, log } = await excalidrawBuildTools(tmp.path);
  const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
    resolveSpec: () => ({ ...editorSourceById("excalidraw")!, source: upstream, revision }),
    env: { PATH: bin, INSTALL_LOG: log },
    basePatchesDir: () => undefined,
  });
  await editions.ensureTools("excalidraw", async () => true);
  const workspace = await editions.prepare("excalidraw");
  const entry = NodePath.join(workspace, "excalidraw-app/index.html");
  await NodeFSP.writeFile(entry, "Excalidraw pending\n");
  const pending = await editions.diff("excalidraw");
  await expect(editions.preview("excalidraw", pending)).rejects.toThrow("install interrupted");
  expect(await editions.diff("excalidraw")).toBe(pending);
  expect((await editions.status("excalidraw")).coldBuild).toBe(true);

  const appDir = NodePath.dirname(workspace);
  const stage = async (pid: number) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(appDir, `.node-install-${pid}-`));
    const { dev, ino } = await NodeFSP.lstat(dir, { bigint: true });
    await NodeFSP.mkdir(NodePath.join(dir, "node_modules"));
    return {
      dir,
      marker: NodePath.join(dir, `${NodePath.basename(dir)}.${dev}.${ino}.publishing`),
    };
  };
  const abandoned = await stage(2147483647);
  const live = await stage(process.pid);
  const unmarked = await stage(2147483647);
  const replaced = await stage(2147483647);
  for (const install of [abandoned, live, replaced]) {
    await NodeFSP.writeFile(install.marker, "");
  }
  await NodeFSP.rename(replaced.dir, replaced.dir + ".old");
  await NodeFSP.cp(replaced.dir + ".old", replaced.dir, { recursive: true });

  for (const title of ["Excalidraw first", "Excalidraw second"]) {
    await NodeFSP.writeFile(entry, title + "\n");
    const patch = await editions.diff("excalidraw");
    const { distDir } = await editions.preview("excalidraw", patch);
    expect(await NodeFSP.readFile(NodePath.join(distDir, "index.html"), "utf8")).toContain(title);
    expect(await editions.diff("excalidraw")).toBe(patch);
  }
  await expect(NodeFSP.lstat(abandoned.dir)).rejects.toMatchObject({ code: "ENOENT" });
  for (const install of [live, unmarked, replaced]) {
    expect((await NodeFSP.lstat(NodePath.join(install.dir, "node_modules"))).isDirectory()).toBe(
      true,
    );
  }
  expect(await NodeFSP.readFile(log, "utf8")).toBe("interrupted\ninstalled\n");
  expect((await editions.status("excalidraw")).coldBuild).toBe(false);
  expect(
    await NodeFSP.readFile(NodePath.join(workspace, "examples/next/package.json"), "utf8"),
  ).toBe("{}");
});

it("repairs Excalidraw's missing or truncated build tools without losing the previous preview", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "excal-repair-"),
  );
  const { editions, workspace, entry, log, installs } = await excalidrawWithDeps(tmp.path);
  await NodeFSP.writeFile(entry, "Excalidraw second\n");
  const reviewed = await editions.diff("excalidraw");
  await editions.preview("excalidraw", reviewed);
  const launcher = NodePath.join(workspace, "node_modules/vite/bin/vite.js");
  const cli = NodePath.join(workspace, "node_modules/vite/dist/node/cli.js");
  await NodeFSP.unlink(launcher);
  expect((await editions.status("excalidraw")).coldBuild).toBe(true);
  const previous = await editions.activeDist("excalidraw");
  expect(previous?.preview).toBe(true);
  await NodeFSP.writeFile(log + ".fail", "");
  await expect(editions.preview("excalidraw", reviewed)).rejects.toThrow("repair interrupted");
  expect(await editions.activeDist("excalidraw")).toEqual(previous);
  expect(await editions.diff("excalidraw")).toBe(reviewed);
  expect(
    await NodeFSP.readFile(NodePath.join(workspace, "node_modules/.yarn-integrity"), "utf8"),
  ).toBe("");
  await NodeFSP.unlink(log + ".fail");
  await NodeFSP.writeFile(log + ".incomplete", "");
  await expect(editions.preview("excalidraw", reviewed)).rejects.toThrow("incomplete");
  expect(await editions.activeDist("excalidraw")).toEqual(previous);
  await NodeFSP.unlink(log + ".incomplete");
  const repaired = await editions.preview("excalidraw", reviewed);
  expect(await NodeFSP.readFile(NodePath.join(repaired.distDir, "index.html"), "utf8")).toContain(
    "Excalidraw second",
  );
  expect(await editions.diff("excalidraw")).toBe(reviewed);
  expect((await editions.status("excalidraw")).coldBuild).toBe(false);
  for (const damage of [
    () => NodeFSP.unlink(cli),
    () => NodeFSP.truncate(launcher),
    () => NodeFSP.truncate(cli),
  ]) {
    await damage();
    expect((await editions.status("excalidraw")).coldBuild).toBe(true);
    await editions.preview("excalidraw", reviewed);
    expect((await editions.status("excalidraw")).coldBuild).toBe(false);
  }
  await editions.preview("excalidraw", reviewed);
  // One initial install, one incomplete repair, and four successful repairs.
  expect(await installs()).toBe(6);
  await editions.save("excalidraw");
});

it("distinguishes Excalidraw source errors from missing native dependencies across a restart", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "excal-diagnostics-"),
  );
  const { editions, makeEditions, workspace, entry, log, installs } = await excalidrawWithDeps(
    tmp.path,
  );
  const saved = await editions.activeDist("excalidraw");
  await NodeFSP.writeFile(entry, "Excalidraw staged\n");
  await git(workspace, ["add", "excalidraw-app/index.html"]);
  await NodeFSP.writeFile(entry, "Excalidraw changed\n");
  const draft = await editions.diff("excalidraw");
  const index = NodePath.join(workspace, ".git/index");
  const staged = await NodeFSP.readFile(index);
  const failure = log + ".error";
  const binding = NodePath.join(workspace, "node_modules/@fixture/native/binding.node");
  for (const diagnostic of [
    "SyntaxError: invalid source",
    "Cannot find module './missing'\n    at /node_modules/vite/index.js",
    `Cannot find module '${entry}.node'\n  code: 'MODULE_NOT_FOUND'`,
    `Cannot find module '${binding}'\n  code: 'MODULE_NOT_FOUND'`,
  ]) {
    await NodeFSP.writeFile(failure, diagnostic);
    await expect(editions.preview("excalidraw", draft)).rejects.toThrow("node failed");
    expect((await editions.status("excalidraw")).coldBuild).toBe(false);
  }

  await NodeFSP.unlink(binding);
  await NodeFSP.writeFile(
    failure,
    "Error: Cannot find module @fixture/native.\n" +
      `  [cause]: Error: Cannot find module '${binding}'. Please verify that the package.json has a valid "main" entry\n` +
      `    at ${workspace}/node_modules/vite/node_modules/bundler/dist/native.js:45:10\n`.repeat(
        32,
      ) +
      "  code: 'MODULE_NOT_FOUND'\n",
  );
  await expect(editions.preview("excalidraw", draft)).rejects.toThrow("MODULE_NOT_FOUND");
  expect(await editions.activeDist("excalidraw")).toEqual(saved);
  expect(await installs()).toBe(1);
  await NodeFSP.unlink(failure);
  const reopened = makeEditions();
  expect((await reopened.status("excalidraw")).coldBuild).toBe(true);
  await reopened.preview("excalidraw", draft);
  expect(await NodeFSP.readFile(binding, "utf8")).toBe("binding\n");
  expect((await reopened.status("excalidraw")).coldBuild).toBe(false);
  await reopened.preview("excalidraw", draft);
  expect(await installs()).toBe(2);
  expect(await reopened.diff("excalidraw")).toBe(draft);
  expect(await NodeFSP.readFile(index)).toEqual(staged);
  expect(
    await NodeFSP.readFile(NodePath.join(workspace, "examples/next/package.json"), "utf8"),
  ).toBe("{}");
});

it.each([
  ["lightcraft", "001-export-memory.patch"],
  ["lightcraft", "002-toast-contrast.patch"],
  ["lightcraft", "003-export-downloads.patch"],
  ["pdfcraft", "001-web-save-and-export.patch"],
])("loads the bundled %s patch %s", async (id, name) => {
  const patch = await NodeFSP.readFile(
    new URL(`../../../../agent-native/upstream/mods/${id}/${name}`, import.meta.url),
    "utf8",
  );
  expect(validEditorPatch(editorSourceById(id)!, patch, "base")).toBe(true);
});

it("loads Excalidraw's keyboard history fixture only in the bundled base patch", async () => {
  const spec = editorSourceById("excalidraw")!;
  const bundled = await NodeFSP.readFile(
    new URL(
      "../../../../agent-native/upstream/mods/excalidraw/001-keyboard-undo.patch",
      import.meta.url,
    ),
    "utf8",
  );
  expect(validEditorPatch(spec, bundled, "base")).toBe(true);
  expect(validEditorPatch(spec, bundled)).toBe(false);
  expect(
    validEditorPatch(
      spec,
      bundled.replaceAll("regressionTests.test.tsx.snap", "another.snap"),
      "base",
    ),
  ).toBe(false);
});

it("enforces Excalidraw allowlist and supports prepare, preview, keep, cold reopen, and rollback to hosted fallback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "excal-src-"));
  const upstreamDir = NodePath.join(tmp.path, "excalidraw-upstream");
  const binDir = NodePath.join(tmp.path, "bin");
  const storeRoot = NodePath.join(tmp.path, "store");
  const pkgRoot = NodePath.join(tmp.path, "packages");
  await NodeFSP.mkdir(binDir, { recursive: true });
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(binDir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await writeFixtureGit(binDir);
  await writeExe("node", `echo "v22.24.0"`);
  await writeExe("yarn", `if [ "$1" = "--version" ]; then echo 1.22.22; else exec node -v; fi`);

  const rev = await makeFixtureRepo(upstreamDir, {
    "package.json": `{"name":"excalidraw-monorepo"}\n`,
    "yarn.lock": "# lockfile\n",
    "excalidraw-app/index.html": `<!doctype html><head><title>Excalidraw</title><script>window.EXCALIDRAW_ASSET_PATH=["https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/","/"];</script><link rel="preload" href="https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-a88b.woff2" as="font"/></head><body><div id="root"></div><script>var s=document.createElement("script");s.src="https://scripts.simpleanalyticscdn.com/latest.js";</script></body>\n`,
    "packages/excalidraw/components/Actions.tsx": `export const toolbar = "stock";\n`,
    "packages/excalidraw/fonts/Assistant/Assistant-Regular.woff2": "woff2-reg",
    "packages/excalidraw/fonts/Assistant/Assistant-Medium.woff2": "woff2-med",
    "packages/excalidraw/fonts/Assistant/Assistant-SemiBold.woff2": "woff2-semi",
    "packages/excalidraw/fonts/Assistant/Assistant-Bold.woff2": "woff2-bold",
  });

  const snapshot = "packages/excalidraw/tests/__snapshots__/regressionTests.test.tsx.snap";
  const spec: EditorSourceSpec = {
    kind: "node-vite",
    ...drawingCapabilities,
    baseOnlyPaths: [snapshot],
    id: "excalidraw",
    name: "Excalidraw",
    source: upstreamDir,
    version: "0.18.1",
    revision: rev,
    webDir: "excalidraw-app",
    nodeMajor: 22,
    yarnVersion: "1.22.22",
    entryMarker: "excalidraw",
    editableRoots: ["excalidraw-app/", "packages/excalidraw/"],
  };

  // Patch allowlist checks: allow TypeScript/React in packages/excalidraw and excalidraw-app; block manifests/configs/build outputs.
  const validCodeWindowDiff = [
    "diff --git a/packages/excalidraw/element/codeWindow.ts b/packages/excalidraw/element/codeWindow.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/packages/excalidraw/element/codeWindow.ts",
    "@@ -0,0 +1 @@",
    `+export const CODE_WINDOW_META_KEY = "codeWindow";`,
    "",
  ].join("\n");
  expect(validEditorPatch(spec, validCodeWindowDiff)).toBe(true);

  const baseDir = NodePath.join(tmp.path, "base");
  const basePatch = validCodeWindowDiff
    .replaceAll("packages/excalidraw/element/codeWindow.ts", snapshot)
    .replace('export const CODE_WINDOW_META_KEY = "codeWindow";', "history");
  expect(validEditorPatch(spec, basePatch)).toBe(false);
  await NodeFSP.mkdir(baseDir);
  await NodeFSP.writeFile(NodePath.join(baseDir, "history.patch"), basePatch);

  for (const forbidden of [
    "package.json",
    "excalidraw-app/package.json",
    "excalidraw-app/vite.config.mts",
    "packages/excalidraw/tsconfig.json",
    "excalidraw-app/build/index.html",
    "scripts/release.js",
  ]) {
    const blocked = [
      `diff --git a/${forbidden} b/${forbidden}`,
      `--- a/${forbidden}`,
      `+++ b/${forbidden}`,
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    expect(validEditorPatch(spec, blocked)).toBe(false);
  }

  const makeEditions = () =>
    createEditorSourceEditions(storeRoot, {
      resolveSpec: (id) => (id === "excalidraw" ? spec : undefined),
      basePatchesDir: () => baseDir,
      env: { PATH: binDir },
      buildCommand: async ({ workspace, distDir }) => {
        await NodeFSP.mkdir(NodePath.join(distDir, "assets"), { recursive: true });
        const html = await NodeFSP.readFile(
          NodePath.join(workspace, "excalidraw-app/index.html"),
          "utf8",
        );
        const actions = await NodeFSP.readFile(
          NodePath.join(workspace, "packages/excalidraw/components/Actions.tsx"),
          "utf8",
        );
        await NodeFSP.writeFile(NodePath.join(distDir, "index.html"), html);
        await NodeFSP.writeFile(
          NodePath.join(distDir, "assets/index-test.css"),
          '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Regular.woff2) format("woff2"),url(./Assistant-Regular.woff2) format("woff2");font-weight:400}@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Medium.woff2) format("woff2"),url(./Assistant-Medium.woff2) format("woff2");font-weight:500}',
        );
        await NodeFSP.writeFile(NodePath.join(distDir, "bundle.js"), actions);
      },
    });

  let editions = makeEditions();
  const packages = createLauncherPackages(pkgRoot, "t3code-dev://app", [], () => 1000, {
    resolveEdition: async (id) => {
      const active = await editions.activeDist(id);
      return active ? { dir: active.dir, id: active.id } : undefined;
    },
  });

  try {
    // Before setup, no local edition is mounted -> 404 (caller keeps hosted https://excalidraw.com/ fallback).
    expect(
      (await packages.serve(new Request("t3code-dev://excalidraw.artcraft.invalid/"))).status,
    ).toBe(404);

    await editions.ensureTools("excalidraw", async () => true);
    const ws = await editions.prepare("excalidraw");
    expect(await NodeFSP.readFile(NodePath.join(ws, snapshot), "utf8")).toBe("history\n");
    expect(await editions.diff("excalidraw")).toBe("");
    await NodeFSP.writeFile(
      NodePath.join(ws, "packages/excalidraw/components/Actions.tsx"),
      `export const toolbar = "code-window";\n`,
    );
    const patch = await editions.diff("excalidraw");
    expect(patch).toContain("code-window");

    const guide = await NodeFSP.readFile(NodePath.join(ws, ".agent-native-mod-guide.md"), "utf8");
    expect(guide).toContain(".snap");
    const extra = NodePath.join(ws, "excalidraw-app/MobileMenu.test.tsx.snap");

    // Preview builds and serves on the isolated local origin under strict CSP with bundled local fonts and no tracking.
    const built = await editions.preview("excalidraw", patch);
    await NodeFSP.writeFile(extra, "updated snapshot\n");
    await expect(editions.preview("excalidraw", patch)).rejects.toThrow("MobileMenu.test.tsx.snap");
    expect((await editions.activeDist("excalidraw"))?.dir).toBe(built.distDir);
    await expect(editions.save("excalidraw")).rejects.toThrow("MobileMenu.test.tsx.snap");
    await NodeFSP.rm(extra);
    const previewHtmlRes = await packages.serve(
      new Request("t3code-dev://excalidraw.artcraft.invalid/"),
    );
    expect(previewHtmlRes.status).toBe(200);
    const previewHtml = await previewHtmlRes.text();
    expect(previewHtml).not.toContain("simpleanalyticscdn.com");
    expect(previewHtml).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
    expect(previewHtml).toContain('window.EXCALIDRAW_ASSET_PATH = ["./"]');
    const previewCssRes = await packages.serve(
      new Request("t3code-dev://excalidraw.artcraft.invalid/assets/index-test.css"),
    );
    expect(previewCssRes.status).toBe(200);
    expect(await previewCssRes.text()).toContain(
      'url(../fonts/Assistant/Assistant-Medium.woff2) format("woff2")',
    );
    const mediumFontRes = await packages.serve(
      new Request(
        "t3code-dev://excalidraw.artcraft.invalid/fonts/Assistant/Assistant-Medium.woff2",
      ),
    );
    expect(mediumFontRes.status).toBe(200);
    expect(await mediumFontRes.text()).toBe("woff2-med");
    // Localization happens strictly on dist/ and never mutates the user's git workspace.
    expect(await editions.diff("excalidraw")).toBe(patch);
    const previewRes = await packages.serve(
      new Request("t3code-dev://excalidraw.artcraft.invalid/bundle.js"),
    );
    expect(previewRes.status).toBe(200);
    expect(await previewRes.text()).toContain("code-window");

    // Keep + cold reopen (new manager instance) preserves the built local edition.
    await editions.save("excalidraw");
    editions = makeEditions();
    const coldRes = await packages.serve(
      new Request("t3code-dev://excalidraw.artcraft.invalid/bundle.js"),
    );
    expect(coldRes.status).toBe(200);
    expect(await coldRes.text()).toContain("code-window");

    // Roll back to stock clears the local edition cleanly (404 -> hosted fallback) and restores the workspace.
    const rolled = await editions.rollback("excalidraw");
    expect(rolled.saved).toBe(false);
    expect(await editions.diff("excalidraw")).toBe("");
    expect(
      (await packages.serve(new Request("t3code-dev://excalidraw.artcraft.invalid/"))).status,
    ).toBe(404);
  } finally {
    packages.close();
  }
});

it("registers managed PdfCraft 0.23.2 rust-trunk source spec and enforces editable patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("pdfcraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.23.2");
  expect(spec?.revision).toBe("1955e5635f37405e001a086eb00f06762d3296a7");
  expect(isSourceEditableEditor("pdfcraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust-trunk pdfcraft spec");
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.minRustMinor).toBe(95);
  expect(spec.fontsRevision).toBe("b076417b5880bd4154bd22f00695b1d28c6bea83");
  expect(spec.i18nRevision).toBe("866aff71dd63d8369eb100b9c432b5af1400c22a");
  expect(spec.canvasId).toBe("pdfcraft");

  const allowedPatch = [
    "diff --git a/crates/ocr/src/ocrs.rs b/crates/ocr/src/ocrs.rs",
    "--- a/crates/ocr/src/ocrs.rs",
    "+++ b/crates/ocr/src/ocrs.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/apps/pdfcraft-web/Trunk.toml b/apps/pdfcraft-web/Trunk.toml",
    "--- a/apps/pdfcraft-web/Trunk.toml",
    "+++ b/apps/pdfcraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("registers managed GridCraft 0.20.0 rust-trunk source spec and enforces editable patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("gridcraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.20.0");
  expect(spec?.revision).toBe("fc9fd456b70041e7beced6d295085b83349c3ea3");
  expect(isSourceEditableEditor("gridcraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust-trunk gridcraft spec");
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.minRustMinor).toBe(95);
  expect(spec.fontsRevision).toBe("b076417b5880bd4154bd22f00695b1d28c6bea83");
  expect(spec.canvasId).toBe("gridcraft_canvas");
  const bundled = await NodeFSP.readFile(
    new URL(
      "../../../../agent-native/upstream/mods/gridcraft/001-total-row-refuse-occupied.patch",
      import.meta.url,
    ),
    "utf8",
  );
  expect(validEditorPatch(spec, bundled, "base")).toBe(true);

  const allowedPatch = [
    "diff --git a/crates/engine/src/cmd/data/unpivot.rs b/crates/engine/src/cmd/data/unpivot.rs",
    "--- a/crates/engine/src/cmd/data/unpivot.rs",
    "+++ b/crates/engine/src/cmd/data/unpivot.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/apps/gridcraft-web/Trunk.toml b/apps/gridcraft-web/Trunk.toml",
    "--- a/apps/gridcraft-web/Trunk.toml",
    "+++ b/apps/gridcraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("registers managed NoteCraft 0.0.42 and MailCraft 0.19.0 rust-trunk specs and enforces patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");

  const notecraft = editorSourceById("notecraft");
  expect(notecraft?.kind).toBe("rust-trunk");
  expect(notecraft?.version).toBe("0.0.42");
  expect(notecraft?.revision).toBe("54e9c1ff76c9c4844569d90e18003cf6104edfe5");
  expect(isSourceEditableEditor("notecraft")).toBe(true);
  if (!notecraft || notecraft.kind !== "rust-trunk") {
    throw new Error("Expected rust-trunk notecraft spec");
  }
  expect(notecraft.wasmBindgen).toBe("0.2.129");
  expect(notecraft.minRustMinor).toBe(95);
  expect(notecraft.canvasId).toBe("notecraft_canvas");

  const notecraftBasePatch = await NodeFSP.readFile(
    NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods/notecraft/001-web-build.patch",
    ),
    "utf8",
  );
  expect(validEditorPatch(notecraft, notecraftBasePatch, "base")).toBe(true);
  expect(validEditorPatch(notecraft, notecraftBasePatch, "mod")).toBe(false);

  const notecraftAllowed = [
    "diff --git a/crates/store/src/backlinks.rs b/crates/store/src/backlinks.rs",
    "--- a/crates/store/src/backlinks.rs",
    "+++ b/crates/store/src/backlinks.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(notecraft, notecraftAllowed)).toBe(true);

  const mailcraft = editorSourceById("mailcraft");
  expect(mailcraft?.kind).toBe("rust-trunk");
  expect(mailcraft?.version).toBe("0.19.0");
  expect(mailcraft?.revision).toBe("04be4d35179ec6f015729dfd952b5d5ad43f08c3");
  expect(isSourceEditableEditor("mailcraft")).toBe(true);
  if (!mailcraft || mailcraft.kind !== "rust-trunk") {
    throw new Error("Expected rust-trunk mailcraft spec");
  }
  expect(mailcraft.wasmBindgen).toBe("0.2.129");
  expect(mailcraft.minRustMinor).toBe(95);
  expect(mailcraft.canvasId).toBe("mailcraft_canvas");

  const mailcraftAllowed = [
    "diff --git a/crates/ui-egui/src/mail_view/split_inbox.rs b/crates/ui-egui/src/mail_view/split_inbox.rs",
    "--- a/crates/ui-egui/src/mail_view/split_inbox.rs",
    "+++ b/crates/ui-egui/src/mail_view/split_inbox.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const mailcraftBlocked = [
    "diff --git a/apps/mailcraft-web/Trunk.toml b/apps/mailcraft-web/Trunk.toml",
    "--- a/apps/mailcraft-web/Trunk.toml",
    "+++ b/apps/mailcraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(mailcraft, mailcraftAllowed)).toBe(true);
  expect(validEditorPatch(mailcraft, mailcraftBlocked)).toBe(false);
});

it("registers managed VectorCraft 0.25.3 rust-trunk source spec and enforces editable patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("vectorcraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.25.3");
  expect(spec?.revision).toBe("c390b247d77ec5ee50ac5e2bde6acb41c7fa8b9d");
  expect(isSourceEditableEditor("vectorcraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust-trunk vectorcraft spec");
  expect(spec.build).toBeUndefined();
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.minRustMinor).toBe(95);
  expect(spec.fontsRevision).toBe("16bbfc3d451fad51971ca3f2a28c1e69e279b67c");
  expect(spec.canvasId).toBe("vectorcraft_canvas");

  const allowedPatch = [
    "diff --git a/crates/ui-egui/src/panels/align_gaps.rs b/crates/ui-egui/src/panels/align_gaps.rs",
    "--- a/crates/ui-egui/src/panels/align_gaps.rs",
    "+++ b/crates/ui-egui/src/panels/align_gaps.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/apps/vectorcraft-web/Trunk.toml b/apps/vectorcraft-web/Trunk.toml",
    "--- a/apps/vectorcraft-web/Trunk.toml",
    "+++ b/apps/vectorcraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("registers managed LightCraft 0.23.0 rust source spec built by its own xtask bundler", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("lightcraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.23.0");
  expect(spec?.revision).toBe("4ddea79fae78d10b3d2b86ac108a26fa9ed01581");
  expect(isSourceEditableEditor("lightcraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust spec for lightcraft");
  expect(spec.build).toBe("xtask-web");
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.fontsRevision).toBe("b076417b5880bd4154bd22f00695b1d28c6bea83");
  expect(spec.canvasId).toBe("lightcraft_canvas");

  const allowedPatch = [
    "diff --git a/crates/ui-egui/src/panels/focus_peaking.rs b/crates/ui-egui/src/panels/focus_peaking.rs",
    "--- a/crates/ui-egui/src/panels/focus_peaking.rs",
    "+++ b/crates/ui-egui/src/panels/focus_peaking.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/xtask/src/web.rs b/xtask/src/web.rs",
    "--- a/xtask/src/web.rs",
    "+++ b/xtask/src/web.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("registers managed SolidCraft 0.62.0 rust-trunk source spec and enforces editable patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("solidcraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.62.0");
  expect(spec?.revision).toBe("dd93d97dabb9425838c3523bcd2a2a827ea37c09");
  expect(isSourceEditableEditor("solidcraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust-trunk solidcraft spec");
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.minRustMinor).toBe(95);
  expect(spec.fontsRevision).toBe("b076417b5880bd4154bd22f00695b1d28c6bea83");
  expect(spec.canvasId).toBe("solidcraft_canvas");

  const allowedPatch = [
    "diff --git a/crates/engine/src/cmd/bed_fit.rs b/crates/engine/src/cmd/bed_fit.rs",
    "--- a/crates/engine/src/cmd/bed_fit.rs",
    "+++ b/crates/engine/src/cmd/bed_fit.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/apps/solidcraft-web/Trunk.toml b/apps/solidcraft-web/Trunk.toml",
    "--- a/apps/solidcraft-web/Trunk.toml",
    "+++ b/apps/solidcraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("registers managed TextureCraft 0.7.3 rust-trunk source spec and enforces editable patch boundaries", async () => {
  const { editorSourceById, isSourceEditableEditor } =
    await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("texturecraft");
  expect(spec?.kind).toBe("rust-trunk");
  expect(spec?.version).toBe("0.7.3");
  expect(spec?.revision).toBe("ba453860ff28cca2a571b95cebbe19753a8713e5");
  expect(isSourceEditableEditor("texturecraft")).toBe(true);
  if (!spec || spec.kind !== "rust-trunk") throw new Error("Expected rust-trunk texturecraft spec");
  expect(spec.wasmBindgen).toBe("0.2.129");
  expect(spec.minRustMinor).toBe(95);
  expect(spec.fontsRevision).toBe("aced4137c022f1f587624d48e81ec77e1914a9cc");
  expect(spec.canvasId).toBe("texturecraft_canvas");

  const allowedPatch = [
    "diff --git a/crates/ui-egui/src/seam_check.rs b/crates/ui-egui/src/seam_check.rs",
    "--- a/crates/ui-egui/src/seam_check.rs",
    "+++ b/crates/ui-egui/src/seam_check.rs",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  const blockedPatch = [
    "diff --git a/apps/texturecraft-web/Trunk.toml b/apps/texturecraft-web/Trunk.toml",
    "--- a/apps/texturecraft-web/Trunk.toml",
    "+++ b/apps/texturecraft-web/Trunk.toml",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
  expect(validEditorPatch(spec, allowedPatch)).toBe(true);
  expect(validEditorPatch(spec, blockedPatch)).toBe(false);
});

it("enforces HyperFrames Studio allowlist and supports prepare, preview, keep, cold reopen, and rollback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "hf-src-"));
  const upstreamDir = NodePath.join(tmp.path, "hyperframes-upstream");
  const binDir = NodePath.join(tmp.path, "bin");
  const storeRoot = NodePath.join(tmp.path, "long-profile-".repeat(10), "store");
  await NodeFSP.mkdir(binDir, { recursive: true });
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(binDir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await writeFixtureGit(binDir);
  await writeExe(
    "node",
    `if [ "$1" = "-v" ]; then echo v22.24.0; exit; fi
    /bin/mkdir -p "$4/assets"
    /bin/cp index.html "$4/index.html"
    /bin/cp src/components/panels/LinkedNarrationPanel.tsx "$4/assets/studio.js"`,
  );
  await writeExe(
    "bun",
    `if [ "$1" = "--version" ]; then echo 1.4.5; exit; fi
    if [ "$1" = "install" ]; then
      /bin/mkdir -p node_modules/vite/bin
      : > node_modules/vite/bin/vite.js
      exit
    fi
    exec "${process.execPath}" -e '
      const fs = require("node:fs");
      const tmp = require("node:os").tmpdir();
      const assert = require("node:assert/strict");
      assert.equal(fs.statSync(tmp).mode & 0o077, 0);
      fs.writeFileSync(process.env.TEMP_LOG, tmp);
      const dir = tmp + "/tsx-" + process.getuid();
      fs.mkdirSync(dir, { recursive: true });
      const socket = dir + "/" + process.pid + ".pipe";
      const server = require("node:net").createServer();
      server.listen(socket, () => {
        assert(fs.statSync(socket).isSocket());
        server.close();
      });
    '`,
  );

  const rev = await makeFixtureRepo(upstreamDir, {
    "package.json": `{"name":"hyperframes-monorepo"}\n`,
    "bun.lock": "# bun lockfile\n",
    "packages/studio/index.html": `<!doctype html><head><title>HyperFrames Studio</title></head><body><div id="root"></div></body>\n`,
    "packages/studio/src/components/panels/LinkedNarrationPanel.tsx": `export const mode = "stock";\n`,
    "packages/studio-server/src/index.ts": `export const server = "pinned";\n`,
  });

  const spec: EditorSourceSpec = {
    kind: "bun-vite",
    id: "hyperframes",
    name: "HyperFrames",
    source: upstreamDir,
    version: "0.10.42",
    revision: rev,
    webDir: "packages/studio",
    nodeMajor: 22,
    bunVersion: "1.4.5",
    entryMarker: "hyperframes",
    editableRoots: ["packages/studio/src/"],
    workspacePrereqFilters: ["@hyperframes/core"],
  };

  const validStudioDiff = [
    "diff --git a/packages/studio/src/utils/linkedNarration.ts b/packages/studio/src/utils/linkedNarration.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/packages/studio/src/utils/linkedNarration.ts",
    "@@ -0,0 +1 @@",
    `+export const WORD_TIMING_METHOD = "proportional-estimate";`,
    "",
  ].join("\n");
  expect(validEditorPatch(spec, validStudioDiff)).toBe(true);

  const bundledTimelinePatch = await NodeFSP.readFile(
    new URL(
      "../../../../agent-native/upstream/mods/hyperframes/001-timeline.patch",
      import.meta.url,
    ),
    "utf8",
  );
  expect(validEditorPatch(spec, bundledTimelinePatch)).toBe(true);

  for (const forbidden of [
    "package.json",
    "bun.lock",
    "bunfig.toml",
    "packages/studio/package.json",
    "packages/studio/vite.config.ts",
    "packages/studio/tsconfig.check.json",
    "packages/studio/dist/index.html",
    "packages/studio-server/src/index.ts",
    "packages/cli/src/server/studioServer.ts",
  ]) {
    const blocked = [
      `diff --git a/${forbidden} b/${forbidden}`,
      `--- a/${forbidden}`,
      `+++ b/${forbidden}`,
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    expect(validEditorPatch(spec, blocked)).toBe(false);
  }

  const tempLog = NodePath.join(tmp.path, "prereq-temp");
  const makeEditions = () =>
    createEditorSourceEditions(storeRoot, {
      resolveSpec: (id) => (id === "hyperframes" ? spec : undefined),
      env: { PATH: binDir, TEMP_LOG: tempLog },
    });

  let editions = makeEditions();
  expect(await editions.activeDist("hyperframes")).toBeUndefined();

  await editions.ensureTools("hyperframes", async () => true);
  const ws = await editions.prepare("hyperframes");
  await NodeFSP.writeFile(
    NodePath.join(ws, "packages/studio/src/components/panels/LinkedNarrationPanel.tsx"),
    `export const mode = "linked-narration-v2";\n`,
  );
  const patch = await editions.diff("hyperframes");
  expect(patch).toContain("linked-narration-v2");

  // Preview produces a verified separate frontend dist
  await editions.preview("hyperframes", patch);
  const buildTemp = await NodeFSP.readFile(tempLog, "utf8");
  await expect(NodeFSP.stat(buildTemp)).rejects.toMatchObject({ code: "ENOENT" });
  const previewDist = await editions.activeDist("hyperframes");
  expect(previewDist?.preview).toBe(true);
  expect(
    await NodeFSP.readFile(NodePath.join(previewDist!.dir, "assets/studio.js"), "utf8"),
  ).toContain("linked-narration-v2");

  // Keep + cold reopen retains the verified edition
  await editions.save("hyperframes");
  editions = makeEditions();
  const keptDist = await editions.activeDist("hyperframes");
  expect(keptDist?.preview).toBe(false);
  expect(
    await NodeFSP.readFile(NodePath.join(keptDist!.dir, "assets/studio.js"), "utf8"),
  ).toContain("linked-narration-v2");

  // Roll back clears activeDist back to unmodified stock and restores clean workspace
  const rolled = await editions.rollback("hyperframes");
  expect(rolled.saved).toBe(false);
  expect(await editions.activeDist("hyperframes")).toBeUndefined();
  expect(await editions.diff("hyperframes")).toBe("");
});

it("builds Squoosh from the reviewed tree, serves only /editor, and falls back to hosted on rollback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "squoosh test "),
  );
  const source = NodePath.join(tmp.path, "remote");
  const file = "src/client/initial-app/App/index.tsx";
  const webp = "src/features/encoders/webP/client/index.tsx";
  const stock = editorSourceById("squoosh")!;
  const revision = await makeFixtureRepo(source, {
    "rollup.config.js": "export default {};\n",
    ".gitignore": ".tmp/\nnode_modules/\n",
    [file]: "stock\n",
    [webp]: "quality 80\n",
    "src/shared/prerendered-app/Intro/index.tsx": "intro\n",
  });
  const patch = [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1 +1 @@",
    "-stock",
    "+batch",
    "",
  ].join("\n");
  for (const path of [
    "package.json",
    "rollup.config.js",
    "src/client/package-lock.json",
    "src/static-build/index.ts",
    "src/features/encoders/webP/client/extra.tsx",
    "src/features/encoders/webP/client/index.tsx.bak",
    "src/features/encoders/webP/worker/index.ts",
    "src/features/encoders/webP/client/package.json",
    "src/client/.npmrc",
    "src/client/build/index.js",
    "src/client/node_modules/index.js",
  ]) {
    expect(validEditorPatch(stock, patch.replaceAll(file, path))).toBe(false);
  }
  const spec = {
    ...stock,
    source,
    revision,
    reviewedPatchSha256: NodeCrypto.hash("sha256", patch),
  };
  const patches = NodePath.join(tmp.path, "mods");
  await NodeFSP.mkdir(NodePath.join(patches, "reviewed"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(patches, "reviewed", revision + ".patch"), patch);
  const bin = NodePath.join(tmp.path, "bin");
  const npmDir = NodePath.join(tmp.path, "lib/node_modules/npm/bin");
  await NodeFSP.mkdir(bin);
  await NodeFSP.mkdir(npmDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(npmDir, "npm-cli.js"), "");
  await writeFixtureGit(bin);
  await NodeFSP.writeFile(
    NodePath.join(bin, "node"),
    `#!/bin/sh
set -eu
case "$1" in
-v) echo v22.24.0 ;;
*/npm-cli.js)
  test "$2" = ci && test "$4" = --ignore-scripts || exit 1
  test ! -e .tmp/unreviewed
  test ! -e .git
  echo installed > installed ;;
node_modules/rollup/dist/bin/rollup)
  test -e installed
  test "$(cat ${file})" = batch
  mkdir -p .tmp/build/static/c
  echo '<title>Squoosh</title>batch' > .tmp/build/static/index.html
  cat ${webp} >> .tmp/build/static/index.html ;;
*) exit 1 ;;
esac\n`,
    { mode: 0o755 },
  );
  const make = () =>
    createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
      resolveSpec: (id) => (id === "squoosh" ? spec : undefined),
      basePatchesDir: () => patches,
      env: { PATH: bin + NodePath.delimiter + "/usr/bin:/bin" },
    });
  let editions = make();
  const packages = createLauncherPackages(
    NodePath.join(tmp.path, "pkg"),
    "t3code://app",
    [],
    Date.now,
    {
      resolveEdition: async (id) => (id === "squoosh" ? editions.activeDist(id) : undefined),
    },
  );
  const serve = (path: string, method = "GET") =>
    packages.serve(new Request("t3code://squoosh.artcraft.invalid" + path, { method }));
  try {
    expect((await serve("/editor")).status).toBe(404);
    await expect(editions.ensureTools("squoosh", async () => false)).rejects.toThrow("cancelled");
    await editions.ensureTools("squoosh", async () => true);
    const ws = await editions.prepare("squoosh");
    await NodeFSP.mkdir(NodePath.join(ws, ".tmp"));
    await NodeFSP.writeFile(NodePath.join(ws, ".tmp/unreviewed"), "local");
    const review = await editions.stageReviewed("squoosh");
    expect(review).toBe(await editions.diff("squoosh"));
    await editions.preview("squoosh", review);
    const editor = await serve("/editor?test=1");
    expect(editor.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await editor.text()).toContain("batch");
    const head = await serve("/editor", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Type")).toBe(editor.headers.get("Content-Type"));
    expect((await serve("/editor/x")).status).toBe(404);
    expect((await serve("/editor", "POST")).status).toBe(405);
    expect((await serve("/")).headers.get("Content-Security-Policy")).not.toContain(
      "'unsafe-eval'",
    );
    await editions.save("squoosh");
    editions = make();
    expect((await editions.status("squoosh")).saved).toBe(true);
    expect((await serve("/editor")).status).toBe(200);
    // A WebP preset is a follow-up edit to an already saved app.
    const guide = await NodeFSP.readFile(NodePath.join(ws, ".agent-native-mod-guide.md"), "utf8");
    expect(guide).toContain("`" + webp + "`");
    const control = NodePath.join(ws, webp);
    await NodeFSP.writeFile(control, "quality 75\n");
    const followUp = await editions.diff("squoosh", ws);
    expect(followUp).toContain("+quality 75");
    await editions.preview("squoosh", followUp);
    await editions.save("squoosh");
    editions = make();
    expect(await editions.diff("squoosh", ws)).toBe("");
    expect(await (await serve("/editor")).text()).toContain("quality 75");
    await editions.rollback("squoosh");
    expect(await NodeFSP.readFile(control, "utf8")).toBe("quality 80\n");
    expect(await (await serve("/editor")).text()).toContain("quality 80");
    await editions.rollback("squoosh");
    expect((await serve("/editor")).status).toBe(404);
    expect(await NodeFSP.readFile(NodePath.join(ws, file), "utf8")).toBe("stock\n");
    expect(await NodeFSP.readFile(NodePath.join(ws, ".tmp/unreviewed"), "utf8")).toBe("local");

    // Checking a follow-up must never undo an unrelated edit or discard a new file.
    const config = NodePath.join(ws, "rollup.config.js");
    const notes = NodePath.join(ws, "notes.txt");
    await NodeFSP.writeFile(config, "// local change");
    await NodeFSP.writeFile(notes, "keep me");
    await expect(editions.diff("squoosh", ws)).rejects.toThrow("rollup.config.js");
    expect(await NodeFSP.readFile(config, "utf8")).toBe("// local change");
    expect(await NodeFSP.readFile(notes, "utf8")).toBe("keep me");
  } finally {
    packages.close();
  }
});

it("installs the exact reviewed editor patch and restores stock on removal with one-step undo", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-editor-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const mgr = fixture.makeManager();
  const id = "figcraft";
  const entry = (await mgr.batchPatch(id))!;
  expect(entry.installed).toBe(false);
  await mgr.ensureReviewed(id, async () => true);
  await mgr.prepare(id);
  const change = {
    operation: "install" as const,
    patches: [{ id: "example", name: "Footer", patch: entry.text }],
    signal: new AbortController().signal,
  };
  await mgr.applyReviewed(id, change);
  const cold = fixture.makeManager();
  expect((await cold.batchPatch(id))?.installed).toBe(true);
  const dist = (await cold.activeDist(id))!;
  expect(await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8")).toContain(
    "Custom V1",
  );
  await cold.applyReviewed(id, { ...change, operation: "remove" });
  expect(await cold.activeDist(id)).toBeUndefined();
  expect((await cold.batchPatch(id))?.installed).toBe(false);
  await cold.applyReviewed(id, { ...change, operation: "undo" });
  expect(await cold.activeDist(id)).toEqual(dist);
  await NodeFSP.appendFile(fixture.reviewedFile, "changed");
  await expect(cold.applyReviewed(id, change)).rejects.toThrow("changed");

  await cold.remove(id);
  await expect(NodeFSP.stat(dist.dir)).rejects.toMatchObject({ code: "ENOENT" });
  await NodeFSP.writeFile(fixture.reviewedFile, entry.text);
  const relaunched = fixture.makeManager();
  expect(await relaunched.activeDist(id)).toBeUndefined();
  expect((await relaunched.batchPatch(id))?.installed).toBe(false);
});

it("installs a mod reviewed after this app shipped, and removes it, only from its checked copy", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "live-editor-"));
  const fixture = await createTestHarness(tmp.path);
  const id = "figcraft";
  const checked = new Map<string, string>();
  const make = () =>
    fixture.makeManager(
      fixture.buildCommand,
      undefined,
      undefined,
      undefined,
      undefined,
      async (_spec, digest) => checked.get(digest),
    );
  const mgr = make();
  const patch = fixture.earlierPatch.replace("Custom V0", "Live");
  const digest = NodeCrypto.hash("sha256", patch);
  // Unknown until the index lists it, and without text until its Get.
  expect(await mgr.batchPatch(id, digest)).toBeUndefined();
  expect(await mgr.batchPatch(id, digest, true)).toMatchObject({ text: "", installed: false });
  await mgr.ensureReviewed(id, async () => true);
  await mgr.prepare(id);
  const change = (text: string) => ({
    operation: "install" as const,
    patches: [{ id: id + ":" + digest, name: "Live", patch: text }],
    signal: new AbortController().signal,
  });
  await expect(mgr.applyReviewed(id, change(patch))).rejects.toThrow("changed");
  await expect(mgr.applyReviewed(id, change(""))).rejects.toThrow("changed");
  checked.set(digest, patch);
  await mgr.applyReviewed(id, change(patch));
  const cold = make();
  expect(await cold.batchPatch(id, digest)).toMatchObject({ text: patch, installed: true });
  const dist = (await cold.activeDist(id))!;
  expect(await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8")).toContain(
    "Live",
  );
  await cold.applyReviewed(id, { ...change(patch), operation: "remove" });
  expect((await cold.batchPatch(id, digest))?.installed).toBe(false);
  expect(await cold.activeDist(id)).toBeUndefined();
  await cold.applyReviewed(id, { ...change(patch), operation: "undo" });
  expect((await cold.batchPatch(id, digest))?.installed).toBe(true);
});

it("offers an installed earlier reviewed version an Update that replaces it in place", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-update-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const mgr = fixture.makeManager();
  const id = "figcraft";
  const current = (await mgr.batchPatch(id))!;
  const newId = id + ":" + NodeCrypto.hash("sha256", current.text);
  await mgr.ensureReviewed(id, async () => true);
  await mgr.prepare(id);
  const signal = new AbortController().signal;
  await mgr.applyReviewed(id, {
    operation: "install",
    patches: [{ id: "earlier", name: "Footer", patch: fixture.earlierPatch }],
    signal,
  });
  const cold = fixture.makeManager();
  const offered = (await cold.batchPatch(id))!;
  expect(offered.installed).toBe(true);
  expect(offered.text).toBe(fixture.earlierPatch);
  expect(offered.replacement).toEqual({ id: newId, patch: current.text });
  const update = {
    operation: "update" as const,
    patches: [
      { id: newId, name: "Footer", patch: offered.text, replacement: offered.replacement! },
    ],
    signal,
  };
  await expect(
    cold.applyReviewed(id, {
      ...update,
      patches: [{ ...update.patches[0]!, replacement: { id: newId, patch: "forged" } }],
    }),
  ).rejects.toThrow("changed");
  await cold.applyReviewed(id, update);
  const after = (await fixture.makeManager().batchPatch(id))!;
  expect(after.installed).toBe(true);
  expect(after.replacement).toBeUndefined();
  const dist = (await cold.activeDist(id))!;
  const bundle = await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8");
  expect(bundle).toContain("Custom V1");
  expect(bundle).not.toContain("Custom V0");
});

it.each(["update", "remove"] as const)(
  "can %s a saved Smooth brush v1 installation after restart",
  async (operation) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "brush-"));
    const dir = NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods/photocraft/photocraft-smooth-brush",
    );
    const previous = "93ffccfe304d4324114606ba76caa954d308a8e8d992e8b56a2bc2c4173059fb";
    const old = await NodeFSP.readFile(NodePath.join(dir, "previous", previous + ".patch"), "utf8");
    const current = await NodeFSP.readFile(NodePath.join(dir, "changes.patch"), "utf8");
    // Use the editor harness with the source lines shared by both packaged patches.
    const fixture = await createTestHarness(tmp.path, "Default", [old, current]);
    const name = "Smooth brush";
    const sha = await fixture.add(name, current, [old]);
    const id = "figcraft";
    const mgr = fixture.makeManager();
    await mgr.ensureReviewed(id, async () => true);
    await mgr.prepare(id);
    const signal = new AbortController().signal;
    await mgr.applyReviewed(id, {
      operation: "install",
      patches: [{ id: id + ":" + previous, name, patch: old }],
      signal,
    });

    const cold = fixture.makeManager();
    const offered = (await cold.batchPatch(id, sha))!;
    const target = id + ":" + sha;
    expect(offered.installed).toBe(true);
    expect(offered.text).toBe(old);
    expect(offered.replacement).toEqual({ id: target, patch: current });
    const item = { id: target, name, patch: offered.text };
    await cold.applyReviewed(id, {
      operation,
      patches: operation === "update" ? [{ ...item, replacement: offered.replacement! }] : [item],
      signal,
    });
    const after = (await fixture.makeManager().batchPatch(id, sha))!;
    expect(after.installed).toBe(operation === "update");
    expect(after.replacement).toBeUndefined();
  },
);

it("offers an installed earlier additional reviewed mod an Update that replaces it in place", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "additional-reviewed-update-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const v0Patch = [
    "diff --git a/apps/figcraft-web/src/web.rs b/apps/figcraft-web/src/web.rs",
    "--- a/apps/figcraft-web/src/web.rs",
    "+++ b/apps/figcraft-web/src/web.rs",
    "@@ -1 +1 @@",
    '-pub const TITLE: &str = "Stock";',
    '+pub const TITLE: &str = "Extra V0";',
    "",
  ].join("\n");
  const v1Patch = v0Patch.replace("Extra V0", "Extra V1");
  const v1Sha = await fixture.add("Extra mod", v1Patch, [v0Patch]);
  const mgr = fixture.makeManager();
  const id = "figcraft";
  const newId = id + ":" + v1Sha;
  await mgr.ensureReviewed(id, async () => true);
  await mgr.prepare(id);
  const signal = new AbortController().signal;
  await mgr.applyReviewed(id, {
    operation: "install",
    patches: [{ id: "extra-earlier", name: "Extra mod", patch: v0Patch }],
    signal,
  });

  const cold = fixture.makeManager();
  const offered = (await cold.batchPatch(id, v1Sha))!;
  expect(offered.installed).toBe(true);
  expect(offered.text).toBe(v0Patch);
  expect(offered.replacement).toEqual({ id: newId, patch: v1Patch });

  await cold.applyReviewed(id, {
    operation: "update",
    patches: [
      { id: newId, name: "Extra mod", patch: offered.text, replacement: offered.replacement! },
    ],
    signal,
  });

  const after = (await fixture.makeManager().batchPatch(id, v1Sha))!;
  expect(after.installed).toBe(true);
  expect(after.replacement).toBeUndefined();
});

it.each(["Default", "Old footer"])(
  "updates an earlier reviewed version on a cold launch over an older bundled base (%s)",
  async (earlierFooter) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "base-update-"),
    );
    const fixture = await createTestHarness(tmp.path, earlierFooter);
    const nativeFile = NodePath.join(tmp.path, "patches/001-native.patch");
    const native = await NodeFSP.readFile(nativeFile, "utf8");
    if (earlierFooter !== "Default") {
      await NodeFSP.writeFile(
        nativeFile,
        native.replace(
          ' pub const FOOTER: &str = "Default";',
          '-pub const FOOTER: &str = "Default";\n+pub const FOOTER: &str = "Old footer";',
        ),
      );
    }
    const id = "figcraft";
    const mgr = fixture.makeManager();
    await mgr.ensureReviewed(id, async () => true);
    await mgr.prepare(id);
    await mgr.applyReviewed(id, {
      operation: "install",
      patches: [
        { id: "earlier", name: "Footer", patch: fixture.earlierPatch },
        { id: "other", name: "Title", patch: (await mgr.batchPatch(id, fixture.extra))!.text },
      ],
      signal: new AbortController().signal,
    });
    await NodeFSP.writeFile(nativeFile, native);
    await addBundledPatch(tmp.path, "crates/ui-egui/src/defaults.rs");
    const cold = fixture.makeManager();
    const offered = (await cold.batchPatch(id))!;
    expect(offered).toMatchObject({ installed: true, text: fixture.earlierPatch });
    await cold.applyReviewed(id, {
      operation: "update",
      patches: [
        {
          id: offered.replacement!.id,
          name: "Footer",
          patch: offered.text,
          replacement: offered.replacement!,
        },
      ],
      signal: new AbortController().signal,
    });
    const reopened = fixture.makeManager();
    expect(await reopened.batchPatch(id)).toMatchObject({ installed: true });
    expect((await reopened.batchPatch(id))?.replacement).toBeUndefined();
    expect((await reopened.status(id)).updatePending).toBeUndefined();
    const dist = (await reopened.activeDist(id))!;
    const bundle = await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8");
    expect(bundle).toContain("Custom V1");
    expect(bundle).not.toContain("Custom V0");
    expect((await reopened.batchPatch(id, fixture.extra))?.installed).toBe(true);
    // An update that fits the new base keeps its own Undo.
    if (earlierFooter === "Default")
      expect((await reopened.batchPatch(id))?.undo).toEqual([offered.replacement!.id]);
    await reopened.rollback(id);
    expect(await reopened.batchPatch(id)).toMatchObject({
      installed: true,
      text: fixture.earlierPatch,
    });
  },
);

it.each(["the same version", "a newer version"])(
  "takes over a downloaded mod when the next Desktop ships %s",
  async (next) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "live-takeover-"),
    );
    const fixture = await createTestHarness(tmp.path);
    const id = "figcraft";
    const menu = (footer: string) =>
      [
        "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
        "--- a/crates/ui-egui/src/menus.rs",
        "+++ b/crates/ui-egui/src/menus.rs",
        "@@ -1,2 +1,2 @@",
        ' pub const MENU: &str = "Edit copy in PhotoCraft";',
        '-pub const FOOTER: &str = "Default";',
        `+pub const FOOTER: &str = "${footer}";`,
        "",
      ].join("\n");
    const live = menu("Live one");
    const liveSha = NodeCrypto.hash("sha256", live);
    const open = () =>
      fixture.makeManager(
        fixture.buildCommand,
        undefined,
        undefined,
        undefined,
        undefined,
        async (_, digest) => (digest === liveSha ? live : undefined),
      );
    const signal = new AbortController().signal;
    const mgr = open();
    await mgr.ensureReviewed(id, async () => true);
    await mgr.prepare(id);
    const extra = (await mgr.batchPatch(id, fixture.extra))!.text;
    await mgr.applyReviewed(id, {
      operation: "install",
      patches: [
        { id: id + ":" + liveSha, name: "Live", patch: live },
        { id: id + ":" + fixture.extra, name: "Title", patch: extra },
      ],
      signal,
    });
    const bundle = async (manager: typeof mgr) =>
      NodeFSP.readFile(
        NodePath.join((await manager.activeDist(id))!.dir, "figcraft-web.js"),
        "utf8",
      );
    expect(await bundle(mgr)).toContain("Live one");

    // The next Desktop has the mod inside, and the downloaded copy is still on this Mac.
    const same = next === "the same version";
    const shipped = await fixture.add("Live", same ? live : menu("Shipped two"));
    const earlier = same ? [] : [liveSha];
    const desktop = open();
    const row = (await desktop.batchPatch(id, shipped, false, earlier))!;
    expect(row).toMatchObject({ installed: true, text: live });
    if (same) expect(row.replacement).toBeUndefined();
    else {
      expect(await bundle(desktop)).toContain("Live one");
      await desktop.applyReviewed(id, {
        operation: "update",
        patches: [
          { id: row.replacement!.id, name: "Live", patch: live, replacement: row.replacement! },
        ],
        signal,
      });
      expect(await bundle(desktop)).toContain("Shipped two");
      expect((await open().batchPatch(id, liveSha))?.installed).toBe(false);
    }
    const reopened = open();
    const current = (await reopened.batchPatch(id, shipped, false, earlier))!;
    expect(current.installed).toBe(true);
    expect(current.replacement).toBeUndefined();
    expect((await reopened.batchPatch(id, fixture.extra))?.installed).toBe(true);
    await reopened.applyReviewed(id, {
      operation: "remove",
      patches: [{ id: id + ":" + shipped, name: "Live", patch: current.text }],
      signal,
    });
    expect(await bundle(reopened)).toContain('"Default"');
    expect((await reopened.batchPatch(id, shipped, false, earlier))?.installed).toBe(false);
    expect((await reopened.batchPatch(id, fixture.extra))?.installed).toBe(true);
  },
);

it("recovers only the interrupted chat's exact save after a restart", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "draft-resume-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const id = "figcraft";
  const marker = NodePath.join(tmp.path, "store", id, "interrupted-save");
  let persisted = "";
  const writer = fixture.makeManager(async () => {
    // Capture the state a hard exit leaves on disk, before normal error cleanup.
    persisted = await NodeFSP.readFile(marker, "utf8");
    throw new Error("interrupted");
  });
  await writer.ensureTools(id, async () => true);
  const workspace = await writer.prepare(id);
  const file = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  await NodeFSP.appendFile(file, "// one button\n");
  const patch = await writer.diff(id);
  const chat = "local:chat";
  const retry = { thread: chat, resume: true };
  await expect(writer.applyDraft(id, workspace, patch, { thread: chat })).rejects.toThrow(
    "interrupted",
  );
  expect(persisted).toMatch(/^[a-f0-9]{64}$/);
  const cold = fixture.makeManager();
  const canResume = async (thread = chat) =>
    (await cold.draft(id, workspace, thread)).interruptedSave;
  expect(await canResume()).toBe(false);
  await NodeFSP.writeFile(marker, persisted);
  expect(await canResume()).toBe(true);
  expect(await canResume("other:chat")).toBe(false);
  await expect(
    cold.applyDraft(id, workspace, patch, { ...retry, thread: "other:chat" }),
  ).rejects.toThrow("interrupted save");
  const original = await NodeFSP.readFile(file);
  await NodeFSP.appendFile(file, "// unrelated edit\n");
  expect(await canResume()).toBe(false);
  await expect(cold.applyDraft(id, workspace, await cold.diff(id), retry)).rejects.toThrow(
    "interrupted save",
  );
  await NodeFSP.writeFile(file, original);
  await cold.applyDraft(id, workspace, patch, retry);
  expect(await cold.diff(id)).toBe("");
  await expect(NodeFSP.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps the running edition usable until the exact agent draft builds, then permits rollback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "draft-apply-"));
  const fixture = await createTestHarness(tmp.path);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const mgr = fixture.makeManager(async (input) => {
    started.resolve();
    await finish.promise;
    await fixture.buildCommand(input);
  });
  const id = "figcraft";
  const initial = fixture.makeManager();
  await initial.ensureTools(id, async () => true);
  const workspace = await initial.prepare(id);
  const first = await initial.stageReviewed(id);
  await initial.preview(id, first);
  await initial.save(id);
  const previous = await mgr.activeDist(id);
  const path = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  await NodeFSP.appendFile(path, "// new agent edit\n");
  const patch = await mgr.diff(id);
  await expect(mgr.applyDraft(id, workspace + "-stale", patch)).rejects.toThrow("workspace");
  const building = mgr.applyDraft(id, workspace, patch);
  await started.promise;
  try {
    expect(await mgr.activeDist(id)).toEqual(previous);
    expect((await mgr.status(id)).building).toBe(true);
  } finally {
    finish.resolve();
  }
  await building;
  expect((await mgr.status(id)).previewing).toBe(false);
  expect(await mgr.diff(id)).toBe("");
  const cold = fixture.makeManager();
  expect(await cold.activeDist(id)).not.toEqual(previous);
  await cold.rollback(id);
  expect(await cold.activeDist(id)).toEqual(previous);
});

async function addBundledPatch(root: string, file: string) {
  const bundled = NodePath.join(root, "patches", "004-bundled.patch");
  await NodeFSP.writeFile(
    bundled,
    [
      `diff --git a/${file} b/${file}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${file}`,
      "@@ -0,0 +1 @@",
      "+// Bundled change",
      "",
    ].join("\n"),
  );
}

it("keeps both reviewed mods visible across a bundled base change and respects explicit rollback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-sync-"));
  const fixture = await createTestHarness(tmp.path);
  const id = "figcraft";
  const original = fixture.makeManager();
  await original.ensureReviewed(id, async () => true);
  const workspace = await original.prepare(id);
  const rows = async (mgr: typeof original) => [
    (await mgr.batchPatch(id))!,
    (await mgr.batchPatch(id, fixture.extra))!,
  ];
  const patches = (await rows(original)).map(({ text }) => ({
    id: id + ":" + NodeCrypto.hash("sha256", text),
    name: "Reviewed",
    patch: text,
  }));
  await original.applyReviewed(id, {
    operation: "install",
    patches,
    signal: new AbortController().signal,
  });
  const before = await original.activeDist(id);
  await addBundledPatch(tmp.path, "crates/ui-egui/src/defaults.rs");
  const build = vi.fn(fixture.buildCommand);
  const cold = fixture.makeManager(build);
  const installed = { installed: true, drift: false, blocked: undefined };
  expect(await rows(cold)).toMatchObject([installed, installed]);
  expect(await cold.activeDist(id)).toEqual(before);
  expect((await cold.status(id)).updatePending).toBe(true);
  expect(build).not.toHaveBeenCalled();
  await NodeFSP.rename(fixture.upstreamDir, fixture.upstreamDir + "-offline");
  await cold.upgrade(id, false);
  await cold.upgrade(id, false);
  expect(build).toHaveBeenCalledOnce();
  expect((await cold.status(id)).updatePending).toBeUndefined();
  expect((await cold.activeDist(id))?.id).not.toBe(before?.id);
  expect(await rows(fixture.makeManager())).toMatchObject([installed, installed]);
  await cold.rollback(id);
  const reopened = fixture.makeManager();
  await reopened.upgrade(id, true);
  expect(await reopened.activeDist(id)).toEqual(before);
  expect(await reopened.prepare(id)).toBe(workspace);
  expect(await rows(reopened)).toMatchObject([installed, installed]);
});

it.each(["Update", "Get"])(
  "replaces an earlier Store mod that a new bundled base conflicts with (%s)",
  async (entry) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-swap-"));
    const fixture = await createTestHarness(tmp.path);
    const id = "figcraft";
    const signal = new AbortController().signal;
    const title = (from: string, to: string) =>
      [
        "diff --git a/apps/figcraft-web/src/web.rs b/apps/figcraft-web/src/web.rs",
        "--- a/apps/figcraft-web/src/web.rs",
        "+++ b/apps/figcraft-web/src/web.rs",
        "@@ -1 +1 @@",
        `-pub const TITLE: &str = "${from}";`,
        `+pub const TITLE: &str = "${to}";`,
        "",
      ].join("\n");
    const earlier = title("Stock", "Layout V1");
    const layout = await fixture.add("Layout", title("Stock 2", "Layout V2"), [earlier]);
    const added = [
      "diff --git a/crates/ui-egui/src/added.rs b/crates/ui-egui/src/added.rs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/crates/ui-egui/src/added.rs",
      "@@ -0,0 +1 @@",
      "+// Added",
      "",
    ].join("\n");
    const other = await fixture.add("Added", added);

    const original = fixture.makeManager();
    await original.ensureReviewed(id, async () => true);
    const workspace = await original.prepare(id);
    await original.applyReviewed(id, {
      operation: "install",
      patches: [
        { id: id + ":" + NodeCrypto.hash("sha256", earlier), name: "Layout", patch: earlier },
      ],
      signal,
    });
    const menus = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
    await NodeFSP.writeFile(
      menus,
      (await NodeFSP.readFile(menus, "utf8")).replace("Default", "Mine"),
    );
    await original.preview(id, await original.diff(id));
    await original.save(id);
    const before = await original.activeDist(id);

    await NodeFSP.writeFile(
      NodePath.join(tmp.path, "patches/004-title.patch"),
      title("Stock", "Stock 2"),
    );
    const failing = fixture.makeManager(async () => {
      throw new Error("Build stopped");
    });
    await expect(failing.upgrade(id, false)).rejects.toThrow("Build stopped");
    expect(await failing.activeDist(id)).toEqual(before);
    expect((await failing.batchPatch(id, layout))?.text).toBe(earlier);

    const cold = fixture.makeManager();
    if (entry === "Update") await cold.upgrade(id, false);
    else
      await cold.applyReviewed(id, {
        operation: "install",
        patches: [{ id: id + ":" + other, name: "Added", patch: added }],
        signal,
      });
    const reopened = fixture.makeManager();
    const row = await reopened.batchPatch(id, layout);
    expect(row).toMatchObject({ installed: true, text: title("Stock 2", "Layout V2") });
    expect(row?.replacement).toBeUndefined();
    expect((await reopened.batchPatch(id, other))?.installed).toBe(entry === "Get");
    const js = NodePath.join((await reopened.activeDist(id))!.dir, "figcraft-web.js");
    expect(await NodeFSP.readFile(js, "utf8")).toContain('"Mine"');
    expect((await reopened.status(id)).canRollback).toBe(true);
    if (entry === "Update") return;
    await reopened.applyReviewed(id, {
      operation: "undo",
      patches: [{ id: id + ":" + other, name: "Added", patch: added }],
      signal,
    });
    expect((await reopened.batchPatch(id, other))?.installed).toBe(false);
    expect((await reopened.batchPatch(id, layout))?.replacement).toBeUndefined();
  },
);

it("retains both reviewed editor listings over saved changes and protects an unsaved draft", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-stack-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const mgr = fixture.makeManager();
  const id = "figcraft";
  await mgr.ensureReviewed(id, async () => true);
  const cwd = await mgr.prepare(id);
  const first = (await mgr.batchPatch(id))!;
  const change = (name: string, patch: string) => ({
    operation: "install" as const,
    patches: [{ id: name, name, patch }],
    signal: new AbortController().signal,
  });
  await mgr.applyReviewed(id, change("footer", first.text));
  const second = (await mgr.batchPatch(id, fixture.extra))!;
  expect(second.installed).toBe(false);
  const path = NodePath.join(cwd, "apps/figcraft-web/src/web.rs");
  const stock = await NodeFSP.readFile(path, "utf8");
  await NodeFSP.writeFile(path, "user draft");
  await expect(mgr.applyReviewed(id, change("title", second.text))).rejects.toThrow("draft");
  expect(await NodeFSP.readFile(path, "utf8")).toBe("user draft");
  await NodeFSP.writeFile(path, stock);
  await mgr.applyReviewed(id, change("title", second.text));
  expect((await mgr.batchPatch(id))?.installed).toBe(true);
  expect((await mgr.batchPatch(id, fixture.extra))?.installed).toBe(true);
  expect(await NodeFSP.readFile(path, "utf8")).toContain("Other");
  fixture.setRelease("a".repeat(40), "0.21.0");
  // An installed mod stays visible and removable on the old base; uninstalled mods require adaptation.
  expect(await mgr.batchPatch(id, fixture.extra)).toMatchObject({
    installed: true,
    blocked: undefined,
    drift: false,
  });
  const uninstalledExtra = await fixture.add(
    "Uninstalled",
    [
      "diff --git a/apps/figcraft-web/src/web.rs b/apps/figcraft-web/src/web.rs",
      "--- a/apps/figcraft-web/src/web.rs",
      "+++ b/apps/figcraft-web/src/web.rs",
      "@@ -1 +1 @@",
      '-pub const TITLE: &str = "Stock";',
      '+pub const TITLE: &str = "Uninstalled";',
      "",
    ].join("\n"),
  );
  expect(await mgr.batchPatch(id, uninstalledExtra)).toMatchObject({
    installed: false,
    blocked: expect.stringContaining("adaptation"),
    drift: true,
  });
  const mods = [
    {
      version: 1 as const,
      app: "figcraft" as const,
      base: "a".repeat(40),
      name: "Header",
      instructions: "Preserve both saved edits.",
      patch: second.text,
    },
  ];
  const { candidate, prompt } = await mgr.adapt(id, { action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    expect(prompt).toContain("Preserve both saved edits.");
    const before = await NodeFSP.readFile(path, "utf8");
    const copy = NodePath.join(candidate.workspace, "apps/figcraft-web/src/web.rs");
    expect(await NodeFSP.readFile(copy, "utf8")).toBe(before);
    await NodeFSP.appendFile(copy, "\n// header\n");
    const result = await mgr.adapt(id, { action: "reviewedInspect", candidate, mods });
    expect(result.patch).toContain("+// header");
    expect(await NodeFSP.readFile(path, "utf8")).toBe(before);
    await mgr.adapt(id, { action: "reviewedStage", candidate, mods, expected: result.patch });
    expect(await NodeFSP.readFile(path, "utf8")).toBe(before + "\n// header\n");
    await mgr.discard(id, result.patch!);
    expect(await NodeFSP.readFile(path, "utf8")).toBe(before);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("reports exact base on clean, kept, and stale editions and preserves drafts across Squoosh author-to-recipient lifecycle", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "squoosh-team-base-"),
  );
  const upstreamDir = NodePath.join(tmp.path, "squoosh-upstream");
  const patchesDir = NodePath.join(tmp.path, "patches");
  const binDir = NodePath.join(tmp.path, "bin");
  const npmDir = NodePath.join(tmp.path, "lib/node_modules/npm/bin");
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(npmDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(npmDir, "npm-cli.js"), "");
  await writeFixtureGit(binDir);
  await NodeFSP.writeFile(
    NodePath.join(binDir, "node"),
    `#!/bin/sh
set -eu
case "$1" in
-v) echo v22.24.0 ;;
*/npm-cli.js) echo installed > installed ;;
node_modules/rollup/dist/bin/rollup)
  mkdir -p .tmp/build/static/c
  cp src/client/lazy-app/Compress/index.tsx .tmp/build/static/squoosh.js
  echo '<title>Squoosh</title><script src="squoosh.js"></script>' > .tmp/build/static/index.html ;;
*) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

  const rev1 = await makeFixtureRepo(upstreamDir, {
    "package.json": '{"name":"squoosh"}\n',
    "rollup.config.js": "export default {};\n",
    ".gitignore": ".tmp/\nnode_modules/\n",
    "src/client/lazy-app/Compress/index.tsx": 'export const LABEL = "Stock Squoosh";\n',
    "src/shared/prerendered-app/Intro/index.tsx": 'export const INTRO = "Stock";\n',
  });

  let currentRev = rev1;
  let currentVersion = "2.0.0-test1";
  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === "squoosh"
      ? {
          kind: "node-rollup",
          finalize: "offlineAssets",
          id: "squoosh",
          name: "Squoosh",
          source: upstreamDir,
          version: currentVersion,
          revision: currentRev,
          webDir: ".",
          nodeMajor: 22,
          entryMarker: "squoosh",
          editableRoots: ["src/client/", "src/shared/prerendered-app/Intro/"],
        }
      : undefined;

  const makeStore = (storeDir: string) =>
    createEditorSourceEditions(storeDir, {
      resolveSpec,
      basePatchesDir: () => patchesDir,
      env: { PATH: `${binDir}${NodePath.delimiter}/usr/bin:/bin` },
    });

  // Author A: clean -> kept edition -> exact base + shareDiff (ignoring unsaved drafts).
  const authorStore = NodePath.join(tmp.path, "author");
  const author = makeStore(authorStore);
  expect(await author.base("squoosh")).toEqual({
    base: rev1,
    specRevision: rev1,
    matchesSpec: true,
    hasSavedEdition: false,
  });

  await author.ensureTools("squoosh", async () => true);
  const authorCwd = await author.prepare("squoosh");
  const authorFile = NodePath.join(authorCwd, "src/client/lazy-app/Compress/index.tsx");
  await NodeFSP.writeFile(authorFile, 'export const LABEL = "Team Compact Squoosh";\n');
  const reviewed = await author.diff("squoosh");
  expect(reviewed).toContain("Team Compact Squoosh");
  await author.preview("squoosh", reviewed);
  await author.save("squoosh");

  expect(await author.base("squoosh")).toEqual({
    base: rev1,
    specRevision: rev1,
    matchesSpec: true,
    hasSavedEdition: true,
  });
  const shared = await author.shareDiff("squoosh");
  expect(shared).toBeDefined();
  expect(shared?.base).toBe(rev1);
  expect(shared?.patch).toContain("Team Compact Squoosh");

  // Unsaved draft after keeping does NOT change shareDiff (only the kept edition is shared).
  await NodeFSP.writeFile(authorFile, 'export const LABEL = "Unsaved Author Draft";\n');
  const sharedWhileDirty = await author.shareDiff("squoosh");
  expect(sharedWhileDirty).toEqual(shared);

  // If upstream advances while author still has the kept rev1 edition, base() reports rev1 with matchesSpec: false.
  currentRev = "b".repeat(40);
  currentVersion = "2.0.0-test2";
  expect(await author.base("squoosh")).toEqual({
    base: rev1,
    specRevision: "b".repeat(40),
    matchesSpec: false,
    hasSavedEdition: true,
  });
  expect(await author.shareDiff("squoosh")).toBeUndefined();

  // Restore rev1 for Recipient B flow.
  currentRev = rev1;
  currentVersion = "2.0.0-test1";

  // Recipient B: dirty unsaved draft is preserved fail-closed with the specific draft error.
  const recipientStore = NodePath.join(tmp.path, "recipient");
  const recipient = makeStore(recipientStore);
  expect(await recipient.base("squoosh")).toEqual({
    base: rev1,
    specRevision: rev1,
    matchesSpec: true,
    hasSavedEdition: false,
  });

  await recipient.ensureTools("squoosh", async () => true);
  const recipientCwd = await recipient.prepare("squoosh");
  const recipientFile = NodePath.join(recipientCwd, "src/client/lazy-app/Compress/index.tsx");
  const stockContent = await NodeFSP.readFile(recipientFile, "utf8");
  const draftContent = 'export const LABEL = "Recipient Local Work";\n';
  await NodeFSP.writeFile(recipientFile, draftContent);

  await expect(recipient.stageImported("squoosh", shared!.patch, shared!.base)).rejects.toThrow(
    "Discard or keep your Squoosh draft",
  );
  expect(await NodeFSP.readFile(recipientFile, "utf8")).toBe(draftContent);

  // Wrong target base is refused.
  await NodeFSP.writeFile(recipientFile, stockContent);
  await expect(recipient.stageImported("squoosh", shared!.patch, "f".repeat(40))).rejects.toThrow(
    "targets another version of Squoosh",
  );

  // Clean Recipient B stages team mod, previews, keeps, survives cold restart, and rolls back cleanly.
  const staged = await recipient.stageImported("squoosh", shared!.patch, shared!.base);
  expect(staged).toContain("Team Compact Squoosh");
  await recipient.preview("squoosh", staged);
  await recipient.save("squoosh");

  // Cold restart on recipient store preserves the kept edition and exact base.
  const coldRecipient = makeStore(recipientStore);
  expect(await coldRecipient.base("squoosh")).toEqual({
    base: rev1,
    specRevision: rev1,
    matchesSpec: true,
    hasSavedEdition: true,
  });
  const activeDist = (await coldRecipient.activeDist("squoosh"))!;
  expect(await NodeFSP.readFile(NodePath.join(activeDist.dir, "squoosh.js"), "utf8")).toContain(
    "Team Compact Squoosh",
  );

  // Remove / rollback restores stock cleanly.
  const rolledBack = await coldRecipient.rollback("squoosh");
  expect(rolledBack.saved).toBe(false);
  expect(await coldRecipient.activeDist("squoosh")).toBeUndefined();
  expect(await NodeFSP.readFile(recipientFile, "utf8")).toBe(stockContent);
  expect(await coldRecipient.base("squoosh")).toEqual({
    base: rev1,
    specRevision: rev1,
    matchesSpec: true,
    hasSavedEdition: false,
  });
});

async function excalidrawFixture(
  root: string,
  onBuild?: (workspace: string) => Promise<void>,
  afterTitle: readonly string[] = [],
  beforeTitle: readonly string[] = [],
  titleOf = (name: string) => `export const title = '${name}';`,
  file = "app.ts",
) {
  const upstreamDir = NodePath.join(root, "upstream-ex");
  const patchesDir = NodePath.join(root, "patches");
  const profileDir = NodePath.join(root, "profile-ex");
  const binDir = NodePath.join(root, "bin");
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.mkdir(binDir, { recursive: true });
  await writeFixtureGit(binDir);
  await NodeFSP.writeFile(NodePath.join(binDir, "node"), `#!/bin/sh\necho "v22.24.0"\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(binDir, "yarn"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.22.22; else exec node -v; fi\n`,
    {
      mode: 0o755,
    },
  );

  const rev = await makeFixtureRepo(upstreamDir, {
    "excalidraw-app/index.html": "<html><body>Excalidraw Stock</body></html>\n",
    ["excalidraw-app/" + file]: [...beforeTitle, titleOf("Stock"), ...afterTitle, ""].join("\n"),
  });
  const context = afterTitle.slice(0, 3);
  const above = beforeTitle.slice(-3);
  const start = beforeTitle.length - above.length + 1;
  const count = above.length + 1 + context.length;
  const patchA = [
    `diff --git a/excalidraw-app/${file} b/excalidraw-app/${file}`,
    "--- a/excalidraw-app/" + file,
    "+++ b/excalidraw-app/" + file,
    `@@ -${start},${count} +${start},${count} @@`,
    ...above.map((line) => " " + line),
    "-" + titleOf("Stock"),
    "+" + titleOf("CodeWindow"),
    ...context.map((line) => " " + line),
    "",
  ].join("\n");

  const patch =
    patchA +
    [
      "diff --git a/excalidraw-app/codeWindow.ts b/excalidraw-app/codeWindow.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/excalidraw-app/codeWindow.ts",
      "@@ -0,0 +1 @@",
      "+export const code = true;",
      "",
    ].join("\n");
  const digest = NodeCrypto.hash("sha256", patch);
  await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"));
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", rev + ".patch"), patch);
  const spec: EditorSourceSpec = {
    kind: "node-vite",
    ...drawingCapabilities,
    id: "excalidraw",
    name: "Excalidraw",
    reviewedPatchSha256: digest,
    version: "0.18.1",
    source: upstreamDir,
    revision: rev,
    webDir: "excalidraw-app",
    nodeMajor: 22,
    yarnVersion: "1.22.22",
    editableRoots: ["excalidraw-app/"],
    entryMarker: "Excalidraw",
  };

  const makeMgr = (community?: ReturnType<typeof createCommunitySafety>, original?: string) =>
    createEditorSourceEditions(profileDir, {
      ...(community && { community }),
      ...(original && { bundledStock: () => ({ dir: original }) }),
      resolveSpec: (id) => (id === "excalidraw" ? spec : undefined),
      basePatchesDir: () => patchesDir,
      env: { PATH: `${binDir}${NodePath.delimiter}/usr/bin:/bin` },
      buildCommand: async ({ workspace, distDir }) => {
        await onBuild?.(workspace);
        await NodeFSP.mkdir(distDir, { recursive: true });
        const html = await NodeFSP.readFile(
          NodePath.join(workspace, "excalidraw-app/index.html"),
          "utf8",
        );
        const app = await NodeFSP.readFile(
          NodePath.join(workspace, "excalidraw-app", file),
          "utf8",
        );
        await NodeFSP.writeFile(
          NodePath.join(distDir, "index.html"),
          app.includes("CodeWindow")
            ? html.replace("</body>", '<button id="CodeWindow">Code window</button></body>')
            : html,
        );
      },
    });

  const mgr1 = makeMgr();
  await mgr1.ensureTools("excalidraw", async () => true);
  const wsDir = await mgr1.prepare("excalidraw");
  const appFile = NodePath.join(wsDir, "excalidraw-app", file);
  const change = {
    operation: "install" as const,
    patches: [{ id: "excalidraw:" + digest, name: "Code window", patch }],
    signal: new AbortController().signal,
  };
  return { profileDir, makeMgr, wsDir, appFile, patchA, rev, change, mgr1, spec, patchesDir };
}

it("removes a source-only Excalidraw and its reviewed mod before a cold Get", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "ex-uninstall-"),
  );
  const { mgr1, makeMgr, change, wsDir, appFile, profileDir } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  const appDir = NodePath.join(profileDir, id);
  const doc = NodePath.join(appDir, "drawing.excalidraw");
  await NodeFSP.writeFile(doc, "my board");
  await mgr1.applyReviewed(id, change);
  const cold = makeMgr();
  const packages = createLauncherPackages(tmp.path, "t3code-dev://app", [], Date.now, {
    onBeforeRemove: cold.remove,
  });
  try {
    const installed = (await cold.activeDist(id))!;
    const saved = await NodeFSP.readFile(appFile);
    await NodeFSP.appendFile(appFile, "// in progress\n");
    await expect(packages.remove(id)).rejects.toThrow(/draft/);
    expect(await NodeFSP.readFile(appFile, "utf8")).toContain("in progress");
    expect((await cold.batchPatch(id))?.installed).toBe(true);
    await NodeFSP.writeFile(appFile, saved);

    const rename = NodeFSP.rename;
    const lock = vi.spyOn(NodeFSP, "rename").mockImplementation(async (from, to) => {
      if (from === wsDir) throw new Error("locked");
      return rename(from, to);
    });
    try {
      await expect(packages.remove(id)).rejects.toThrow("locked");
    } finally {
      lock.mockRestore();
    }
    expect((await cold.batchPatch(id))?.installed).toBe(true);
    await packages.remove(id);
    const fresh = makeMgr();
    expect(await fresh.activeDist(id)).toBeUndefined();
    expect((await fresh.batchPatch(id))?.installed).toBe(false);
    for (const file of [wsDir, installed.dir, NodePath.join(appDir, "editions.json")])
      await expect(NodeFSP.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await NodeFSP.readFile(doc, "utf8")).toBe("my board");
    expect(
      await NodeFSP.readFile(NodePath.join(tmp.path, "upstream-ex/excalidraw-app/app.ts"), "utf8"),
    ).toContain("Stock");

    await fresh.ensureReviewed(id, async () => true);
    await fresh.prepare(id);
    await fresh.applyReviewed(id, change);
    expect((await makeMgr().batchPatch(id))?.installed).toBe(true);
    expect(await NodeFSP.readFile(doc, "utf8")).toBe("my board");
  } finally {
    packages.close();
  }
});

it("can finish an interrupted delete after restart while preserving personal sources", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-retry-"));
  const { mgr1, makeMgr, change, wsDir, profileDir } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  await mgr1.applyReviewed(id, change);
  await git(wsDir, ["branch", "personal"]);
  const rm = NodeFSP.rm;
  const locked = vi.spyOn(NodeFSP, "rm").mockImplementation(async (file, options) => {
    if (String(file).includes(".uninstall-")) throw new Error("locked");
    return rm(file, options);
  });
  try {
    await expect(mgr1.remove(id)).rejects.toThrow("locked");
  } finally {
    locked.mockRestore();
  }
  await makeMgr().remove(id);
  const kept = (await NodeFSP.readdir(profileDir)).find((name) =>
    name.startsWith(".kept-excalidraw-"),
  )!;
  expect(
    await git(NodePath.join(profileDir, kept, "workspace"), ["branch", "--list", "personal"]),
  ).toContain("personal");
  await expect(NodeFSP.stat(NodePath.join(profileDir, id))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("never traverses a linked editor root during uninstall", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-link-"));
  const { makeMgr, profileDir, appFile } = await excalidrawFixture(tmp.path);
  const dir = NodePath.join(profileDir, "excalidraw");
  const outside = NodePath.join(tmp.path, "outside");
  await NodeFSP.rename(dir, outside);
  await NodeFSP.symlink(outside, dir, "dir");
  await expect(makeMgr().remove("excalidraw")).rejects.toThrow(/managed directory/);
  expect(await NodeFSP.readFile(appFile, "utf8")).toContain("Stock");
});

it("refreshes an open local Excalidraw board after removing its last reviewed mod", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-remove-"));
  const { mgr1, makeMgr, change } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  await mgr1.applyReviewed(id, change);
  const editions = makeMgr();
  const packages = createLauncherPackages(tmp.path, "t3code-dev://app", [], Date.now, {
    resolveEdition: (app) => editions.activeDist(app),
  });
  try {
    // A loaded board keeps its current document until a replacement is available on its origin.
    const button = '<button id="CodeWindow">Code window</button>';
    let tab = "";
    async function refresh() {
      const response = await packages.serve(
        new Request("t3code-dev://excalidraw.artcraft.invalid/"),
      );
      if (response.ok) tab = await response.text();
    }
    await refresh();
    expect(tab).toContain(button);
    await editions.applyReviewed(id, { ...change, operation: "remove" });
    expect((await editions.batchPatch(id))?.installed).toBe(false);
    await refresh();
    expect(tab).not.toContain(button);
    expect(tab).toContain("Excalidraw Stock");
    expect(await makeMgr().activeDist(id)).toBeDefined();

    await editions.applyReviewed(id, { ...change, operation: "undo" });
    await refresh();
    expect(tab).toContain(button);
  } finally {
    packages.close();
  }
});

it.each(["draft", "upgrade"] as const)(
  "accepts cancellation after private work before shared %s publication",
  async (path) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "get-cancel-"),
    );
    const { makeMgr, profileDir, wsDir, appFile, change } = await excalidrawFixture(tmp.path);
    const appId = "excalidraw";
    const mod = change.patches[0]!;
    const notes = NodePath.join(wsDir, "excalidraw-app/notes.ts");
    await NodeFSP.writeFile(notes, "export const personal = true;\n");
    if (path === "upgrade") await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
    const mgr = makeMgr();
    const dir = NodePath.join(profileDir, appId);
    const snapshot = async () => ({
      files: (await NodeFSP.readdir(dir)).sort(),
      manifest: await NodeFSP.readFile(NodePath.join(dir, "editions.json"), "utf8"),
      index: await git(wsDir, ["ls-files", "--stage"]),
      notes: await NodeFSP.readFile(notes, "utf8"),
      source: await NodeFSP.readFile(appFile, "utf8"),
    });
    const original = await snapshot();
    const publish = vi.fn();
    const installer = createReviewedInstaller({
      catalog: async () => [{ ...mod, appId, installed: false, canUndo: false, description: "" }],
      freeBytes: async () => 20e9,
      prepare: async () => {},
      apply: async (_, request) => {
        await mgr.applyReviewed(appId, {
          ...request,
          beforePublish: () => {
            publish();
            request.beforePublish?.();
          },
        });
      },
    });
    const commit = ReviewedTransaction.commitReviewed;
    let cancellation: string | undefined;
    let attempt: string | undefined;
    // The inner transaction has returned its candidate, but the editor has not
    // rechecked the live draft or published any shared state yet.
    const spy = vi
      .spyOn(ReviewedTransaction, "commitReviewed")
      .mockImplementationOnce(async (...args) => {
        await commit(...args);
        const reply = await installer.handle("reviewedCancel", [mod.id], attempt);
        cancellation = reply.reviewedStatus.items[0]?.phase;
      });
    try {
      const accepted = await installer.handle("reviewedInstall", [mod.id]);
      attempt = accepted.reviewedStatus.items[0]!.attempt!.id;
      await installer.idle(appId);
      expect(spy).toHaveBeenCalledOnce();
      expect(cancellation).toBe("cancelled");
      expect(publish).not.toHaveBeenCalled();
      expect(await snapshot()).toEqual(original);
      expect((await makeMgr().batchPatch(appId))?.installed).toBe(false);
      const retry = await installer.handle("reviewedRetry", [mod.id], attempt);
      expect(retry.reviewedStatus.items[0]?.attempt?.id).not.toBe(attempt);
      await installer.idle(appId);
      expect(publish).toHaveBeenCalledOnce();
      expect((await makeMgr().batchPatch(appId))?.installed).toBe(true);
    } finally {
      spy.mockRestore();
      await installer.close();
    }
  },
);

it("applies a bundled base change with Get, abandoning the candidate on cancellation", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-get-"));
  const stop = new AbortController();
  const build = vi.fn(async (workspace: string) => {
    expect(
      await NodeFSP.readFile(NodePath.join(workspace, "excalidraw-app/defaults.ts"), "utf8"),
    ).toContain("Bundled change");
    stop.abort();
  });
  const { makeMgr, wsDir, change } = await excalidrawFixture(tmp.path, build);
  const id = "excalidraw";
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  const cold = makeMgr();
  expect(await cold.batchPatch(id)).toMatchObject({
    installed: false,
    drift: false,
    blocked: undefined,
  });
  await expect(cold.applyReviewed(id, { ...change, signal: stop.signal })).rejects.toThrow();
  expect(stop.signal.aborted).toBe(true);
  expect(await cold.prepare(id)).toBe(wsDir);
  expect(await cold.activeDist(id)).toBeUndefined();
  await cold.applyReviewed(id, change);
  expect(build).toHaveBeenCalledTimes(2);
  const reopened = makeMgr();
  expect((await reopened.batchPatch(id))?.installed).toBe(true);
  expect((await reopened.status(id)).updatePending).toBeUndefined();
  await reopened.applyReviewed(id, { ...change, operation: "undo" });
  expect((await reopened.batchPatch(id))?.installed).toBe(false);
});

it("keeps a dirty draft, index and last good build across a bundled base change", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-draft-"));
  const { makeMgr, wsDir, change, mgr1, appFile } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  await mgr1.applyReviewed(id, change);
  const before = await mgr1.activeDist(id);
  await NodeFSP.writeFile(appFile, "staged");
  await git(wsDir, ["add", "excalidraw-app/app.ts"]);
  await NodeFSP.writeFile(appFile, "unsaved");
  const index = NodePath.join(wsDir, ".git/index");
  const staged = await NodeFSP.readFile(index);
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  const cold = makeMgr();
  expect((await cold.batchPatch(id))?.installed).toBe(true);
  await expect(cold.upgrade(id, false)).rejects.toThrow("draft");
  expect(await cold.activeDist(id)).toEqual(before);
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe("unsaved");
  expect(await NodeFSP.readFile(index)).toEqual(staged);
});

it("carries tracked and untracked unsaved edits through a reviewed install on a new base", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-carry-"));
  const { makeMgr, wsDir, change, appFile } = await excalidrawFixture(tmp.path, undefined, [
    "export const width = 800;",
    "export const height = 600;",
    "export const scale = 1;",
    "export const color = 'blue';",
  ]);
  const id = "excalidraw";
  await NodeFSP.appendFile(appFile, "export const mine = 1;\n");
  const notes = NodePath.join(wsDir, "excalidraw-app/notes.ts");
  await NodeFSP.writeFile(notes, "export const note = 'keep me';\n");
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  const cold = makeMgr();
  await cold.applyReviewed(id, change);
  const next = await cold.prepare(id);
  expect(next).not.toBe(wsDir);
  const read = (file: string) => NodeFSP.readFile(NodePath.join(next, file), "utf8");
  expect(await read("excalidraw-app/defaults.ts")).toContain("Bundled change");
  const app = await read("excalidraw-app/app.ts");
  expect(app).toContain("CodeWindow");
  expect(app).toContain("export const mine = 1;");
  expect(await read("excalidraw-app/notes.ts")).toBe("export const note = 'keep me';\n");
  expect((await cold.batchPatch(id))?.installed).toBe(true);
});

it("names the conflicting files and leaves the old workspace alone when unsaved edits overlap", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "base-clash-"));
  const { makeMgr, wsDir, change, mgr1, appFile } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  await NodeFSP.writeFile(appFile, "export const title = 'Mine';\n");
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  const cold = makeMgr();
  const error = await cold.applyReviewed(id, change).then(
    () => undefined,
    (cause: unknown) => cause as Error,
  );
  expect(error?.message).toContain("excalidraw-app/app.ts");
  expect(error?.message).toMatch(/unsaved/i);
  expect(error?.message).not.toMatch(/draft|staged/i);
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe("export const title = 'Mine';\n");
  expect(await mgr1.prepare(id)).toBe(wsDir);
});

it("restores a Store mod installed during upgrade without a mod ledger", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "store-upgrade-"),
  );
  const { makeMgr, wsDir, change, mgr1 } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  await NodeFSP.appendFile(NodePath.join(wsDir, "excalidraw-app/index.html"), "<!-- mine -->\n");
  await mgr1.preview(id, await mgr1.diff(id));
  await mgr1.save(id);
  await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
  const mgr = makeMgr();
  await mgr.applyReviewed(id, change);
  const [entry] = (await mgr.checkpoints(id)).checkpoints;
  await mgr.restoreCheckpoint(id, "original");
  await expect(NodeFSP.stat(NodePath.join(tmp.path, "community-mods.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const safety = createCommunitySafety(tmp.path, async () => ({
    status: 200,
    json: { revoked: [] },
  }));
  const updated = makeMgr(safety);
  await updated.restoreCheckpoint(id, entry!.id);
  expect((await updated.batchPatch(id))?.installed).toBe(true);
});

it.each(["exact", "different"])(
  "recovers an earlier uninstall only with %s source",
  async (source) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "old-remove-"),
    );
    const { makeMgr, wsDir, change, rev, profileDir } = await excalidrawFixture(tmp.path);
    const id = "excalidraw";
    const revision = "b".repeat(40);
    let revoked: string[] = [];
    const safety = createCommunitySafety(tmp.path, async () => ({
      status: 200,
      json: { revoked },
    }));
    const editor = makeMgr();
    const installed = [];
    const lower: string[] = [];
    for (const name of ["Footer", "Help"]) {
      await NodeFSP.appendFile(
        NodePath.join(wsDir, "excalidraw-app/index.html"),
        "<!-- " + name + " -->\n",
      );
      const patch = await editor.diff(id);
      lower.push(patchSha(patch));

      await editor.preview(id, patch);
      await editor.save(id);
      installed.push({
        app: id,
        title: name,
        sha: patchSha(patch),
        edition: await editor.modVersion(id),
      });
    }
    const raw = change.patches[0]!.patch;
    await editor.stageImported(id, raw, rev, undefined, false, {
      title: "Code window",
      revision,
      sha: patchSha(raw),
    });
    if (source === "different")
      await NodeFSP.appendFile(
        NodePath.join(wsDir, "excalidraw-app/index.html"),
        "<!-- extra -->\n",
      );
    const patch = await editor.diff(id);

    await editor.preview(id, patch);
    await editor.save(id);
    const ledger = NodePath.join(tmp.path, "community-mods.json");
    installed.push({
      app: id,
      title: "Code window",
      revision,
      sha: patchSha(raw),
      finalSha: patchSha(patch),
      edition: await editor.modVersion(id),
    });
    await editor.applyReviewed(id, { ...change, operation: "remove" });
    // 0.2.2470 stored only a separate installed list, even after removal.
    const file = NodePath.join(profileDir, id, "editions.json");
    const state = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    expect(state.saved.origins).toBeUndefined();
    expect(state.previous.origins).toBeUndefined();
    await NodeFSP.writeFile(ledger, JSON.stringify({ pending: {}, installed }));
    revoked = [revision];
    const restarted = createCommunitySafety(tmp.path, async () => ({
      status: 200,
      json: { revoked },
    }));
    if (source === "exact") {
      const publish = vi.fn(async () => {
        throw new Error("could not write repair");
      });
      const failing = makeMgr({ ...restarted, publish });
      const [status, version] = await Promise.all([failing.status(id), failing.modVersion(id)]);
      expect(status.prepared).toBe(true);
      expect(version).toBe(state.saved.id);
      await expect(failing.activeDist(id)).resolves.toMatchObject({ id: state.saved.id });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await NodeFSP.readFile(file, "utf8"))).toEqual(state);
      await expect(restarted.assertAllowed(id)).rejects.toThrow("blocked");
    }
    const cold = makeMgr(restarted);
    const [active, passive, blocked] = await Promise.all([
      cold.activeDist(id),
      cold.activeDist(id, true),
      restarted.revokedInstalls((app) => cold.modVersion(app), id),
    ]);
    expect(active?.id).toBe(state.saved.id);
    expect(passive?.id).toBe(state.saved.id);
    expect(blocked).toHaveLength(source === "different" ? 1 : 0);
    if (source === "different") {
      await expect(safety.assertAllowed(id)).rejects.toThrow("blocked");
      return;
    }
    await safety.assertAllowed(id);
    const restored = await makeMgr(safety).personalEdition(id);
    expect(restored.origins?.map((row) => row.sha)).toEqual(lower);
    expect(restored.patch).toContain("Footer");
    expect(restored.patch).toContain("Help");
    expect(restored.patch).not.toContain("CodeWindow");
    await expect(cold.rollback(id)).rejects.toThrow("blocked");
    revoked = [lower[0]!];
    await expect(safety.assertAllowed(id)).rejects.toThrow("blocked");
  },
);

it("removes the linked Excalidraw origin with its code and guards the damaged-build fallback", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-stack-"));
  const { makeMgr, wsDir, change, rev } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  let revoked: string[] = [];
  const safety = createCommunitySafety(tmp.path, async () => ({ status: 200, json: { revoked } }));
  const editor = makeMgr(safety);
  const lower: string[] = [];
  for (const name of ["Footer", "Help"]) {
    await NodeFSP.appendFile(
      NodePath.join(wsDir, "excalidraw-app/index.html"),
      "<!-- " + name + " -->\n",
    );
    const patch = await editor.diff(id);
    const sha = patchSha(patch);
    lower.push(sha);
    await safety.begin(id, { title: name, sha });
    await editor.preview(id, patch);
    await editor.save(id);
  }
  const raw = change.patches[0]!.patch;
  const revision = "b".repeat(40);
  const patch = await editor.stageImported(id, raw, rev, undefined, false, {
    title: "Code window",
    revision,
    sha: patchSha(raw),
  });
  await editor.preview(id, patch);
  await editor.save(id);
  expect((await editor.personalEdition(id)).origins?.at(-1)?.revision).toBe(revision);
  await editor.applyReviewed(id, { ...change, operation: "remove" });
  const cold = makeMgr(safety);
  expect((await cold.personalEdition(id)).origins?.map((row) => row.sha)).toEqual(lower);
  expect((await cold.batchPatch(id))?.installed).toBe(false);
  revoked = [revision];
  await safety.assertAllowed(id);
  await expect(cold.rollback(id)).rejects.toThrow("blocked");
  const clean = await cold.activeDist(id);
  await NodeFSP.rm(NodePath.join(clean!.dir, "index.html"));
  const original = NodePath.join(tmp.path, "original");
  await NodeFSP.mkdir(original);
  await NodeFSP.writeFile(NodePath.join(original, "index.html"), "Excalidraw Stock");
  const recovered = makeMgr(safety, original);
  for (const passive of [true, false])
    await expect(recovered.activeDist(id, passive)).resolves.toMatchObject({
      original: true,
      dir: original,
    });
  await expect(makeMgr(safety).activeDist(id)).resolves.toBeUndefined();
  await NodeFSP.rm(NodePath.join(tmp.path, "community-mods.json"));
  const offline = createCommunitySafety(tmp.path, async () => {
    throw new Error("offline");
  });
  await expect(makeMgr(offline, original).activeDist(id, true)).resolves.toMatchObject({
    original: true,
    dir: original,
  });
});
it("keeps a staged community mod separate across a Store install and removal", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-staged-"));
  const id = "excalidraw";
  const { makeMgr, wsDir, change } = await excalidrawFixture(tmp.path);
  const revision = "b".repeat(40);
  const safety = createCommunitySafety(tmp.path, async () => ({
    status: 200,
    json: { revoked: [revision] },
  }));
  const editor = makeMgr(safety);
  await NodeFSP.appendFile(NodePath.join(wsDir, "excalidraw-app/index.html"), "<!-- theme -->\n");
  const patch = await editor.diff(id);
  const origin = { sha: patchSha(patch), title: "Theme", revision };
  await safety.begin(id, origin);
  await editor.applyReviewed(id, change);
  await safety.assertAllowed(id);
  expect(await safety.pending(id)).toEqual(origin);
  await editor.applyReviewed(id, { ...change, operation: "remove" });
  expect(await editor.diff(id)).toBe(patch);
  expect(await safety.pending(id)).toEqual(origin);
  await expect(safety.check(patch, (await safety.pending(id))!)).rejects.toThrow("blocked");
});

it("installs reviewed Excalidraw without publishing staged or unrelated draft files", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-draft-"));
  const { makeMgr, wsDir, change, mgr1 } = await excalidrawFixture(tmp.path);
  const entry = NodePath.join(wsDir, "excalidraw-app/index.html");
  await NodeFSP.writeFile(entry, "Excalidraw staged");
  await git(wsDir, ["add", "excalidraw-app/index.html"]);
  await NodeFSP.writeFile(entry, "Excalidraw unsaved");
  const index = () => NodeFSP.readFile(NodePath.join(wsDir, ".git/index"));
  const staged = await index();
  const draft = await mgr1.diff("excalidraw");
  await mgr1.applyReviewed("excalidraw", change);
  const cold = makeMgr();
  expect((await cold.batchPatch("excalidraw"))?.installed).toBe(true);
  const dist = (await cold.activeDist("excalidraw"))!;
  const output = await NodeFSP.readFile(NodePath.join(dist.dir, "index.html"), "utf8");
  expect(output).toContain("CodeWindow");
  expect(output).toContain("Excalidraw Stock");
  expect(await cold.diff("excalidraw")).toBe(draft);
  expect(await index()).toEqual(staged);
  await cold.applyReviewed("excalidraw", { ...change, operation: "undo" });
  expect(await makeMgr().activeDist("excalidraw")).toBeUndefined();
  expect(await cold.diff("excalidraw")).toBe(draft);
  expect(await index()).toEqual(staged);
});

it.each(["undo", "remove"] as const)(
  "keeps independent draft edits in a shared file through Excalidraw Get and cold %s",
  async (operation) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-shared-"));
    const build = vi.fn(async (workspace: string) => {
      const app = await NodeFSP.readFile(NodePath.join(workspace, "excalidraw-app/app.ts"), "utf8");
      expect(app).toContain(build.mock.calls.length === 1 ? "CodeWindow" : "Stock");
      expect(app).not.toContain("localTheme");
    });
    const { makeMgr, wsDir, change, mgr1, appFile } = await excalidrawFixture(tmp.path, build, [
      "export const width = 800;",
      "export const height = 600;",
      "export const scale = 1;",
      "export const color = 'blue';",
    ]);
    const id = "excalidraw";
    await NodeFSP.appendFile(appFile, "export const localTheme = 'dark';\n");
    const original = await NodeFSP.readFile(appFile, "utf8");
    const index = () => NodeFSP.readFile(NodePath.join(wsDir, ".git/index"));
    const before = await index();
    const draft = await mgr1.diff(id);
    await mgr1.applyReviewed(id, change);
    const cold = makeMgr();
    expect((await cold.batchPatch(id))?.installed).toBe(true);
    expect(await NodeFSP.readFile(appFile, "utf8")).toBe(original.replace("Stock", "CodeWindow"));
    expect(await index()).toEqual(before);
    await cold.applyReviewed(id, { ...change, operation });
    expect(await makeMgr().diff(id)).toBe(draft);
    expect(await NodeFSP.readFile(appFile, "utf8")).toBe(original);
    expect(await index()).toEqual(before);
    expect(build).toHaveBeenCalledTimes(operation === "remove" ? 2 : 1);
  },
);

describe("unsaved edits across editor transactions", () => {
  const id = "excalidraw";
  const title = (value: string) => "  title = '" + value + "';";
  const many = (name: string, count: number) =>
    Array.from({ length: count }, (_, i) => `export const ${name}${i} = ${i};`);
  const top = many("top", 5);
  const footer = many("end", 5);
  const start = ["function menu() {", "  open();", "  resize();", "  focus();"];
  const end = ["  zoom();", "  draw();", "  close();", "}"];
  const early = "export const mine = true;";
  const full = (body: string[]) => [...top, ...body, ...footer, ""].join("\n");
  async function setup(
    root: string,
    agent: boolean,
    upgrade = false,
    header = start[0]!,
    fileName = "app.ts",
    safety?: ReturnType<typeof createCommunitySafety>,
    extra = false,
    onBuild?: (workspace: string, draftFile: string) => Promise<void>,
  ) {
    const opening = start.with(0, header);
    const fixture = await excalidrawFixture(
      root,
      onBuild && ((workspace) => onBuild(workspace, fixture.appFile)),
      [...end, ...footer],
      [...top, ...opening],
      title,
      fileName,
    );
    const { appFile, rev, change } = fixture;
    const mgr1 = safety ? fixture.makeMgr(safety) : fixture.mgr1;
    if (!agent) return fixture;
    await NodeFSP.writeFile(appFile, full([...opening, title("Stock"), ...end, early]));
    if (extra)
      await NodeFSP.writeFile(
        NodePath.join(fixture.wsDir, "excalidraw-app/theme.ts"),
        "export const theme = true;\n",
      );
    if (safety)
      await safety.begin(id, {
        sha: patchSha(await mgr1.diff(id)),
        title: "Theme",
        revision: "b".repeat(40),
      });
    if (upgrade) await addBundledPatch(root, "excalidraw-app/defaults.ts");
    const mods = [
      {
        version: 1 as const,
        app: id,
        base: rev,
        name: "Code window",
        instructions: "Add a button.",
        patch: change.patches[0]!.patch,
      },
    ] as const;
    const { candidate } = await mgr1.adapt(id, { action: "reviewedAdapt", mods });
    if (!candidate) throw new Error("No candidate");
    try {
      const dir = NodePath.join(candidate.workspace, "excalidraw-app");
      const file = NodePath.join(dir, fileName);
      await NodeFSP.writeFile(
        file,
        (await NodeFSP.readFile(file, "utf8")).replace("'Stock'", "'CodeWindow'"),
      );
      await NodeFSP.writeFile(NodePath.join(dir, "codeWindow.ts"), "export const code = true;\n");
      const { patch } = await mgr1.adapt(id, { action: "reviewedInspect", mods, candidate });
      await mgr1.adapt(id, { action: "reviewedApply", mods, candidate, expected: patch });
    } finally {
      await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
    }
    return fixture;
  }
  async function update({
    change,
    rev,
    spec,
    patchesDir,
    makeMgr,
  }: Pick<
    Awaited<ReturnType<typeof setup>>,
    "change" | "rev" | "spec" | "patchesDir" | "makeMgr"
  >) {
    const old = change.patches[0]!;
    const patch = old.patch.replace("'CodeWindow'", "'CodeWindow2'");
    const digest = NodeCrypto.hash("sha256", patch);
    const previous = NodeCrypto.hash("sha256", old.patch);
    for (const [key, text] of [
      [digest, patch],
      [previous, old.patch],
      [rev, patch],
    ] as const)
      await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", key + ".patch"), text);
    Object.assign(spec, { reviewedPatchSha256: digest, previousReviewedPatchSha256: [previous] });
    const cold = makeMgr();
    const replacement = { id: "excalidraw:" + digest, patch };
    return cold.applyReviewed(id, {
      ...change,
      operation: "update",
      patches: [{ ...old, id: replacement.id, replacement }],
    });
  }
  for (const [fileName, header] of [
    ["app.css", ".menu {"],
    ["app.ts", "interface Menu {"],
    ["app.ts", "abstract class Menu {"],
    ["app.ts", 'register("menu", () => {'],
  ] as const) {
    for (const position of ["above", "below"]) {
      it.each(["install", "base", "remove", "agent remove", "agent undo", "agent update"] as const)(
        `refuses %s with a copy of ${header} ${position} the edited original`,
        async (action) => {
          await using tmp = await NodeFSP.mkdtempDisposable(
            NodePath.join(NodeOS.tmpdir(), "editor-place-"),
          );
          const agent = action.startsWith("agent");
          const fixture = await setup(tmp.path, agent, false, header, fileName);
          const { change, mgr1, makeMgr, appFile } = fixture;
          if (action === "remove") await mgr1.applyReviewed(id, change);
          const copy = [
            ...start.with(0, header),
            title(agent || action === "remove" ? "CodeWindow" : "Stock"),
            ...end,
          ];
          const edited = copy.with(1, "  open(2);");
          const body = position === "above" ? [...copy, ...edited] : [...edited, ...copy];
          const text = full(agent ? [...body, early] : body);
          await NodeFSP.writeFile(appFile, text);
          if (action === "base") await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
          const cold = makeMgr();
          const operation =
            action === "agent undo"
              ? "undo"
              : action === "remove" || action === "agent remove"
                ? "remove"
                : "install";
          await expect(
            action === "agent update"
              ? update(fixture)
              : cold.applyReviewed(id, { ...change, operation }),
          ).rejects.toMatchObject({ _tag: "ReviewedConflict" });
          expect(await NodeFSP.readFile(appFile, "utf8")).toBe(text);
          expect(await cold.prepare(id)).toBe(fixture.wsDir);
        },
      );
    }
  }
  it("removes a public-version adaptation without taking its earlier personal line", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "editor-old-"),
    );
    // Write the old receipt before fingerprinting, then restart with the current reader.
    const write = AdaptedMods.writeAdapted;
    const legacy = vi.spyOn(AdaptedMods, "writeAdapted").mockImplementation(async (dir, mods) =>
      write(
        dir,
        mods.map((mod) => {
          const saved = { ...mod };
          delete saved.removal;
          delete saved.draftRemoval;
          return saved;
        }),
      ),
    );
    const fixture = await setup(tmp.path, true).finally(() => legacy.mockRestore());
    const { appFile, makeMgr, change } = fixture;
    const installed = await NodeFSP.readFile(appFile, "utf8");
    await makeMgr().applyReviewed(id, { ...change, operation: "remove" });
    expect(await NodeFSP.readFile(appFile, "utf8")).toBe(
      installed.replace("'CodeWindow'", "'Stock'"),
    );
    expect(installed).toContain(early);
  });
  it.each([false, true])(
    "checks the pending mod before an adapted Store build and keeps its origin (upgrade=%s)",
    async (upgrade) => {
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "editor-adapt-"),
      );
      const revision = "b".repeat(40);
      let revoked = [revision];
      const safety = createCommunitySafety(tmp.path, async () => ({
        status: 200,
        json: { revoked },
      }));
      const adapt = (folder: string) =>
        setup(NodePath.join(tmp.path, folder), true, upgrade, undefined, undefined, safety);
      await expect(adapt("blocked")).rejects.toThrow("blocked");
      expect(await safety.pending(id)).toMatchObject({ revision });
      revoked = [];
      const { makeMgr } = await adapt("allowed");
      expect(await safety.pending(id)).toBeUndefined();
      expect((await makeMgr(safety).personalEdition(id)).origins).toMatchObject([{ revision }]);
      revoked = [revision];
      await expect(safety.assertAllowed(id)).rejects.toThrow("blocked");
    },
  );

  it.each([false, true])(
    "refuses a community draft withdrawn during an adapted Store build (upgrade=%s)",
    async (upgrade) => {
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "editor-withdraw-"),
      );
      const revision = "b".repeat(40);
      let draftFile = "";
      let withdrawn = false;
      const safety = createCommunitySafety(tmp.path, async () => ({
        status: 200,
        json: { revoked: withdrawn ? [revision] : [] },
      }));
      await expect(
        setup(tmp.path, true, upgrade, undefined, undefined, safety, false, async (_, file) => {
          draftFile = file;
          withdrawn = true;
        }),
      ).rejects.toThrow("blocked");
      expect(withdrawn).toBe(true);
      expect(await NodeFSP.readFile(draftFile, "utf8")).toBe(
        full([...start, title("Stock"), ...end, early]),
      );
      expect(await safety.pending(id)).toMatchObject({ revision });
      expect(await safety.origins(id, undefined)).toEqual([]);
    },
  );
  it.each([false, true])(
    "keeps the unbuilt part of a community draft pending after an adapted Store build (upgrade=%s)",
    async (upgrade) => {
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "editor-partial-"),
      );
      const safety = createCommunitySafety(tmp.path, async () => ({
        status: 200,
        json: { revoked: [] },
      }));
      const { makeMgr } = await setup(tmp.path, true, upgrade, undefined, undefined, safety, true);
      const cold = makeMgr(safety);
      expect(await cold.diff(id)).toContain("theme.ts");
      const revision = "b".repeat(40);
      expect(await safety.pending(id)).toMatchObject({ revision });
      expect((await cold.personalEdition(id)).origins).toMatchObject([{ revision }]);
    },
  );

  it("keeps an approved contribution and personal line across a bundled change", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "editor-base-"),
    );
    const { makeMgr } = await setup(tmp.path, true, true);
    const dir = NodePath.join(await makeMgr().prepare(id), "excalidraw-app");
    expect(await NodeFSP.readFile(NodePath.join(dir, "app.ts"), "utf8")).toBe(
      full([...start, title("CodeWindow"), ...end, early]),
    );
    expect(await NodeFSP.readFile(NodePath.join(dir, "defaults.ts"), "utf8")).toContain(
      "Bundled change",
    );
  });
  for (const operation of ["remove", "undo", "install"] as const) {
    const agent = operation !== "install";
    const line = title(agent ? "CodeWindow" : "Stock");
    const original = [...start, line, ...end];
    const mine = original.with(0, "function mine() {");
    const edited = ["function menu() {", "  resize();", line, "  draw(2);", "}"];
    const changed = original.map((entry) => entry.replace("close();", "close(1);"));
    const cases: [string, string[], boolean][] = [
      ["similar copy", [...mine, ...edited], false],
      ["unrelated line", [...original, "const other = 1;"], true],
    ];
    if (agent) {
      cases.push(
        ["comment", ["/*", ...original, "*/", ...many("gap", 30), ...edited], false],
        ["moved original", [...mine, ...many("gap", 30), ...edited], false],
        ["no further edits", original, true],
      );
    } else {
      cases.push(
        ["changed function", changed, true],
        ["duplicate name", [...original, ...changed], false],
        ["another copy", [...mine, ...original], true],
      );
    }
    it.each(cases)(operation + " with %s", async (_, body, safe) => {
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "editor-copy-"),
      );
      const { makeMgr, change, appFile } = await setup(tmp.path, agent);
      const text = full(agent ? [...body, early] : body);
      await NodeFSP.writeFile(appFile, text);
      if (!agent) await addBundledPatch(tmp.path, "excalidraw-app/defaults.ts");
      const cold = makeMgr();
      const result = cold.applyReviewed(id, { ...change, operation });
      if (safe) {
        await result;
        const file = NodePath.join(await cold.prepare(id), "excalidraw-app/app.ts");
        const at = text.lastIndexOf(line);
        expect(await NodeFSP.readFile(file, "utf8")).toBe(
          text.slice(0, at) + title(agent ? "Stock" : "CodeWindow") + text.slice(at + line.length),
        );
      } else {
        await expect(result).rejects.toMatchObject({
          _tag: "ReviewedConflict",
          ...(agent && {
            unclearPlace: true,
            message: expect.stringContaining("nothing was changed"),
          }),
        });
        expect(await NodeFSP.readFile(appFile, "utf8")).toBe(text);
        if (agent) expect((await cold.batchPatch(id))?.installed).toBe(true);
      }
    });
  }
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    "preserves earlier edits on Update (agent %s, later edit %s)",
    async (agent, later) => {
      await using tmp = await NodeFSP.mkdtempDisposable(
        NodePath.join(NodeOS.tmpdir(), "editor-update-"),
      );
      const { mgr1, makeMgr, change, appFile, rev, spec, patchesDir } = await setup(
        tmp.path,
        agent,
      );
      if (!agent) {
        await NodeFSP.writeFile(appFile, full([...start, title("Stock"), ...end, early]));
        await mgr1.applyReviewed(id, change);
      }
      if (later) await NodeFSP.appendFile(appFile, "const later = true;\n");
      const before = await NodeFSP.readFile(appFile, "utf8");
      await update({ change, rev, spec, patchesDir, makeMgr });
      expect(await NodeFSP.readFile(appFile, "utf8")).toBe(
        before.replace("'CodeWindow'", "'CodeWindow2'"),
      );
    },
  );
});

describe.each(["install", "remove", "undo"] as const)("an unsaved draft on %s", (operation) => {
  const [from, to] = operation === "install" ? ["Stock", "CodeWindow"] : ["CodeWindow", "Stock"];
  const titleOf = (name: string) => `  title = '${name}';`;
  const many = (name: string, count: number) =>
    Array.from({ length: count }, (_, i) => `export const ${name}${i} = ${i};`);
  const block = (name: string, title: string) => [
    `function ${name}() {`,
    "  open();",
    "  resize();",
    "  focus();",
    titleOf(title),
    "  zoom();",
    "  draw();",
    "  close();",
    "}",
  ];
  // The person changed the function the mod is in, so its exact text is no longer there.
  const edited = ["function menu() {", "  resize();", titleOf(from), "  draw(2);", "}"];
  const withDraft = async (body: readonly string[]) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ex-draft-place-"),
    );
    const [head, ...rest] = block("menu", from);
    const at = rest.indexOf(titleOf(from));
    const { mgr1, appFile, change } = await excalidrawFixture(
      tmp.path,
      undefined,
      [...rest.slice(at + 1), ...many("end", 5)],
      [...many("top", 5), head!, ...rest.slice(0, at)],
      titleOf,
    );
    if (operation !== "install") await mgr1.applyReviewed("excalidraw", change);
    const draft = [...many("top", 5), ...body, ...many("end", 5), ""].join("\n");
    await NodeFSP.writeFile(appFile, draft);
    const error = await mgr1.applyReviewed("excalidraw", { ...change, operation }).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    return { draft, error, text: await NodeFSP.readFile(appFile, "utf8") };
  };

  it("never reports success while leaving a moved old line behind", async () => {
    const body = [...block("menu", to), ...many("middle", 12), titleOf(from)];
    const { draft, error, text } = await withDraft(body);
    expect(error).toBeDefined();
    expect(text).toBe(draft);
  });

  it.each([
    ["a duplicate name", [...block("menu", from), ...edited]],
    [
      "a copy in a template after a regex",
      ["if (a) /`/.test(b);", "const example = `", ...block("menu", from), "`;", ...edited],
    ],
    ["similar code in the old place", [...block("mine", from), ...many("middle", 30), ...edited]],
    ["similar code beside it", [...block("mine", from), ...edited]],
    ["a copy in a comment", ["/*", ...block("menu", from), "*/", ...many("middle", 30), ...edited]],
  ])("is left alone when there is %s", async (_, body) => {
    const { draft, error, text } = await withDraft(body);
    expect(text).toBe(draft);
    expect(error).toMatchObject({ _tag: "ReviewedConflict" });
  });

  it.each([
    ["the function only moved", [...many("middle", 30), ...block("menu", from)]],
    ["another function changed", [...block("menu", from), "function mine() {", "  own();", "}"]],
  ])("still takes the change when %s", async (_, body) => {
    const { draft, error, text } = await withDraft(body);
    expect(error).toBeUndefined();
    expect(text).toBe(draft.replace(titleOf(from), titleOf(to)));
  });
});

it("clears only its own pending journal if a draft changes before the live write", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-race-"));
  const { profileDir, wsDir, mgr1, makeMgr, change } = await excalidrawFixture(tmp.path);
  const stateFile = NodePath.join(profileDir, "excalidraw/editions.json");
  const note = NodePath.join(wsDir, "excalidraw-app/local.ts");
  await NodeFSP.writeFile(note, "// original\n");
  const rename = NodeFSP.rename;
  const spy = vi.spyOn(NodeFSP, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to === stateFile && (await NodeFSP.readFile(stateFile, "utf8")).includes('"pendingDraft"'))
      await NodeFSP.appendFile(note, "// concurrent\n");
  });
  try {
    await expect(mgr1.applyReviewed("excalidraw", change)).rejects.toMatchObject({
      _tag: "ReviewedDraftChanged",
    });
  } finally {
    spy.mockRestore();
  }
  const state = await NodeFSP.readFile(stateFile, "utf8");
  expect(state).not.toMatch(/pendingTree|pendingDraft/);
  expect(await NodeFSP.readFile(note, "utf8")).toBe("// original\n// concurrent\n");
  const cold = makeMgr();
  await cold.applyReviewed("excalidraw", change);
  expect((await cold.batchPatch("excalidraw"))?.installed).toBe(true);
  expect(await NodeFSP.readFile(note, "utf8")).toBe("// original\n// concurrent\n");
});

it("recognizes a complete reviewed Excalidraw draft on retry and leaves it intact on removal", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-match-"));
  let fail = true;
  const { makeMgr, wsDir, change, mgr1, appFile } = await excalidrawFixture(
    tmp.path,
    async (workspace) => {
      expect(workspace).not.toBe(wsDir);
      if (fail) throw new Error("Interrupted build");
    },
  );
  await NodeFSP.writeFile(appFile, "export const title = 'CodeWindow';\n");
  const untracked = NodePath.join(wsDir, "excalidraw-app/codeWindow.ts");
  await NodeFSP.writeFile(untracked, "export const code = true;\n");
  const original = await mgr1.diff("excalidraw");
  await expect(mgr1.applyReviewed("excalidraw", change)).rejects.toThrow("Interrupted build");
  expect((await mgr1.batchPatch("excalidraw"))?.installed).toBe(false);
  expect(await mgr1.diff("excalidraw")).toBe(original);
  fail = false;
  await mgr1.applyReviewed("excalidraw", change);
  const cold = makeMgr();
  expect((await cold.batchPatch("excalidraw"))?.installed).toBe(true);
  await expect(cold.rollback("excalidraw")).rejects.toThrow("Use Undo");
  await cold.applyReviewed("excalidraw", { ...change, operation: "remove" });
  expect((await makeMgr().batchPatch("excalidraw"))?.installed).toBe(false);
  expect(await cold.diff("excalidraw")).toBe(original);
  expect(await NodeFSP.readFile(untracked, "utf8")).toBe("export const code = true;\n");
});

it("adapts an overlapping reviewed Excalidraw mod on a copy of the current 24-file draft", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "ex-custom-"));
  const { makeMgr, wsDir, change, mgr1, appFile, rev } = await excalidrawFixture(tmp.path);
  const custom = "export const title = 'More tools';\n";
  const feature = "excalidraw-app/codeWindow.ts";
  await NodeFSP.writeFile(appFile, custom);
  await NodeFSP.writeFile(NodePath.join(wsDir, feature), "export const code = 'custom';\n");
  for (let i = 0; i < 22; ++i) {
    await NodeFSP.writeFile(
      NodePath.join(wsDir, "excalidraw-app", "note" + i + ".ts"),
      "// local " + i + "\n",
    );
  }
  await git(wsDir, ["add", "excalidraw-app/note0.ts"]);
  const index = () => NodeFSP.readFile(NodePath.join(wsDir, ".git/index"));
  const staged = await index();
  const original = await mgr1.diff("excalidraw");
  await expect(mgr1.applyReviewed("excalidraw", change)).rejects.toMatchObject({
    _tag: "ReviewedConflict",
  });
  expect(await mgr1.diff("excalidraw")).toBe(original);
  expect((await mgr1.batchPatch("excalidraw"))?.installed).toBe(false);
  const mods = [
    {
      version: 1 as const,
      app: "excalidraw" as const,
      base: rev,
      name: "Code window",
      instructions: "Add a toolbar button.",
      patch: change.patches[0]!.patch,
    },
  ];
  const { candidate } = await mgr1.adapt("excalidraw", { action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    const copy = NodePath.join(candidate.workspace, feature);
    expect(await NodeFSP.readFile(copy, "utf8")).toContain("'custom'");
    expect(
      await NodeFSP.readFile(NodePath.join(candidate.workspace, "excalidraw-app/app.ts"), "utf8"),
    ).toBe(custom);
    await expect(
      mgr1.adapt("excalidraw", { action: "reviewedInspect", mods, candidate }),
    ).resolves.toEqual({ patch: "" });
    await NodeFSP.appendFile(copy, "export const toolbar = true;\n");
    const { patch } = await mgr1.adapt("excalidraw", {
      action: "reviewedInspect",
      mods,
      candidate,
    });
    expect(patch).toContain("+export const toolbar");
    expect(patch).toContain("'custom'");
    expect(patch).toContain("note21.ts");
    expect(await mgr1.diff("excalidraw")).toBe(original);
    const stage = () =>
      mgr1.adapt("excalidraw", { action: "reviewedStage", mods, candidate, expected: patch });
    await NodeFSP.writeFile(appFile, "Changed while reviewing\n");
    await expect(stage()).rejects.toThrow("source changed");
    expect(await NodeFSP.readFile(appFile, "utf8")).toContain("Changed while reviewing");
    await NodeFSP.writeFile(appFile, custom);
    const result = await stage();
    expect(result.workspace).toBe(wsDir);
    expect(await mgr1.diff("excalidraw")).toBe(patch);
    await mgr1.applyDraft("excalidraw", wsDir, patch!);
    expect(await makeMgr().activeDist("excalidraw")).toBeDefined();
    expect(await NodeFSP.readFile(NodePath.join(wsDir, feature), "utf8")).toContain("'custom'");
    expect(await index()).toEqual(staged);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("recovers an exact interrupted pendingTree on cold restart and preserves modified user drafts", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-pending-"),
  );
  const { profileDir, makeMgr, wsDir, appFile, patchA, rev } = await excalidrawFixture(tmp.path);
  const stateFile = NodePath.join(profileDir, "excalidraw/editions.json");

  async function snapshotTree() {
    const draftIdx = NodePath.join(wsDir, ".git/draft.index");
    const indexEnv = { ...process.env, GIT_INDEX_FILE: draftIdx };
    await execFile("git", ["read-tree", rev], { cwd: wsDir, env: indexEnv });
    await execFile("git", ["add", "--all", "--", "excalidraw-app/"], {
      cwd: wsDir,
      env: indexEnv,
    });
    return (await execFile("git", ["write-tree"], { cwd: wsDir, env: indexEnv })).stdout.trim();
  }

  async function simulateInterruptedPendingTree(pendingDraft?: string) {
    await NodeFSP.writeFile(appFile, "export const title = 'CodeWindow';\n");
    const pendingTree = await snapshotTree();
    const preState = JSON.parse(await NodeFSP.readFile(stateFile, "utf8")) as Record<
      string,
      unknown
    >;
    await NodeFSP.writeFile(stateFile, JSON.stringify({ ...preState, pendingTree, pendingDraft }));
    return pendingTree;
  }

  // A crash either side of the live write must restore the user's own draft.
  const local = NodePath.join(wsDir, "excalidraw-app/local.ts");
  await NodeFSP.writeFile(local, "export const local = true;\n");
  const draft = await snapshotTree();
  for (const written of [false, true]) {
    await simulateInterruptedPendingTree(draft);
    if (!written) await NodeFSP.writeFile(appFile, "export const title = 'Stock';\n");
    const diff = await makeMgr().diff("excalidraw");
    expect(diff).toContain("+export const local");
    expect(diff).not.toContain("CodeWindow");
    expect(JSON.parse(await NodeFSP.readFile(stateFile, "utf8")).pendingDraft).toBeUndefined();
  }
  await NodeFSP.rm(local);

  // Case 1: Exact interrupted pendingTree -> cold restart recovers automatically without leaking phantom draft.
  await simulateInterruptedPendingTree();
  const mgr2 = makeMgr();
  expect(await mgr2.diff("excalidraw")).toBe("");
  expect(JSON.parse(await NodeFSP.readFile(stateFile, "utf8")).pendingTree).toBeUndefined();
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe("export const title = 'Stock';\n");

  // stageImported and adapt both work after an exact interrupted pendingTree (even if called before diff()).
  await simulateInterruptedPendingTree();
  const mgr3 = makeMgr();
  const staged = await mgr3.stageImported("excalidraw", patchA, rev);
  expect(staged).toContain("CodeWindow");
  await mgr3.discard("excalidraw");

  await simulateInterruptedPendingTree();
  const mgr4 = makeMgr();
  const adapted = await mgr4.adapt("excalidraw", {
    action: "reviewedAdapt",
    mods: [
      {
        version: 1,
        app: "excalidraw",
        base: rev,
        name: "Code window",
        instructions: "Add code window",
        patch: patchA,
      },
    ],
  });
  expect(adapted.candidate?.workspace).toBeTruthy();

  // Case 2: User edited files AFTER the interrupted crash -> NEVER discard modified user edits!
  await simulateInterruptedPendingTree();
  const userDraft = "export const title = 'User Custom Draft';\n";
  await NodeFSP.writeFile(appFile, userDraft);
  const mgr5 = makeMgr();
  expect(await mgr5.diff("excalidraw")).toContain("User Custom Draft");
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe(userDraft);
  await expect(mgr5.stageImported("excalidraw", patchA, rev)).rejects.toThrow(
    "Discard or keep your Excalidraw draft",
  );
  await expect(
    mgr5.adapt("excalidraw", {
      action: "reviewedAdapt",
      mods: [
        {
          version: 1,
          app: "excalidraw",
          base: rev,
          name: "Code window",
          instructions: "Add code window",
          patch: patchA,
        },
      ],
    }),
  ).rejects.toThrow("Finish the current source change first.");
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe(userDraft);

  // Explicit discard() restores stock AND clears stale pendingTree so adapt() is unblocked.
  await mgr5.discard("excalidraw");
  expect(JSON.parse(await NodeFSP.readFile(stateFile, "utf8")).pendingTree).toBeUndefined();
  expect(await NodeFSP.readFile(appFile, "utf8")).toBe("export const title = 'Stock';\n");
  const adaptedAfterDiscard = await mgr5.adapt("excalidraw", {
    action: "reviewedAdapt",
    mods: [
      {
        version: 1,
        app: "excalidraw",
        base: rev,
        name: "Code window",
        instructions: "Add code window",
        patch: patchA,
      },
    ],
  });
  expect(adaptedAfterDiscard.candidate?.workspace).toBeTruthy();
});

it("registers direct editor preview builds, upgrades, and failures with LocalModActivity so automatic updates defer", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-mod-activity-"),
  );
  const harness = await createTestHarness(tmp.path);
  let buildStarted = Promise.withResolvers<void>();
  let releaseBuild = Promise.withResolvers<void>();
  let holdBuild = false;
  let failBuild = false;

  const mgr = harness.makeManager(async ({ workspace, distDir }) => {
    if (holdBuild) {
      buildStarted.resolve();
      await releaseBuild.promise;
    }
    if (failBuild) throw new Error("simulated build failure");
    await NodeFSP.mkdir(distDir, { recursive: true });
    const html = await NodeFSP.readFile(
      NodePath.join(workspace, "apps/figcraft-web/index.html"),
      "utf8",
    );
    const menus = await NodeFSP.readFile(
      NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "index.html"), html);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), menus);
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  });

  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  expect(localModWorkActive()).toBe(false);

  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  await NodeFSP.writeFile(
    menusPath,
    'pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Busy Build";\n',
  );
  const patch = await mgr.diff("figcraft");

  // Hold a direct preview build and verify a 1-minute auto-apply timer defers for 5 minutes, then fires once done.
  holdBuild = true;
  const previewTask = mgr.preview("figcraft", patch);
  await buildStarted.promise;
  expect(localModWorkActive()).toBe(true);

  let autoInstalls = 0;
  const autoApplyTick = () => {
    if (shouldAutoApplyUpdate({ enabled: true, busy: localModWorkActive(), idleSeconds: 600 })) {
      autoInstalls += 1;
    }
  };
  for (let tick = 0; tick < 5; tick += 1) autoApplyTick();
  expect(autoInstalls).toBe(0);

  holdBuild = false;
  releaseBuild.resolve();
  await previewTask;
  expect(localModWorkActive()).toBe(false);

  autoApplyTick();
  expect(autoInstalls).toBe(1);

  // Save the edition, then verify a failed preview build still clears LocalModActivity.
  await mgr.save("figcraft");
  await NodeFSP.writeFile(
    menusPath,
    'pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Broken Build";\n',
  );
  failBuild = true;
  await expect(mgr.preview("figcraft", await mgr.diff("figcraft"))).rejects.toThrow(
    "simulated build failure",
  );
  expect(localModWorkActive()).toBe(false);
  failBuild = false;
  await mgr.discard("figcraft");

  // Verify a direct upgrade build also marks LocalModActivity active until completion.
  await NodeFSP.writeFile(
    NodePath.join(harness.upstreamDir, "apps/figcraft-web/src/web.rs"),
    'pub const TITLE: &str = "Release 2";\n',
  );
  await git(harness.upstreamDir, ["add", "."]);
  await git(harness.upstreamDir, ["commit", "--quiet", "-m", "release 2"]);
  const rev2 = await git(harness.upstreamDir, ["rev-parse", "HEAD"]);
  harness.setRelease(rev2, "0.21.0");

  buildStarted = Promise.withResolvers<void>();
  releaseBuild = Promise.withResolvers<void>();
  holdBuild = true;
  const upgradeTask = mgr.upgrade("figcraft", false);
  await buildStarted.promise;
  expect(localModWorkActive()).toBe(true);
  expect(
    shouldAutoApplyUpdate({ enabled: true, busy: localModWorkActive(), idleSeconds: 600 }),
  ).toBe(false);
  holdBuild = false;
  releaseBuild.resolve();
  await upgradeTask;
  expect(localModWorkActive()).toBe(false);
  expect(
    shouldAutoApplyUpdate({ enabled: true, busy: localModWorkActive(), idleSeconds: 600 }),
  ).toBe(true);
});

it("verifies bundled Super Productivity base and reviewed patches match pinned SHA-256 and path policy", async () => {
  const spec = editorSourceById("super-productivity");
  expect(spec).toBeDefined();
  expect(spec?.kind).toBe("node-angular");
  expect(spec?.reviewedPatchSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(spec?.additionalReviewedPatches?.map(({ sha256 }) => sha256)).toEqual([
    sourcePackages["super-productivity-freshstart"].patchId,
    sourcePackages["super-productivity-quick-capture"].patchId,
  ]);

  const modsDir = NodePath.resolve(
    import.meta.dirname,
    "../../../../agent-native/upstream/mods/super-productivity",
  );
  const basePatch = await NodeFSP.readFile(NodePath.join(modsDir, "001-local.patch"), "utf8");
  expect(validEditorPatch(spec!, basePatch, "base")).toBe(true);

  const primaryPatch = await NodeFSP.readFile(
    NodePath.join(modsDir, "super-productivity-focus3", "changes.patch"),
    "utf8",
  );
  expect(NodeCrypto.hash("sha256", primaryPatch)).toBe(spec!.reviewedPatchSha256);
  expect(validEditorPatch(spec!, primaryPatch, "mod")).toBe(true);

  for (const extra of spec!.additionalReviewedPatches!) {
    const patchText = await NodeFSP.readFile(
      NodePath.join(modsDir, packageForPatch(spec!.id, extra.sha256)!.id, "changes.patch"),
      "utf8",
    );
    expect(NodeCrypto.hash("sha256", patchText)).toBe(extra.sha256);
    expect(validEditorPatch(spec!, patchText, "mod")).toBe(true);
  }
});

it("serves the stock Angular edition after mod removal and keeps saved editions after catalog retirement", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-angular-stock-"),
  );
  const upstreamDir = NodePath.join(tmp.path, "upstream");
  const patchesDir = NodePath.join(tmp.path, "patches");
  const binDir = NodePath.join(tmp.path, "bin");
  const npmBinDir = NodePath.join(tmp.path, "lib/node_modules/npm/bin");
  const storeRoot = NodePath.join(tmp.path, "store");
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(npmBinDir, { recursive: true });
  await writeFixtureGit(binDir);
  await NodeFSP.writeFile(NodePath.join(binDir, "node"), `#!/bin/sh\necho "v22.24.0"\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(NodePath.join(npmBinDir, "npm-cli.js"), "// fake npm\n");

  const rev = await makeFixtureRepo(upstreamDir, {
    "src/app/plugins/bundled-plugins.const.ts": "['assets/bundled-plugins/demo']",
    "src/app/plugins/plugin.service.ts": "export {};",
    "src/assets/bundled-plugins/demo/manifest.json": "{}",
    "packages/build-packages.js": "execAsync(`cd ${pluginPath} && ${plugin.buildCommand}`)",
    "package.json": `{"name":"super-productivity"}\n`,
    "src/index.html": `<!doctype html><body><base href="./" /><app-root></app-root></body>\n`,
    "src/app/today.ts": `export const FOCUS = false;\nexport const ALL_TASKS = false;\nexport const FRESH = false;\n`,
  });

  await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(patchesDir, "001-local.patch"),
    [
      "diff --git a/src/index.html b/src/index.html",
      "--- a/src/index.html",
      "+++ b/src/index.html",
      "@@ -1 +1 @@",
      '-<!doctype html><body><base href="./" /><app-root></app-root></body>',
      "+<!doctype html><body><app-root></app-root></body>",
      "",
    ].join("\n"),
  );
  const mod1 = [
    "diff --git a/src/app/today.ts b/src/app/today.ts",
    "--- a/src/app/today.ts",
    "+++ b/src/app/today.ts",
    "@@ -1,3 +1,3 @@",
    "-export const FOCUS = false;",
    "+export const FOCUS = true;",
    " export const ALL_TASKS = false;",
    " export const FRESH = false;",
    "",
  ].join("\n");
  const mod2 = [
    "diff --git a/src/app/today.ts b/src/app/today.ts",
    "--- a/src/app/today.ts",
    "+++ b/src/app/today.ts",
    "@@ -1,3 +1,3 @@",
    " export const FOCUS = false;",
    "-export const ALL_TASKS = false;",
    "+export const ALL_TASKS = true;",
    " export const FRESH = false;",
    "",
  ].join("\n");
  const sha1 = NodeCrypto.hash("sha256", mod1);
  const sha2 = NodeCrypto.hash("sha256", mod2);
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", `${rev}.patch`), mod1);
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", `${sha2}.patch`), mod2);

  const spec: EditorSourceSpec = {
    kind: "node-angular",
    id: "super-productivity",
    name: "Super Productivity",
    source: upstreamDir,
    version: "20.3.2",
    revision: rev,
    reviewedPatchSha256: sha1,
    additionalReviewedPatches: [{ name: "All Tasks", description: "All tasks view", sha256: sha2 }],
    webDir: ".",
    nodeMajor: 22,
    entryMarker: "app-root",
    editableRoots: ["src/"],
  };

  const plugin = "assets/bundled-plugins/demo";
  let builds = 0;
  const makeManager = (catalogSpec = spec) =>
    createEditorSourceEditions(storeRoot, {
      resolveSpec: (id) => (id === "super-productivity" ? catalogSpec : undefined),
      basePatchesDir: () => patchesDir,
      env: { PATH: binDir },
      buildCommand: async ({ workspace, distDir }) => {
        builds++;
        await NodeFSP.mkdir(NodePath.join(distDir, plugin), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(distDir, plugin, "manifest.json"), "{}");
        await NodeFSP.writeFile(NodePath.join(distDir, plugin, "plugin.js"), "plugin " + builds);
        const today = await NodeFSP.readFile(NodePath.join(workspace, "src/app/today.ts"), "utf8");
        const index = await NodeFSP.readFile(NodePath.join(workspace, "src/index.html"), "utf8");
        await NodeFSP.writeFile(
          NodePath.join(distDir, "index.html"),
          `${index}\n<!-- ${today} -->`,
        );
      },
    });

  const mgr = makeManager();
  await mgr.ensureTools("super-productivity", async () => true);
  const workspace = await mgr.prepare("super-productivity");
  await mgr.installBase("super-productivity");
  expect(builds).toBe(1);
  const leftover = NodePath.join(workspace, "packages", `.build-${NodeCrypto.randomUUID()}.cjs`);
  await NodeFSP.writeFile(leftover, "execAsync(plugin.buildCommand, { cwd: pluginPath })");

  // Stock edition is immediately served on prepare with saved=false.
  const stockDist = await mgr.activeDist("super-productivity");
  expect(stockDist).toBeDefined();
  expect(stockDist?.preview).toBe(false);
  expect((await mgr.status("super-productivity")).saved).toBe(false);
  const stockHtml = await NodeFSP.readFile(NodePath.join(stockDist!.dir, "index.html"), "utf8");
  expect(stockHtml).not.toContain("<base ");
  expect(stockHtml).toContain("FOCUS = false");

  // Install Mod 1 cleanly, verify served edition updates and survives restart.
  const ac = new AbortController();
  await mgr.applyReviewed("super-productivity", {
    operation: "install",
    patches: [{ id: `super-productivity:${sha1}`, name: "Daily Focus 3", patch: mod1 }],
    signal: ac.signal,
  });
  const restarted = makeManager();
  await expect(NodeFSP.stat(leftover)).rejects.toMatchObject({ code: "ENOENT" });
  const moddedDist = await restarted.activeDist("super-productivity");
  expect(moddedDist).toBeDefined();
  expect(moddedDist?.id).not.toBe(stockDist!.id);
  const moddedHtml = await NodeFSP.readFile(NodePath.join(moddedDist!.dir, "index.html"), "utf8");
  expect(moddedHtml).toContain("FOCUS = true");
  const plugins = await restarted.originalPlugins(spec.id);
  expect(plugins?.dir).toBe(stockDist?.dir);
  expect(plugins?.verifyAsset(plugin + "/plugin.js", Buffer.from("plugin 1"))).toBe(true);
  expect(plugins?.verifyAsset(plugin + "/plugin.js", Buffer.from("plugin 2"))).toBe(false);

  // Remove Mod 1 cleanly -> activeDist seamlessly falls back to verified local stock edition.
  await restarted.applyReviewed("super-productivity", {
    operation: "remove",
    patches: [{ id: `super-productivity:${sha1}`, name: "Daily Focus 3", patch: mod1 }],
    signal: ac.signal,
  });
  expect((await restarted.status("super-productivity")).saved).toBe(false);
  const restoredDist = await restarted.activeDist("super-productivity");
  expect(restoredDist?.id).toBe(stockDist!.id);

  await restarted.applyReviewed("super-productivity", {
    operation: "install",
    patches: [{ id: `super-productivity:${sha2}`, name: "All Tasks", patch: mod2 }],
    signal: ac.signal,
  });
  const saved = await restarted.activeDist("super-productivity");
  const afterRetirement = makeManager({ ...spec, additionalReviewedPatches: [] });
  expect(await afterRetirement.batchPatch("super-productivity", sha2)).toBeUndefined();
  expect((await afterRetirement.status("super-productivity")).saved).toBe(true);
  expect(saved).toBeDefined();
  expect(await afterRetirement.activeDist("super-productivity")).toEqual({
    ...saved,
    verifyAsset: expect.any(Function),
  });
});

async function figAdaptationFixture(root: string) {
  const fixture = await createTestHarness(root);
  const mgr = fixture.makeManager();
  const id = "figcraft";
  await mgr.ensureReviewed(id, async () => true);
  const cwd = await mgr.prepare(id);
  const menu = "crates/ui-egui/src/menus.rs";
  async function suggest(file: string, from: string, to: string, digest?: string) {
    const entry = (await mgr.batchPatch(id, digest))!;
    const mods = [
      {
        version: 1 as const,
        app: "figcraft" as const,
        base: fixture.revision(),
        name: "Test",
        instructions: "Change the label.",
        patch: entry.text,
      },
    ];
    const { candidate } = await mgr.adapt(id, { action: "reviewedAdapt", mods });
    if (!candidate) throw new Error("No candidate");
    const copy = NodePath.join(candidate.workspace, file);
    await NodeFSP.writeFile(copy, (await NodeFSP.readFile(copy, "utf8")).replace(from, to));
    const { patch } = await mgr.adapt(id, { action: "reviewedInspect", mods, candidate });
    return {
      workspace: candidate.workspace,
      apply: (manager = mgr) =>
        manager.adapt(id, { action: "reviewedApply", mods, candidate, expected: patch }),
    };
  }
  const one = await suggest(menu, "Default", "Local");
  return { fixture, mgr, id, cwd, menu, suggest, one };
}

it("verifies three overlapping FigCraft edits together, including their individual receipts", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "combined-mods-"),
  );
  const fixture = await createTestHarness(tmp.path);
  const mgr = fixture.makeManager();
  const app = "figcraft";
  await mgr.ensureReviewed(app, async () => true);
  const cwd = await mgr.prepare(app);
  const file = "crates/ui-egui/src/menus.rs";
  const source =
    (await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")) + "\n// my own changes\n";
  await NodeFSP.writeFile(NodePath.join(cwd, file), source);
  const original = (await mgr.batchPatch(app))!.text;
  const names = ["Custom V1", "Tools", "Actions"];
  const mods = names.map((name) => ({
    version: 1 as const,
    app: "figcraft" as const,
    base: fixture.revision(),
    name,
    instructions: name,
    patch: original.replace("Custom V1", name),
  }));
  const pins = [
    undefined,
    await fixture.add("Tools", mods[1]!.patch),
    await fixture.add("Actions", mods[2]!.patch),
  ];
  const request = { mods, requested: 3 };
  const { candidate, prompt } = await mgr.adapt(app, { action: "reviewedAdapt", ...request });
  if (!candidate) throw new Error("Missing combined copy");
  try {
    expect(prompt?.match(/Requested mod/g)).toHaveLength(3);
    const write = async (dir: string, labels: string[]) => {
      const path = NodePath.join(candidate.workspace, dir, file);
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
      await NodeFSP.writeFile(path, source.replace("Default", labels.join(" + ")));
    };
    await write("all", names);
    const inspect = () => mgr.adapt(app, { ...request, candidate, action: "reviewedInspect" });
    expect(await inspect()).toMatchObject({
      patch: "",
      repair: expect.stringContaining("without-1/"),
    });
    for (const i of [0, 1, 2])
      await write(
        "without-" + (i + 1),
        names.filter((_, n) => n !== i),
      );
    const { patch } = await inspect();
    const apply = () =>
      mgr.adapt(app, { ...request, candidate, action: "reviewedApply", expected: patch });
    await write("without-1", ["Other"]);
    await expect(apply()).rejects.toThrow();
    expect(await mgr.activeDist(app)).toBeUndefined();
    await write("without-1", names.slice(1));
    await inspect();
    await apply();
    const restarted = fixture.makeManager();
    const installed = await Promise.all(pins.map((pin) => restarted.batchPatch(app, pin)));
    for (const row of installed) expect(row?.installed).toBe(true);
    expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toBe(
      source.replace("Default", names.join(" + ")),
    );
    const ids = installed[0]!.undo!;
    expect(ids).toHaveLength(3);
    await restarted.applyReviewed(app, {
      operation: "undo",
      patches: mods.map((mod, i) => ({ id: ids[i]!, patch: mod.patch, name: mod.name })),
      signal: new AbortController().signal,
    });
    expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toBe(source);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("automatic adaptation keeps the original FigCraft checkout on build failure and accepts a retry", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-fail-"));
  const { fixture, mgr, id, one } = await figAdaptationFixture(tmp.path);
  try {
    const fail = fixture.makeManager(async () => {
      throw new Error("offline");
    });
    await expect(one.apply(fail)).rejects.toThrow("offline");
    expect(await mgr.activeDist(id)).toBeUndefined();
    expect(await mgr.diff(id)).toBe("");
    expect(await one.apply()).toEqual({ applied: true });
    const active = (await fixture.makeManager().activeDist(id))!;
    expect(await NodeFSP.readFile(NodePath.join(active.dir, "figcraft-web.js"), "utf8")).toContain(
      "Local",
    );
    expect((await mgr.batchPatch(id))?.installed).toBe(true);
  } finally {
    await NodeFSP.rm(one.workspace, { recursive: true, force: true });
  }
});

it("automatic adaptation starts the next FigCraft change on the published edition and restores it on Undo", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-fig-"));
  const { fixture, mgr, id, cwd, menu, suggest, one } = await figAdaptationFixture(tmp.path);
  const title = "apps/figcraft-web/src/web.rs";
  try {
    await one.apply();
    const active = (await mgr.activeDist(id))!;
    const two = await suggest(title, "Stock", "New title", fixture.extra);
    try {
      expect(await NodeFSP.readFile(NodePath.join(two.workspace, menu), "utf8")).toContain("Local");
      expect(await two.apply()).toEqual({ applied: true });
      const second = (await mgr.batchPatch(id, fixture.extra))!;
      expect(second.installed).toBe(true);
      await mgr.applyReviewed(id, {
        operation: "undo",
        patches: [{ id: second.undo![0]!, name: "Title", patch: second.text }],
        signal: new AbortController().signal,
      });
      expect((await mgr.activeDist(id))?.dir).toBe(active.dir);
      expect(await NodeFSP.readFile(NodePath.join(cwd, title), "utf8")).toContain("Stock");
      expect((await mgr.batchPatch(id, fixture.extra))?.installed).toBe(false);
      expect((await mgr.batchPatch(id))?.installed).toBe(true);
    } finally {
      await NodeFSP.rm(two.workspace, { recursive: true, force: true });
    }
  } finally {
    await NodeFSP.rm(one.workspace, { recursive: true, force: true });
  }
});

it("automatic adaptation preserves an overlapping Excalidraw draft and index across cold Undo and rejects stale edits", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-ex-"));
  const { makeMgr, wsDir, appFile, mgr1, rev, change } = await excalidrawFixture(tmp.path);
  const id = "excalidraw";
  const feature = "excalidraw-app/codeWindow.ts";
  const note = "excalidraw-app/note.ts";
  await NodeFSP.writeFile(appFile, "export const title = 'More tools';\n");
  await NodeFSP.writeFile(NodePath.join(wsDir, feature), "export const code = 'custom';\n");
  await NodeFSP.writeFile(NodePath.join(wsDir, note), "// unrelated\n");
  await git(wsDir, ["add", note]);
  const index = () => NodeFSP.readFile(NodePath.join(wsDir, ".git/index"));
  const before = await index();
  const original = await mgr1.diff(id);
  const mods = [
    {
      version: 1 as const,
      app: "excalidraw" as const,
      base: rev,
      name: "Code window",
      instructions: "Add the toolbar.",
      patch: change.patches[0]!.patch,
    },
  ];
  const { candidate } = await mgr1.adapt(id, { action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    const copy = NodePath.join(candidate.workspace, feature);
    await NodeFSP.appendFile(copy, "export const toolbar = true;\n");
    const inspect = async () =>
      (await mgr1.adapt(id, { action: "reviewedInspect", mods, candidate })).patch;
    const apply = (expected?: string) =>
      mgr1.adapt(id, { action: "reviewedApply", candidate, mods, expected });
    const expected = await inspect();
    const proposed = await NodeFSP.readFile(copy, "utf8");
    await NodeFSP.writeFile(copy, proposed.replace("custom", "overwritten"));
    await expect(apply(await inspect())).rejects.toThrow("replace part of your draft");
    await NodeFSP.writeFile(copy, proposed);
    const outside = NodePath.join(candidate.workspace, note);
    await NodeFSP.appendFile(outside, "// unexpected\n");
    await expect(apply(expected)).rejects.toThrow("suggestion changed");
    await expect(apply(await inspect())).rejects.toThrow("outside");
    await NodeFSP.writeFile(outside, "// unrelated\n");
    await NodeFSP.appendFile(NodePath.join(wsDir, note), "// new work\n");
    await expect(apply(expected)).rejects.toThrow("source changed");
    await NodeFSP.writeFile(NodePath.join(wsDir, note), "// unrelated\n");
    expect(await apply(expected)).toEqual({ applied: true });
    const cold = makeMgr();
    expect((await cold.batchPatch(id))?.installed).toBe(true);
    expect(await cold.diff(id)).toContain("unrelated");
    expect(await NodeFSP.readFile(NodePath.join(wsDir, feature), "utf8")).toContain("toolbar");
    await cold.applyReviewed(id, { ...change, operation: "undo" });
    expect(await cold.activeDist(id)).toBeUndefined();
    expect(await cold.diff(id)).toBe(original);
    expect(await index()).toEqual(before);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("preserves adapted mod receipts across an unrelated Preview and Keep in a managed editor", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "adapt-fig-keep-"),
  );
  const { fixture, mgr, id, cwd, menu, one } = await figAdaptationFixture(tmp.path);
  try {
    expect(await one.apply()).toEqual({ applied: true });
  } finally {
    await NodeFSP.rm(one.workspace, { recursive: true, force: true });
  }
  const secondFile = NodePath.join(cwd, "apps/figcraft-web/src/web.rs");
  const originalSecond = await NodeFSP.readFile(secondFile, "utf8");
  await NodeFSP.writeFile(secondFile, originalSecond + "\n// user edit\n");
  const patch = await mgr.diff(id);
  await mgr.preview(id, patch);
  await mgr.save(id);

  const cold = fixture.makeManager();
  const entry = (await cold.batchPatch(id))!;
  expect(entry.installed).toBe(true);
  await cold.applyReviewed(id, {
    operation: "remove",
    patches: [
      { id: `${id}:${NodeCrypto.hash("sha256", entry.text)}`, name: "Test", patch: entry.text },
    ],
    signal: new AbortController().signal,
  });
  expect(await NodeFSP.readFile(NodePath.join(cwd, menu), "utf8")).toContain("Default");
  expect(await NodeFSP.readFile(secondFile, "utf8")).toContain("// user edit");
});

it("rebuilds saved production for an editor without promoting a preview or changing draft bytes", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-rebuild-"),
  );
  const harness = await createTestHarness(root.path);
  const id = "figcraft";
  const mgr = harness.makeManager();
  await mgr.ensureTools(id, async () => true);
  const workspace = await mgr.prepare(id);
  const patch = await mgr.stageReviewed(id);
  await mgr.applyDraft(id, workspace, patch);
  const saved = await mgr.activeDist(id);
  const file = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  await NodeFSP.appendFile(file, "// draft\n");
  await expect(mgr.rebuild(id)).rejects.toThrow("draft");
  expect(await NodeFSP.readFile(file, "utf8")).toContain("// draft");
  expect((await mgr.activeDist(id))?.dir).toBe(saved?.dir);
  await mgr.discard(id, await mgr.diff(id));
  const failed = harness.makeManager(async () => {
    throw new Error("compiler failed");
  });
  await expect(failed.rebuild(id)).rejects.toThrow("compiler failed");
  expect((await mgr.activeDist(id))?.dir).toBe(saved?.dir);
  await mgr.rebuild(id);
  const cold = harness.makeManager();
  const active = await cold.activeDist(id);
  expect(active?.dir).not.toBe(saved?.dir);
  expect(active?.preview).toBe(false);
  expect(await NodeFSP.readFile(NodePath.join(active!.dir, "figcraft-web.js"), "utf8")).toContain(
    "Custom V1",
  );
  expect((await cold.shareDiff(id))?.patch).toBe(patch);
  await cold.rollback(id);
  expect(await cold.activeDist(id)).toBeUndefined();
});

async function savedFigcraft(
  basePath: string,
  disk: { freeBytes: () => Promise<number>; diskPollMs: number; autoInstall?: boolean },
  build?: BuildCommand,
) {
  const harness = await createTestHarness(basePath);
  const mgr = harness.makeManager(
    build ?? harness.buildCommand,
    undefined,
    undefined,
    undefined,
    disk,
  );
  const id = "figcraft";
  await mgr.ensureTools(id, async () => true);
  const workspace = await mgr.prepare(id);
  const web = NodePath.join(workspace, "apps/figcraft-web/src/web.rs");
  await NodeFSP.writeFile(web, `pub const TITLE: &str = "Saved";\n`);
  await mgr.preview(id, await mgr.diff(id));
  await mgr.save(id);
  const prior = await mgr.activeDist(id);
  // An unsaved draft that a refused or stopped build must leave alone.
  await NodeFSP.writeFile(web, `pub const TITLE: &str = "Draft";\n`);
  const appDir = NodePath.join(basePath, "store", id);
  const editions = async () =>
    (await NodeFSP.readdir(appDir)).filter((name) => name.startsWith("edition-")).sort();
  return {
    harness,
    disk,
    mgr,
    id,
    workspace,
    web,
    prior,
    appDir,
    editions,
    before: await editions(),
  };
}

// Resolves only when the guard stops the build, like a tool that keeps writing until killed.
const untilAborted = (signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });

it("lets a cold compiler keep working while it reports progress and stops it after silence", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stop = vi.fn();
    const deadline = editorCommandDeadline("trunk", stop);
    const minute = 60_000;
    vi.advanceTimersByTime(20 * minute);
    deadline.output();
    vi.advanceTimersByTime(29 * minute);
    expect(stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(minute);
    expect(stop).toHaveBeenCalledExactlyOnceWith(new Error("trunk timed out."));
    deadline.close();
  } finally {
    vi.useRealTimers();
  }
});

it("asks cold Rust builds for setup room but lets a warm rebuild start, keeping the saved version and draft", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-start-"));
  let free = 64 * 1024 ** 3;
  const builds = vi.fn();
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => free, diskPollMs: 10 },
    async (input) => {
      builds();
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        `<canvas id="figcraft_canvas">`,
      );
    },
  );
  const GiB = 1024 ** 3;
  const photocraft = editorSourceById("photocraft")!;
  expect(buildStartBytes(photocraft, true)).toBe(10 * GiB);
  expect(buildStartBytes(photocraft, false)).toBe(3 * GiB);
  expect(buildStartBytes(editorSourceById("excalidraw")!, true)).toBe(3 * GiB);
  builds.mockClear();
  const draft = await fixture.mgr.diff(fixture.id);
  const unchanged = async () => {
    expect(builds).not.toHaveBeenCalled();
    expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
    expect(await NodeFSP.readFile(fixture.web, "utf8")).toContain("Draft");
    expect(await fixture.editions()).toEqual(fixture.before);
  };
  const refusedCold = async () => {
    const cold = fixture.mgr.applyDraft(fixture.id, fixture.workspace, draft);
    await expect(cold).rejects.toBeInstanceOf(BuildDiskSpaceError);
    await expect(cold).rejects.toThrow(
      /Not enough free space to build FigCraft\. Free at least 11 GB/,
    );
    await unchanged();
  };

  // M2 had 7.5 GiB free. With no compiled target the build may grow by gigabytes.
  free = 7.5 * GiB;
  await refusedCold();
  // An interrupted compile leaves the target directory without its output.
  const output = NodePath.join(fixture.appDir, "target/wasm32-unknown-unknown/web-release");
  await NodeFSP.mkdir(NodePath.join(output, "deps"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(output, "deps/partial.rlib"), "x");
  await refusedCold();

  await NodeFSP.writeFile(NodePath.join(output, "figcraft-web.wasm"), "wasm");
  free = 3 * GiB - 1;
  await expect(fixture.mgr.applyDraft(fixture.id, fixture.workspace, draft)).rejects.toThrow(
    /Free at least 4 GB/,
  );
  await unchanged();

  free = 3 * GiB;
  await fixture.mgr.applyDraft(fixture.id, fixture.workspace, draft);
  expect(builds).toHaveBeenCalledTimes(1);
});

it("stops a prepared build before the disk fills, removing only its own output", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-warm-"));
  let free = 64 * 1024 ** 3;
  let writing = false;
  let stopped: boolean | undefined;
  const fixture = await savedFigcraft(
    tmp.path,
    // Each check while the build writes finds 1 GB less, like a growing Cargo cache.
    { freeBytes: async () => (writing ? (free -= 1_000_000_000) : free), diskPollMs: 10 },
    async (input) => {
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        `<canvas id="figcraft_canvas">`,
      );
      if (!writing) return;
      await NodeFSP.mkdir(input.env.CARGO_TARGET_DIR!, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(input.env.CARGO_TARGET_DIR!, "cache.rlib"), "x");
      await untilAborted(input.signal);
      // A stopped writer stops filling the disk.
      writing = false;
      stopped = input.signal?.aborted;
    },
  );
  const target = NodePath.join(fixture.appDir, "target");
  writing = true;
  const result = fixture.mgr.preview(fixture.id, await fixture.mgr.diff(fixture.id));
  await expect(result).rejects.toBeInstanceOf(BuildDiskSpaceError);
  await expect(result).rejects.toThrow(
    /disk is almost full\. Your current version and edits are unchanged/,
  );
  expect(stopped).toBe(true);
  // Stopped at the first check under the floor, before the next 1 GB is written.
  expect(free).toBeLessThan(BUILD_DISK_FLOOR);
  expect(free).toBeGreaterThan(BUILD_DISK_FLOOR - 1_000_000_000);
  await expect(NodeFSP.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fixture.editions()).toEqual(fixture.before);
  expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
  expect(await NodeFSP.readFile(fixture.web, "utf8")).toContain("Draft");
  expect((await fixture.mgr.status(fixture.id)).previewing).toBeFalsy();
});

// A git whose fetch starts a writer that outlives its parent shell unless the whole process group
// is stopped. The writer lets go of the output pipes, so the fetch returns as soon as git is gone.
// The pid file appears only once complete, so a stop can never leave it empty.
async function fetchWithWriter(dir: string, then = "wait") {
  const realGit = await gitBinary;
  const pidFile = NodePath.join(dir, "fetch.pid");
  await NodeFSP.writeFile(
    NodePath.join(dir, "bin/git"),
    `#!/bin/sh\ncase " $* " in *" fetch "*) /bin/sleep 600 >/dev/null 2>&1 & echo $! > "${pidFile}.tmp" && /bin/mv "${pidFile}.tmp" "${pidFile}"; ${then};; esac\nexec "${realGit}" "$@"\n`,
    { mode: 0o755, flag: "wx" },
  );
  const fetching = () =>
    NodeFSP.access(pidFile).then(
      () => true,
      () => false,
    );
  const writer = async () => Number(await NodeFSP.readFile(pidFile, "utf8"));
  return { fetching, writer };
}

const isGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

it("stops cold setup tools before the disk fills and leaves no partial checkout", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-cold-"));
  const harness = await createTestHarness(tmp.path);
  const fetch = await fetchWithWriter(tmp.path);
  // Space starts running out once the fetch is writing.
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => ((await fetch.fetching()) ? BUILD_DISK_FLOOR - 1 : 64 * 1024 ** 3),
    diskPollMs: 10,
  });
  await mgr.ensureTools("figcraft", async () => true);
  await expect(mgr.prepare("figcraft")).rejects.toBeInstanceOf(BuildDiskSpaceError);
  const writer = await fetch.writer();
  await vi.waitFor(() => expect(isGone(writer)).toBe(true));
  const appDir = NodePath.join(tmp.path, "store", "figcraft");
  expect((await NodeFSP.readdir(appDir)).filter((name) => name.startsWith("fetch-"))).toEqual([]);
  expect((await mgr.status("figcraft")).prepared).toBeFalsy();
});

it("stops every process a build started when Desktop stops its builds", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-quit-"));
  const harness = await createTestHarness(tmp.path);
  const fetch = await fetchWithWriter(tmp.path);
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 10,
  });
  await mgr.ensureTools("figcraft", async () => true);
  const preparing = mgr.prepare("figcraft");
  await vi.waitFor(async () => expect(await fetch.fetching()).toBe(true));
  const writer = await fetch.writer();
  mgr.stopBuilds();
  await expect(preparing).rejects.toThrow();
  await vi.waitFor(() => expect(isGone(writer)).toBe(true));
  expect((await mgr.status("figcraft")).prepared).toBeFalsy();
});

it("stops a tool that ignores SIGTERM and floods its output, along with everything it started", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "flood-"));
  const harness = await createTestHarness(tmp.path);
  const fetch = await fetchWithWriter(
    tmp.path,
    "trap '' TERM; /usr/bin/head -c 30000000 /dev/zero; wait",
  );
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 10,
  });
  await mgr.ensureTools("figcraft", async () => true);
  await expect(mgr.prepare("figcraft")).rejects.toThrow("git printed more output than it may.");
  const writer = await fetch.writer();
  await vi.waitFor(() => expect(isGone(writer)).toBe(true));
  expect((await mgr.status("figcraft")).prepared).toBeFalsy();
});

it("reports which step stopped and how, from what the runner saw", async () => {
  const outcomes: unknown[] = [];
  for (const [name, then] of [
    ["exits", "exit 3"],
    ["floods", "trap '' TERM; /usr/bin/head -c 30000000 /dev/zero; wait"],
  ] as const) {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stage-"));
    const harness = await createTestHarness(tmp.path);
    const fetch = await fetchWithWriter(tmp.path, then);
    const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
      freeBytes: async () => 64 * 1024 ** 3,
      diskPollMs: 10,
    });
    await mgr.ensureTools("figcraft", async () => true);
    const error = await mgr.prepare("figcraft").catch((cause: unknown) => cause);
    outcomes.push([name, reviewedFailure(error)]);
    const writer = await fetch.writer();
    // A tool that exits on its own leaves its background child; the runner only stops one it killed.
    if (name === "exits") process.kill(writer, "SIGKILL");
    await vi.waitFor(() => expect(isGone(writer)).toBe(true));
  }
  expect(outcomes).toEqual([
    ["exits", { kind: "unknown", stage: "download", cause: "exit" }],
    ["floods", { kind: "unknown", stage: "download", cause: "output-limit" }],
  ]);
});

it("hands the failed step and cause from a real setup tool through the installer to the client", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stage-wire-"));
  const harness = await createTestHarness(tmp.path);
  const fetch = await fetchWithWriter(tmp.path, "exit 3");
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 60 * 60_000,
  });
  await mgr.ensureTools("figcraft", async () => true);
  const patch = "private-patch";
  const installer = createReviewedInstaller({
    catalog: async () => [
      {
        appId: "figcraft",
        id: "figcraft:" + NodeCrypto.hash("sha256", patch),
        patch,
        name: "Stage",
        description: "",
        installed: false,
        canUndo: false,
      },
    ],
    freeBytes: async () => 64e9,
    prepare: async (id, signal) => void (await mgr.prepare(id, signal)),
    apply: async () => {},
  });
  try {
    const [item] = (await installer.handle("reviewedList")).reviewedStatus.items;
    if (!item) throw new Error("Expected the FigCraft mod in the installer catalog");
    await installer.handle("reviewedInstall", [item.id]);
    await installer.idle("figcraft");
    const [row] = (await installer.handle("reviewedList")).reviewedStatus.items;
    expect(row).toMatchObject({
      phase: "failed",
      failure: { kind: "unknown", stage: "download", cause: "exit" },
    });
    expect(JSON.stringify(row?.failure)).not.toContain(tmp.path);
  } finally {
    await installer.close();
    process.kill(await fetch.writer(), "SIGKILL");
  }
});

it("reports a stalled setup tool as a timeout, not a network failure", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stall-"));
  const harness = await createTestHarness(tmp.path);
  const fetch = await fetchWithWriter(tmp.path);
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 60 * 60_000,
  });
  await mgr.ensureTools("figcraft", async () => true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const preparing = mgr.prepare("figcraft").catch((cause: unknown) => cause);
    await vi.waitFor(async () => expect(await fetch.fetching()).toBe(true));
    vi.advanceTimersByTime(600_001);
    expect(reviewedFailure(await preparing)).toEqual({
      kind: "unknown",
      stage: "download",
      cause: "timeout",
    });
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(async () => expect(isGone(await fetch.writer())).toBe(true));
});

it.each(["clean", "dirty"])(
  "cancels a reviewed install mid-build with a %s draft",
  async (draft) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "disk-cancel-"),
    );
    const stop = new AbortController();
    const fixture = await savedFigcraft(tmp.path, {
      freeBytes: async () => 64 * 1024 ** 3,
      diskPollMs: 10,
    });
    const pidFile = NodePath.join(tmp.path, "compiler.pid");
    await NodeFSP.writeFile(
      NodePath.join(tmp.path, "bin/trunk"),
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "trunk 0.22.2"; exit; fi',
        "/bin/sleep 60 &",
        'echo $! > "' + pidFile + '.tmp" && /bin/mv "' + pidFile + '.tmp" "' + pidFile + '"',
        "wait",
      ].join("\n"),
    );
    // Hold both output pipes open in the grandchild. Killing only Trunk cannot finish the job.
    const mgr = fixture.harness.makeManager(null, undefined, undefined, undefined, {
      ...fixture.disk,
      freeBytes: async () => {
        if (await NodeFSP.stat(pidFile).catch(() => undefined)) stop.abort();
        return 64 * 1024 ** 3;
      },
    });
    if (draft === "clean")
      await NodeFSP.writeFile(fixture.web, `pub const TITLE: &str = "Saved";\n`);
    const entry = (await mgr.batchPatch(fixture.id))!;
    await expect(
      mgr.applyReviewed(fixture.id, {
        operation: "install",
        patches: [{ id: "example", name: "Footer", patch: entry.text }],
        signal: stop.signal,
      }),
    ).rejects.toThrow();
    expect(stop.signal.aborted).toBe(true);
    const compiler = Number(await NodeFSP.readFile(pidFile, "utf8"));
    await vi.waitFor(() => expect(isGone(compiler)).toBe(true));
    expect(localModWorkActive()).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect(await mgr.status(fixture.id)).toMatchObject({
        lastBuild: { outcome: "cancelled" },
      });
      expect(mgr.building(fixture.id)).toBe(false);
    }
    expect(
      (await NodeFSP.readdir(fixture.appDir)).filter((name) => name.startsWith("reviewed-")),
    ).toEqual([]);
    expect(await fixture.editions()).toEqual(fixture.before);
    expect(await mgr.activeDist(fixture.id)).toEqual(fixture.prior);
    expect((await mgr.batchPatch(fixture.id))?.installed).toBe(false);
  },
);

it("waits for a build slot, says so, and cancels at once", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "slot-cancel-"));
  const stop = new AbortController();
  const fixture = await savedFigcraft(tmp.path, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 60_000,
  });
  const compiled = NodePath.join(tmp.path, "compiled");
  await NodeFSP.writeFile(
    NodePath.join(tmp.path, "bin/trunk"),
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "trunk 0.22.2"; exit; fi',
      '/usr/bin/touch "' + compiled + '"',
      "exit 1",
    ].join("\n"),
  );
  const waiting = Promise.withResolvers<void>();
  const mgr = fixture.harness.makeManager(null, undefined, (_app, stage) => {
    if (stage === "waiting") waiting.resolve();
  });
  const entry = (await mgr.batchPatch(fixture.id))!;
  const release = await buildSlots.acquire();
  try {
    const installing = mgr.applyReviewed(fixture.id, {
      operation: "install",
      patches: [{ id: "example", name: "Footer", patch: entry.text }],
      signal: stop.signal,
    });
    await Promise.race([waiting.promise, installing]);
    stop.abort(new Error("User cancelled"));
    await expect(installing).rejects.toThrow("User cancelled");
    expect(await NodeFSP.stat(compiled).catch(() => undefined)).toBeUndefined();
  } finally {
    release();
  }
  expect(await fixture.editions()).toEqual(fixture.before);
});

it("stops an automatic update build before the disk fills and keeps serving the saved version", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-update-"));
  let free = 64 * 1024 ** 3;
  let updating = false;
  let filling = false;
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => (filling ? (free -= 1_000_000_000) : free), diskPollMs: 10 },
    async (input) => {
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      const html = NodePath.join(input.workspace, "apps/figcraft-web/index.html");
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(html),
      );
      if (!updating) return;
      filling = true;
      await untilAborted(input.signal);
    },
  );
  // Updates replay only saved work.
  await NodeFSP.writeFile(fixture.web, `pub const TITLE: &str = "Saved";\n`);
  const nativePatch = NodePath.join(tmp.path, "patches/001-native.patch");
  const text = await NodeFSP.readFile(nativePatch, "utf8");
  await NodeFSP.writeFile(nativePatch, text.replace("Edit copy in PhotoCraft", "Edit copy v2"));
  expect(await fixture.mgr.nativeBaseChanged(fixture.id)).toBe(true);
  const stages = async () =>
    (await NodeFSP.readdir(fixture.appDir)).filter((name) => name.startsWith("workspace-"));
  const state = await NodeFSP.readFile(NodePath.join(fixture.appDir, "editions.json"), "utf8");
  updating = true;
  await expect(fixture.mgr.upgrade(fixture.id, true)).rejects.toBeInstanceOf(BuildDiskSpaceError);
  expect(await stages()).toEqual([]);
  expect(await fixture.editions()).toEqual(fixture.before);
  expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
  expect(await NodeFSP.readFile(NodePath.join(fixture.appDir, "editions.json"), "utf8")).toBe(
    state,
  );
  // Mods keeps offering the update for when space is freed.
  expect(await fixture.mgr.nativeBaseChanged(fixture.id)).toBe(true);
});

it("catches a sudden drop right after a sample at the next check, then builds once space is freed", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-drop-"));
  const GiB = 1024 ** 3;
  let free = 64 * GiB;
  let checks = 0;
  let armed = false;
  let dropAfter: number | undefined;
  let stopped: boolean | undefined;
  let atAbort: number | undefined;
  const fixture = await savedFigcraft(
    tmp.path,
    {
      freeBytes: async () => {
        checks++;
        // A writer takes almost everything left between two samples.
        if (dropAfter !== undefined && checks > dropAfter)
          free = BUILD_DISK_FLOOR - 256 * 1024 ** 2;
        return free;
      },
      diskPollMs: 10,
    },
    async (input) => {
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        `<canvas id="figcraft_canvas">`,
      );
      if (!armed) return;
      armed = false;
      // The first sample of this build has passed; the next one sees the drop.
      dropAfter = checks;
      await untilAborted(input.signal);
      // Samples taken while the stopped build tears down don't count.
      atAbort = checks;
      stopped = input.signal?.aborted;
    },
  );
  const draft = await fixture.mgr.diff(fixture.id);
  checks = 0;
  armed = true;
  await expect(fixture.mgr.applyDraft(fixture.id, fixture.workspace, draft)).rejects.toBeInstanceOf(
    BuildDiskSpaceError,
  );
  expect(stopped).toBe(true);
  // Stopped one check after the drop, with the floor's headroom still free.
  expect(atAbort).toBe(dropAfter! + 1);
  expect(free).toBeGreaterThan(BUILD_DISK_FLOOR - GiB);
  expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
  expect(await fixture.editions()).toEqual(fixture.before);

  // Space is freed and the same draft builds.
  dropAfter = Number.POSITIVE_INFINITY;
  free = 64 * GiB;
  await fixture.mgr.applyDraft(fixture.id, fixture.workspace, draft);
  expect(await fixture.mgr.activeDist(fixture.id)).not.toEqual(fixture.prior);
  expect(await NodeFSP.readFile(fixture.web, "utf8")).toContain("Draft");
});

it("refuses direct cold setup without room before asking or installing, then sets up once space is freed", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-setup-"));
  const GiB = 1024 ** 3;
  const harness = await createTestHarness(tmp.path);
  let free = 7.5 * GiB;
  const mgr = harness.makeManager(harness.buildCommand, undefined, undefined, undefined, {
    freeBytes: async () => free,
    diskPollMs: 10,
  });
  const confirm = vi.fn(async () => true);
  const appDir = NodePath.join(tmp.path, "store", "figcraft");
  // M2's 7.5 GiB, then just above the 2 GiB floor.
  for (const left of [7.5 * GiB, BUILD_DISK_FLOOR + 64 * 1024 ** 2]) {
    free = left;
    const setup = mgr.ensureTools("figcraft", confirm);
    await expect(setup).rejects.toBeInstanceOf(BuildDiskSpaceError);
    await expect(setup).rejects.toThrow(
      "Not enough free space to set up FigCraft. Free at least 11 GB and try again. Your current version and edits are unchanged.",
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(await NodeFSP.readdir(appDir)).toEqual([]);
    await expect(mgr.prepare("figcraft")).rejects.toThrow(/Confirm FigCraft setup/);
  }

  free = 64 * GiB;
  await mgr.ensureTools("figcraft", confirm);
  expect(confirm).toHaveBeenCalledOnce();
  await mgr.prepare("figcraft");
  expect((await mgr.status("figcraft")).prepared).toBe(true);
});

it("refuses missing tools for a prepared app without room, keeping its edits, and needs no setup when warm", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-tools-"));
  const GiB = 1024 ** 3;
  let free = 64 * GiB;
  const fixture = await savedFigcraft(tmp.path, {
    freeBytes: async () => free,
    diskPollMs: 10,
    autoInstall: true,
  });
  const trunk = NodePath.join(tmp.path, "bin/trunk");
  const script = await NodeFSP.readFile(trunk, "utf8");
  await NodeFSP.rm(trunk);
  const confirm = vi.fn(async () => false);
  const before = (await NodeFSP.readdir(NodePath.join(tmp.path, "store"))).sort();
  for (const left of [7.5 * GiB, BUILD_DISK_FLOOR + 64 * 1024 ** 2]) {
    free = left;
    await expect(fixture.mgr.ensureTools(fixture.id, confirm)).rejects.toThrow(
      /Not enough free space to set up FigCraft\. Free at least 11 GB/,
    );
    // Downloads only start after approval, which was never asked for.
    expect(confirm).not.toHaveBeenCalled();
    expect((await NodeFSP.readdir(NodePath.join(tmp.path, "store"))).sort()).toEqual(before);
    expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
    expect(await NodeFSP.readFile(fixture.web, "utf8")).toContain("Draft");
  }

  // With room, setup gets as far as asking (declined here, so nothing downloads).
  free = 64 * GiB;
  await expect(fixture.mgr.ensureTools(fixture.id, confirm)).rejects.toThrow(/cancelled/);
  expect(confirm).toHaveBeenCalledOnce();

  // With the tools present a prepared app needs no setup, whatever the free space.
  await NodeFSP.writeFile(trunk, script, { mode: 0o755 });
  free = BUILD_DISK_FLOOR + 64 * 1024 ** 2;
  await fixture.mgr.ensureTools(fixture.id, confirm);
  expect(confirm).toHaveBeenCalledOnce();
  free = 64 * GiB;
  await fixture.mgr.applyDraft(fixture.id, fixture.workspace, await fixture.mgr.diff(fixture.id));
  expect(await fixture.mgr.activeDist(fixture.id)).not.toEqual(fixture.prior);
});

it("builds the original only with room, and tries again once space is freed", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "disk-orig-"));
  let free = 64 * 1024 ** 3;
  const fixture = await savedFigcraft(tmp.path, { freeBytes: async () => free, diskPollMs: 10 });
  const status = await fixture.mgr.status(fixture.id);
  for (const low of [7.5 * 1024 ** 3, BUILD_DISK_FLOOR + 64 * 1024 ** 2]) {
    free = low;
    await fixture.mgr.ensureOriginal(fixture.id);
    expect(await fixture.editions()).toEqual(fixture.before);
    expect(
      (await NodeFSP.readdir(fixture.appDir)).filter((n) => n.startsWith("original-")),
    ).toEqual([]);
    expect(await fixture.mgr.status(fixture.id)).toEqual(status);
    expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
  }
  free = 64 * 1024 ** 3;
  await fixture.mgr.ensureOriginal(fixture.id);
  expect(await fixture.mgr.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
  await fixture.mgr.viewOriginal(fixture.id, false);
  expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
  expect(await NodeFSP.readFile(fixture.web, "utf8")).toContain("Draft");
});

it.each(["disk", "quit"] as const)(
  "stops an original build and everything it started (%s), keeping the saved version",
  async (how) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "orig-stop-"));
    let free = 64 * 1024 ** 3;
    const fixture = await savedFigcraft(tmp.path, { freeBytes: async () => free, diskPollMs: 10 });
    const status = await fixture.mgr.status(fixture.id);
    const gitPath = NodePath.join(tmp.path, "bin/git");
    const fetch = await fetchWithWriter(tmp.path);
    const building = fixture.mgr.ensureOriginal(fixture.id);
    await vi.waitFor(async () => expect(await fetch.fetching()).toBe(true));
    const writer = await fetch.writer();
    // A background original never shows as the app's build.
    expect(fixture.mgr.building(fixture.id)).toBe(false);
    if (how === "disk") free = BUILD_DISK_FLOOR - 1;
    else fixture.mgr.stopBuilds();
    await building;
    await vi.waitFor(() => expect(isGone(writer)).toBe(true));
    expect(await fixture.editions()).toEqual(fixture.before);
    expect(
      (await NodeFSP.readdir(fixture.appDir)).filter((n) => n.startsWith("original-")),
    ).toEqual([]);
    expect(await fixture.mgr.status(fixture.id)).toEqual(status);
    expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);

    await NodeFSP.unlink(gitPath);
    free = 64 * 1024 ** 3;
    const retry =
      how === "disk"
        ? fixture.mgr
        : fixture.harness.makeManager(undefined, undefined, undefined, undefined, fixture.disk);
    await retry.ensureOriginal(fixture.id);
    expect(await retry.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
  },
);

it("starts no original build stopped while it was checking for free space", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stop-start-"));
  let checking: (() => void) | undefined;
  let release = () => {};
  const builds = vi.fn();
  const fixture = await savedFigcraft(
    tmp.path,
    {
      freeBytes: async () => {
        if (!checking) return 64 * 1024 ** 3;
        checking();
        checking = undefined;
        await new Promise<void>((resolve) => (release = resolve));
        return 64 * 1024 ** 3;
      },
      diskPollMs: 600_000,
    },
    async (input) => {
      builds();
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
    },
  );
  builds.mockClear();
  const files = await NodeFSP.readdir(fixture.appDir);
  // Holds the next free space check open.
  const reached = new Promise<void>((resolve) => (checking = resolve));
  const building = fixture.mgr.ensureOriginal(fixture.id);
  await reached;
  fixture.mgr.stopBuilds();
  madeTemps.length = 0;
  release();
  await building;
  expect(builds).not.toHaveBeenCalled();
  expect(madeTemps.filter((prefix) => prefix.startsWith(fixture.appDir))).toEqual([]);
  expect(await NodeFSP.readdir(fixture.appDir)).toEqual(files);
  expect(await fixture.mgr.activeDist(fixture.id)).toEqual(fixture.prior);
});

it("lists reviewed mods while a queued build is still running", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "list-busy-"));
  let started = () => {};
  let release = () => {};
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => 64 * 1024 ** 3, diskPollMs: 600_000 },
    async (input) => {
      if (NodePath.basename(input.workspace).startsWith("original-")) {
        started();
        await new Promise<void>((resolve) => (release = resolve));
      }
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
    },
  );
  const index = NodePath.join(fixture.workspace, ".git", "draft.index");
  const staged = await NodeFSP.readFile(index);
  const holding = new Promise<void>((resolve) => (started = resolve));
  const building = fixture.mgr.ensureOriginal(fixture.id);
  await holding;
  let listed: Awaited<ReturnType<typeof fixture.mgr.batchPatch>>;
  const listing = fixture.mgr.batchPatch(fixture.id).then((entry) => (listed = entry));
  try {
    await vi.waitFor(() => expect(listed).toMatchObject({ installed: false, prepared: true }));
  } finally {
    release();
    await building;
    await listing;
  }
  expect(await NodeFSP.readFile(index)).toEqual(staged);
  expect(
    (await NodeFSP.readdir(NodePath.join(fixture.workspace, ".git"))).filter((name) =>
      name.startsWith("list-"),
    ),
  ).toEqual([]);
});

it("removes what a quit mid-update left behind at the next launch, keeping every published version", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "leftovers-"));
  const fixture = await createTestHarness(tmp.path);
  const id = "figcraft";
  const mgr = fixture.makeManager();
  await mgr.ensureReviewed(id, async () => true);
  await mgr.prepare(id);
  const entry = (await mgr.batchPatch(id))!;
  await mgr.applyReviewed(id, {
    operation: "install",
    patches: [{ id: "footer", name: "Footer", patch: entry.text }],
    signal: new AbortController().signal,
  });
  await addBundledPatch(tmp.path, "crates/ui-egui/src/defaults.rs");
  using rename = vi.spyOn(NodeFSP, "rename");
  await mgr.upgrade(id, false);
  const appDir = NodePath.join(tmp.path, "store", id);
  const stateFile = NodePath.join(appDir, "editions.json");
  const state = JSON.parse(await NodeFSP.readFile(stateFile, "utf8"));
  // An updated app runs from a new checkout and keeps the one before it to roll back to.
  expect(state.active.id).toMatch(/^workspace-/);
  expect(state.prior?.id).toBe("workspace");
  expect(state.previous).toBeDefined();
  await NodeFSP.writeFile(NodePath.join(appDir, NodeCrypto.randomUUID()), "personal file");
  const published = (await NodeFSP.readdir(appDir)).sort();
  const dist = await mgr.activeDist(id);
  // Recreate the temporary state file a quit just before the atomic rename leaves behind.
  const staged = rename.mock.calls.find(([, to]) => to === stateFile)?.[0];
  if (typeof staged !== "string") throw new Error("Missing staged edition state");
  await NodeFSP.copyFile(stateFile, staged, NodeFSP.constants.COPYFILE_EXCL);
  const left = [
    "edition-zzzzzz",
    "workspace-zzzzzz",
    "original-zzzzzz",
    "fetch-zzzzzz",
    "reviewed-zzzzzz",
  ];
  for (const name of left) {
    await NodeFSP.mkdir(NodePath.join(appDir, name, "dist"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(appDir, name, "dist", "partial.js"), "x");
  }

  const relaunched = fixture.makeManager();
  await relaunched.checkpoints(id);
  expect((await NodeFSP.readdir(appDir)).sort()).toEqual(published);
  expect(await relaunched.activeDist(id)).toEqual(dist);
  expect(await relaunched.batchPatch(id)).toMatchObject({ installed: true });
  await relaunched.rollback(id);
  expect(await relaunched.batchPatch(id)).toMatchObject({ installed: true });
});

it("goes back to the saved version without waiting for a build, and an earlier View original never lands after it", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "back-busy-"));
  let started = () => {};
  let release = () => {};
  let holding = false;
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => 64 * 1024 ** 3, diskPollMs: 600_000 },
    async (input) => {
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
      if (!holding) return;
      started();
      await new Promise<void>((resolve) => (release = resolve));
    },
  );
  await fixture.mgr.ensureOriginal(fixture.id);
  expect(await fixture.mgr.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
  holding = true;
  const reached = new Promise<void>((resolve) => (started = resolve));
  const building = fixture.mgr.applyDraft(
    fixture.id,
    fixture.workspace,
    await fixture.mgr.diff(fixture.id),
  );
  await reached;
  // Queued behind the build, then overtaken by Back.
  const viewing = fixture.mgr.viewOriginal(fixture.id, true);
  let back: Awaited<ReturnType<typeof fixture.mgr.viewOriginal>> | undefined;
  const going = fixture.mgr.viewOriginal(fixture.id, false).then((status) => (back = status));
  try {
    await vi.waitFor(() => expect(back).toBeDefined());
    expect(back?.viewingOriginal).toBeFalsy();
  } finally {
    holding = false;
    release();
    await building;
    await going;
  }
  expect((await viewing).viewingOriginal).toBeFalsy();
  expect((await fixture.mgr.status(fixture.id)).viewingOriginal).toBeFalsy();
  expect((await fixture.mgr.activeDist(fixture.id))?.id).not.toBe(fixture.prior?.id);
});

it("retains dependencies across original and mod builds with separate workspace fingerprints", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "orig-target-"));
  const targets: { workspace: string; target: string }[] = [];
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => 64 * 1024 ** 3, diskPollMs: 600_000 },
    async (input) => {
      const target = input.env.CARGO_TARGET_DIR!;
      targets.push({ workspace: input.workspace, target });
      // Stands in for compiled engine crates, which Cargo would reuse from any checkout.
      await NodeFSP.mkdir(target, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(
          target,
          input.env.CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER ? "base.rlib" : "engine.rlib",
        ),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/src/web.rs")),
      );
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
    },
  );
  const userTarget = NodePath.join(fixture.appDir, "target");
  expect(targets.at(-1)?.target).toBe(userTarget);
  const cached = await NodeFSP.readFile(NodePath.join(userTarget, "engine.rlib"), "utf8");
  expect(cached).toContain("Saved");

  await fixture.mgr.ensureOriginal(fixture.id);
  const original = targets.at(-1)!;
  expect(NodePath.basename(original.workspace)).toMatch(/^original-/);
  expect(original.target).toBe(userTarget);
  expect(await NodeFSP.readFile(NodePath.join(userTarget, "base.rlib"), "utf8")).toContain("Stock");
  expect(await NodeFSP.readFile(NodePath.join(userTarget, "engine.rlib"), "utf8")).toBe(cached);
  expect(await fixture.mgr.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
});

it("removes private original checkouts left by a quit or crash, keeping every edition", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "orig-sweep-"));
  const fixture = await savedFigcraft(tmp.path, {
    freeBytes: async () => 64 * 1024 ** 3,
    diskPollMs: 600_000,
  });
  const left = ["original-Ab3dE9", "original-zz9ZZ1"];
  for (const name of left) {
    await NodeFSP.mkdir(NodePath.join(fixture.appDir, name, "target"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(fixture.appDir, name, "target", "engine.rlib"), "old");
  }
  const relaunched = fixture.harness.makeManager(
    undefined,
    undefined,
    undefined,
    undefined,
    fixture.disk,
  );
  await relaunched.ensureOriginal(fixture.id);
  const names = await NodeFSP.readdir(fixture.appDir);
  expect(names.filter((name) => name.startsWith("original-"))).toEqual([]);
  expect((await fixture.editions()).filter((name) => fixture.before.includes(name))).toEqual(
    fixture.before,
  );
  expect(await relaunched.activeDist(fixture.id)).toEqual(fixture.prior);
  expect(await relaunched.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
});

describe.each(["batch", "sequential", "context", "update"])(
  "composes FigCraft changes (%s)",
  (mode) => {
    const app = "figcraft";
    async function prepare(root: string) {
      const fixture = await createTestHarness(root);
      const mgr = fixture.makeManager();
      await mgr.ensureReviewed(app, async () => true);
      const cwd = await mgr.prepare(app);
      return { fixture, mgr, cwd };
    }

    let prepared: Awaited<ReturnType<typeof prepare>>;
    beforeEach(async ({ onTestFinished }) => {
      const tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "fig-stack-"));
      onTestFinished(() => tmp.remove());
      prepared = await prepare(tmp.path);
    });

    it("retains both mods after a cold start", async () => {
      const { fixture, mgr, cwd } = prepared;
      const file = "crates/ui-egui/src/menus.rs";
      const latest = (await mgr.batchPatch(app))!.text;
      const first = mode === "update" ? fixture.earlierPatch : latest;
      const classic = mode === "update" ? "Custom V0" : "Custom V1";
      const second =
        mode === "context"
          ? first
              .replace(" pub const MENU", "-pub const MENU")
              .replace("-pub const FOOTER", '+pub const MENU: &str = "Actions";\n pub const FOOTER')
              .replace(/\+pub const FOOTER.*\n/, "")
          : first.replace(classic, "Tools");
      const digest = await fixture.add("Tools", second);
      const items = [first, second, (await mgr.batchPatch(app, fixture.extra))!.text].map(
        (patch, i) => ({
          appId: app,
          id: app + ":" + NodeCrypto.hash("sha256", patch),
          patch,
          name: ["Classic", "Tools", "Title"][i]!,
          description: "",
          installed: false,
          canUndo: false,
        }),
      );
      const installer = createReviewedInstaller({
        catalog: async () => items,
        freeBytes: async () => 64e9,
        prepare: async () => {},
        apply: async (id, change) => {
          await mgr.applyReviewed(id, change);
        },
      });
      try {
        const get = async (ids: string[]) => {
          await installer.handle("reviewedInstall", ids);
          await installer.idle(app);
          expect(installer.busy()).toBe(false);
        };
        const [a, b, c] = items as [
          (typeof items)[number],
          (typeof items)[number],
          (typeof items)[number],
        ];
        if (mode === "batch") await get([a.id, b.id]);
        else {
          await get([a.id]);
          await get([b.id]);
        }
        if (mode !== "context") {
          const target = items.find((i) => !i.installed)!;
          const sibling = items.find((i) => i.installed)!;
          expect(installer.adaptationIds(target.id)).toContain(target.id);
          const mods = [target, sibling].map((i) => ({
            version: 1 as const,
            app: "figcraft" as const,
            base: fixture.revision(),
            name: i.name,
            instructions: i.name,
            patch: i.patch,
          }));
          const { candidate, prompt } = await mgr.adapt(app, { action: "reviewedAdapt", mods });
          if (!candidate) throw new Error("Missing candidate");
          try {
            expect(prompt).toContain("conflicting-files");
            expect(prompt).toContain(target.id);
            expect(prompt).toContain(sibling.id);
            expect(prompt).toContain(file);
            expect(prompt).toContain("trunk build");
            if (mode === "batch") await get([c.id]);
            const copy = NodePath.join(candidate.workspace, file);
            await NodeFSP.writeFile(
              copy,
              (await NodeFSP.readFile(copy, "utf8")).replace(
                /Custom V[01]|Tools/,
                classic + " + Tools",
              ),
            );
            const { patch } = await mgr.adapt(app, { action: "reviewedInspect", mods, candidate });
            await mgr.adapt(app, { action: "reviewedApply", mods, candidate, expected: patch });
          } finally {
            await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
          }
        }
        if (mode === "update") {
          const offered = await mgr.batchPatch(app);
          expect(offered?.replacement?.patch).toBe(latest);
          const replacement = offered!.replacement!;
          const row = { ...a, id: replacement.id, replacement };
          const upgrade = createReviewedInstaller({
            catalog: async () => [row],
            freeBytes: async () => 64e9,
            prepare: async () => {},
            apply: async (id, change) => {
              await mgr.applyReviewed(id, change);
            },
          });
          try {
            await upgrade.handle("reviewedUpdate", [row.id]);
            await upgrade.idle(app);
            const status = (await upgrade.handle("reviewedList")).reviewedStatus.items[0]!;
            expect(status).toMatchObject({
              canAdapt: true,
              canDiagnose: false,
              failure: { kind: "conflict" },
            });
            expect(upgrade.canAdaptUpdate(row.id, status.attempt!.id, row)).toBe(true);
            expect(upgrade.canAdaptUpdate(row.id, "stale", row)).toBe(false);
            const mods = [{ ...a, patch: latest }, b].map((i) => ({
              version: 1 as const,
              app: "figcraft" as const,
              base: fixture.revision(),
              name: i.name,
              instructions: i.name,
              patch: i.patch,
            }));
            const request = { mods, previousPatch: first };
            const { candidate, prompt } = await mgr.adapt(app, {
              action: "reviewedAdapt",
              ...request,
            });
            if (!candidate) throw new Error("Missing update copy");
            try {
              expect(prompt).toContain("Custom V0");
              expect(prompt).toContain("Custom V1");
              const copy = NodePath.join(candidate.workspace, file);
              await NodeFSP.writeFile(
                copy,
                (await NodeFSP.readFile(copy, "utf8")).replace("Custom V0", "Custom V1"),
              );
              const { patch } = await mgr.adapt(app, {
                action: "reviewedInspect",
                candidate,
                ...request,
              });
              // The recorded combination still matches the entire saved source.
              await mgr.adapt(app, {
                action: "reviewedApply",
                candidate,
                expected: patch,
                ...request,
              });
              expect((await mgr.batchPatch(app))?.replacement).toBeUndefined();
              expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain(
                "Custom V1 + Tools",
              );
            } finally {
              await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
            }
          } finally {
            await upgrade.close();
          }
        }
        if (mode === "sequential") await get([c.id]);
        const cold = fixture.makeManager();
        expect((await cold.batchPatch(app))?.installed).toBe(true);
        expect((await cold.batchPatch(app, digest))?.installed).toBe(true);
        // Removal uses the same persisted receipts regardless of how the pair was installed.
        if (mode !== "sequential") return;
        const remove = async (item: typeof a) =>
          cold.applyReviewed(app, {
            operation: "remove",
            patches: [item],
            signal: new AbortController().signal,
          });
        // Both mods share one line. The one added last comes out first.
        const files = async (folder: string) =>
          Object.fromEntries(
            await Promise.all(
              (await NodeFSP.readdir(folder, { recursive: true, withFileTypes: true }))
                .filter((item) => item.isFile() && !item.parentPath.includes("/.git"))
                .map(async (item) => {
                  const path = NodePath.join(item.parentPath, item.name);
                  return [path, await NodeFSP.readFile(path, "utf8")] as const;
                }),
            ),
          );
        // Everything the person has: their source, the version that opens, and the mods in it.
        const kept = async () => {
          const { dir } = (await cold.activeDist(app))!;
          return {
            dir,
            source: await files(cwd),
            edition: await files(NodePath.dirname(dir)),
            draft: await cold.diff(app),
            installed: [
              (await cold.batchPatch(app))?.installed,
              (await cold.batchPatch(app, digest))?.installed,
              (await cold.batchPatch(app, fixture.extra))?.installed,
            ],
          };
        };
        const before = await kept();
        const line = classic + " + Tools";
        expect(before.source[NodePath.join(cwd, file)]).toContain(line);
        expect(before.edition[NodePath.join(before.dir, "figcraft-web.js")]).toContain(line);
        expect(Object.keys(before.edition).join()).toContain("adapted.json");
        expect(before.installed).toEqual([true, true, true]);
        await remove(a);
        expect((await kept()).installed).toEqual([false, true, true]);
        expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("Tools");
        await cold.applyReviewed(app, {
          operation: "undo",
          patches: [a],
          signal: new AbortController().signal,
        });
        expect(await kept()).toEqual(before);
        await remove(b);
        expect((await cold.batchPatch(app))?.installed).toBe(true);
        expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain(classic);
        await remove(a);
        expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("Default");
        expect((await cold.batchPatch(app, fixture.extra))?.installed).toBe(true);
      } finally {
        await installer.close();
      }
    });
  },
);

it("preempts a background original build when a reviewed mod install starts and retries it later", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "orig-preempt-"),
  );
  let originalStarted = () => {};
  const originalReady = new Promise<void>((resolve) => (originalStarted = resolve));
  let originalSignal: AbortSignal | undefined;
  let originalRuns = 0;
  let observedReleaseEnv: Record<string, string | undefined> | undefined;
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => 64 * 1024 ** 3, diskPollMs: 600_000 },
    async (input) => {
      observedReleaseEnv = input.env;
      if (NodePath.basename(input.workspace).startsWith("original-")) {
        originalRuns += 1;
        if (originalRuns === 1) {
          originalSignal = input.signal;
          originalStarted();
          await new Promise<void>((_resolve, reject) => {
            input.signal?.addEventListener("abort", () => reject(input.signal?.reason), {
              once: true,
            });
          });
        }
      }
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
    },
  );

  // Fast interactive Cargo overrides must also cover `cargoProfile: "release"` (e.g. PDFCraft).
  expect(observedReleaseEnv).toMatchObject({
    CARGO_PROFILE_RELEASE_LTO: "false",
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16",
    CARGO_PROFILE_RELEASE_OPT_LEVEL: "1",
    CARGO_PROFILE_RELEASE_INCREMENTAL: "true",
  });

  const background = fixture.mgr.ensureOriginal(fixture.id);
  await originalReady;
  expect(originalSignal?.aborted).toBe(false);

  // User starts another mod install: ensureReviewed + prepare must preempt ensureOriginal immediately.
  await fixture.mgr.ensureReviewed(fixture.id, async () => true);
  await fixture.mgr.prepare(fixture.id);
  await background;

  expect(originalSignal?.aborted).toBe(true);
  expect(
    (await NodeFSP.readdir(fixture.appDir)).filter((name) => name.startsWith("original-")),
  ).toEqual([]);

  // Preempted ensureOriginal is not permanently suppressed and succeeds once idle.
  await fixture.mgr.ensureOriginal(fixture.id);
  expect(originalRuns).toBe(2);
  expect(await fixture.mgr.viewOriginal(fixture.id, true)).toMatchObject({ viewingOriginal: true });
});

it("rejects a queued prepare immediately when its AbortSignal aborts", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "prep-abort-"));
  let holdNext = false;
  let releaseHold = () => {};
  let holdStarted = () => {};
  const holding = new Promise<void>((resolve) => (holdStarted = resolve));
  const fixture = await savedFigcraft(
    tmp.path,
    { freeBytes: async () => 64 * 1024 ** 3, diskPollMs: 600_000 },
    async (input) => {
      if (holdNext) {
        holdNext = false;
        holdStarted();
        await new Promise<void>((resolve) => (releaseHold = resolve));
      }
      await NodeFSP.mkdir(input.distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(input.distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(input.workspace, "apps/figcraft-web/index.html")),
      );
    },
  );
  const patch = await fixture.mgr.diff(fixture.id);
  holdNext = true;
  const preview = fixture.mgr.preview(fixture.id, patch);
  await holding;
  const controller = new AbortController();
  const preparing = fixture.mgr.prepare(fixture.id, controller.signal);
  const cancelError = new Error("User cancelled");
  controller.abort(cancelError);
  await expect(preparing).rejects.toThrow("User cancelled");
  releaseHold();
  await preview;
});

it.each([
  [
    "filmcraft",
    "0.21.1",
    "b2853f13f27f3bafdaf96666f9c5f121bf98f7df",
    "b076417b5880bd4154bd22f00695b1d28c6bea83",
  ],
  [
    "soundcraft",
    "0.21.0",
    "8e700934fd37f74377b21d8625329ac517012e54",
    "cc9269cd8d8258785dac603fba3122e5d2556795",
  ],
  [
    "materialcraft",
    "0.5.0",
    "c913d46dd0d04061be13b885212dc366e6a89123",
    "c1db6d1a8ed772191241c3d185e2104be84d8691",
  ],
  [
    "effectcraft",
    "0.26.0",
    "c9339144c4ed1c5fc58292273b1c2c81c6116b58",
    "b076417b5880bd4154bd22f00695b1d28c6bea83",
  ],
  [
    "deckcraft",
    "0.20.0",
    "99f845c691382f9d6e38d224cd19b617ac49096d",
    "37827adc41fd165f9a9234ac40f94dbad353aa69",
  ],
  [
    "wordcraft",
    "0.21.0",
    "261c6192c03d90fe6de6ca2ccd4beae37f865159",
    "b076417b5880bd4154bd22f00695b1d28c6bea83",
  ],
] as const)(
  "builds %s against the released web, fonts and WASM pins",
  async (id, version, revision, fontsRevision) => {
    const { editorSourceById } = await import("@agent-native/shell/editorSources");
    expect(editorSourceById(id)).toMatchObject({
      kind: "rust-trunk",
      version,
      revision,
      fontsRevision,
      wasmBindgen: id === "materialcraft" ? "0.2.130" : "0.2.129",
      minRustMinor: 95,
      webDir: id === "filmcraft" || id === "effectcraft" ? `apps/${id}-web/web` : `apps/${id}-web`,
      cargoBin: `${id}-web`,
      canvasId: `${id}_canvas`,
    });
  },
);

it.each([
  ["filmcraft", "crates/codecs/", "crates/export/"],
  ["effectcraft", "crates/export/", "crates/media/"],
])("allows %s's build files only in the bundled base patch", async (id, crate, other) => {
  const spec = editorSourceById(id)!;
  const bundled = await NodeFSP.readFile(
    new URL(`../../../../agent-native/upstream/mods/${id}/001-wasm-h264.patch`, import.meta.url),
    "utf8",
  );
  expect(validEditorPatch(spec, bundled, "base")).toBe(true);
  expect(validEditorPatch(spec, bundled)).toBe(false);
  for (const patch of bundled.split(/(?=^diff --git )/m))
    if (/^diff --git \S*Cargo\./.test(patch)) expect(validEditorPatch(spec, patch)).toBe(false);
  expect(validEditorPatch(spec, bundled.replaceAll(crate, other), "base")).toBe(false);
});

it("builds the FilmCraft library with its own loader and audio worklet", async () => {
  const { buildFilmCraft } = await import("./FilmCraftBuild.ts");
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "filmcraft-"));
  const dist = NodePath.join(tmp.path, "dist");
  const target = NodePath.join(tmp.path, "target");
  const assets = ["index.html", "favicon.png", "audio-worklet.js"];
  for (const file of assets) await NodeFSP.writeFile(NodePath.join(tmp.path, file), file);
  const commands: string[][] = [];
  await buildFilmCraft(tmp.path, target, dist, async (cmd, args) => {
    commands.push([cmd, ...args]);
    if (cmd === "wasm-bindgen") await NodeFSP.mkdir(dist);
    return "";
  });
  expect(commands).toEqual([
    [
      "cargo",
      "build",
      "--locked",
      "--target",
      "wasm32-unknown-unknown",
      "-p",
      "filmcraft-web",
      "--lib",
    ],
    [
      "wasm-bindgen",
      "--target",
      "web",
      "--no-typescript",
      "--out-dir",
      dist,
      "--out-name",
      "filmcraft_web",
      NodePath.join(target, "wasm32-unknown-unknown", "debug", "filmcraft_web.wasm"),
    ],
  ]);
  for (const file of assets) {
    expect(await NodeFSP.readFile(NodePath.join(dist, file), "utf8")).toBe(file);
  }
});

it("packages the EffectCraft web loader and worker through its pinned Cargo task without Trunk", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "effectcraft-"));
  const { editorSourceById } = await import("@agent-native/shell/editorSources");
  const spec = editorSourceById("effectcraft");
  if (spec?.kind !== "rust-trunk") throw new Error("Missing EffectCraft spec");
  const bin = NodePath.join(tmp.path, "bin");
  const toolPath = await makeFakeTools(bin, NodePath.join(tmp.path, "sysroot"));
  await NodeFSP.unlink(NodePath.join(bin, "trunk"));
  await NodeFSP.writeFile(
    NodePath.join(bin, "cargo"),
    `#!/bin/sh
set -eu
if [ "$1" = "--version" ]; then echo "cargo 1.101.0 (test)"; exit 0; fi
test "$*" = "run --locked -p xtask -- web"
dist="$CARGO_TARGET_DIR/web/dist"
/bin/mkdir -p "$dist"
/bin/cp apps/effectcraft-web/web/index.html "$dist"
echo "worker" > "$dist/worker.js"
`,
  );
  const source = NodePath.join(tmp.path, "upstream");
  const revision = await makeFixtureRepo(source, {
    NOTICE: "EffectCraft notices\n",
    "LICENSE-MIT": "Editor license\n",
    "ATTRIBUTION.md": "Editor credits\n",
    "Cargo.toml": "[workspace]\n",
    "Cargo.lock": "version = 4\n",
    "crates/export/Cargo.toml": "[package]\n",
    "apps/effectcraft-web/web/index.html": '<canvas id="effectcraft_canvas"></canvas>\n',
    "crates/ui-egui/src/lib.rs": 'pub const TITLE: &str = "Original";\n',
  });
  const fontsSource = NodePath.join(tmp.path, "fonts");
  const fontsRevision = await makeFixtureRepo(fontsSource, {
    "ATTRIBUTION.md": "Font credits\n",
    "LICENSE-MIT": "Font license\n",
    "fonts/example/OFL.txt": "Example font terms\n",
  });
  const mgr = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
    resolveSpec: () => ({ ...spec, source, revision, fontsSource, fontsRevision }),
    env: { PATH: toolPath },
    freeBytes: async () => 64 * 1024 ** 3,
  });
  await mgr.ensureTools(spec.id, async (request) => request.tools.length === 0);
  const workspace = await mgr.prepare(spec.id);
  await NodeFSP.writeFile(
    NodePath.join(workspace, "crates/ui-egui/src/lib.rs"),
    'pub const TITLE: &str = "Modified";\n',
  );
  const preview = await mgr.preview(spec.id, await mgr.diff(spec.id));
  for (const [name, expected] of [
    ["NOTICE", "EffectCraft notices\n"],
    ["LICENSE-MIT", "Editor license\n"],
    ["ATTRIBUTION.md", "Editor credits\n"],
    ["font-notices/LICENSE-MIT", "Font license\n"],
    ["font-notices/ATTRIBUTION.md", "Font credits\n"],
    ["font-notices/fonts/example/OFL.txt", "Example font terms\n"],
  ] as const) {
    expect(await NodeFSP.readFile(NodePath.join(preview.distDir, name), "utf8")).toBe(expected);
  }
  expect(await NodeFSP.readFile(NodePath.join(preview.distDir, "worker.js"), "utf8")).toBe(
    "worker\n",
  );
});

it("stages static JS Paint runtime files, applies both reviewed mods independently, serves via LauncherPackages, and rolls back", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "jspaint-static-"),
  );
  const upstreamDir = NodePath.join(tmp.path, "jspaint-upstream");
  const profileDir = NodePath.join(tmp.path, "profile");
  const binDir = NodePath.join(tmp.path, "bin");
  const modsDir = NodePath.join(tmp.path, "mods");
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(modsDir, { recursive: true });

  const realGit = (await execFile("which", ["git"])).stdout.trim();
  await NodeFSP.writeFile(NodePath.join(binDir, "git"), `#!/bin/sh\nexec "${realGit}" "$@"\n`, {
    mode: 0o755,
  });

  const rev = await makeFixtureRepo(upstreamDir, {
    "index.html": "<!doctype html><title>JS Paint</title><script src='src/tools.js'></script>\n",
    "src/tools.js": "export const brush = 'stock';\n",
    "src/menus.js": "export const menus = ['View'];\n",
    "styles/layout.css": "body { margin: 0; }\n",
    "lib/tracky-mouse/core/tracky-mouse.js": "runtime",
    "lib/tracky-mouse/website/index.html": "demo",
    "tests/should-not-ship.txt": "ignored test file\n",
  });

  const patchMirror = [
    "diff --git a/src/tools.js b/src/tools.js",
    "--- a/src/tools.js",
    "+++ b/src/tools.js",
    "@@ -1 +1 @@",
    "-export const brush = 'stock';",
    "+export const brush = 'mirror';",
    "",
  ].join("\n");
  const patchTile = [
    "diff --git a/src/menus.js b/src/menus.js",
    "--- a/src/menus.js",
    "+++ b/src/menus.js",
    "@@ -1 +1 @@",
    "-export const menus = ['View'];",
    "+export const menus = ['View', 'Tile Preview'];",
    "",
  ].join("\n");
  const mirrorSha = NodeCrypto.hash("sha256", patchMirror);
  const tileSha = NodeCrypto.hash("sha256", patchTile);
  await NodeFSP.mkdir(NodePath.join(modsDir, "reviewed"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(modsDir, "reviewed", rev + ".patch"), patchMirror);
  await NodeFSP.writeFile(NodePath.join(modsDir, "reviewed", tileSha + ".patch"), patchTile);

  const jspaint = editorSourceById("jspaint");
  if (jspaint?.kind !== "static") throw new Error("Expected a static JS Paint edition");
  const spec: EditorSourceSpec = {
    ...jspaint,
    source: upstreamDir,
    revision: rev,
    reviewedPatchSha256: mirrorSha,
    additionalReviewedPatches: [
      { name: "Tile preview", description: "Repeat the canvas", sha256: tileSha },
    ],
    files: ["index.html", "src", "styles", "lib"],
  };

  const makeMgr = () =>
    createEditorSourceEditions(profileDir, {
      resolveSpec: (id) => (id === "jspaint" ? spec : undefined),
      basePatchesDir: () => modsDir,
      env: { PATH: `${binDir}${NodePath.delimiter}/usr/bin:/bin` },
    });

  const mgr = makeMgr();
  await mgr.ensureTools("jspaint", async () => true);
  await mgr.prepare("jspaint");

  // Apply both reviewed mods together using the real static staging path (no mock buildCommand).
  await mgr.applyReviewed("jspaint", {
    operation: "install",
    patches: [
      { id: "jspaint:" + mirrorSha, name: "Mirror brush", patch: patchMirror },
      { id: "jspaint:" + tileSha, name: "Tile preview", patch: patchTile },
    ],
    signal: new AbortController().signal,
  });

  const cold = makeMgr();
  expect((await cold.batchPatch("jspaint"))?.installed).toBe(true);
  expect((await cold.batchPatch("jspaint", tileSha))?.installed).toBe(true);

  const packages = createLauncherPackages(tmp.path, "t3code-dev://app", [], Date.now, {
    resolveEdition: (app) => cold.activeDist(app),
  });
  try {
    const html = await (
      await packages.serve(new Request("t3code-dev://jspaint.artcraft.invalid/"))
    ).text();
    expect(html).toContain("JS Paint");
    const toolsJs = await (
      await packages.serve(new Request("t3code-dev://jspaint.artcraft.invalid/src/tools.js"))
    ).text();
    expect(toolsJs).toContain("mirror");
    const menusJs = await (
      await packages.serve(new Request("t3code-dev://jspaint.artcraft.invalid/src/menus.js"))
    ).text();
    expect(menusJs).toContain("Tile Preview");
    // Unlisted files outside spec.files must never enter the served static edition.
    const testFile = await packages.serve(
      new Request("t3code-dev://jspaint.artcraft.invalid/tests/should-not-ship.txt"),
    );
    expect(testFile.status).toBe(404);
    const tracky = "t3code-dev://jspaint.artcraft.invalid/lib/tracky-mouse/";
    expect(await (await packages.serve(new Request(tracky + "core/tracky-mouse.js"))).text()).toBe(
      "runtime",
    );
    expect((await packages.serve(new Request(tracky + "website/index.html"))).status).toBe(404);

    // Removing Mirror brush leaves Tile preview active and restores stock tools.js.
    await cold.applyReviewed("jspaint", {
      operation: "remove",
      patches: [{ id: "jspaint:" + mirrorSha, name: "Mirror brush", patch: patchMirror }],
      signal: new AbortController().signal,
    });
    expect((await cold.batchPatch("jspaint"))?.installed).toBe(false);
    expect((await cold.batchPatch("jspaint", tileSha))?.installed).toBe(true);
    const toolsAfterRemove = await (
      await packages.serve(new Request("t3code-dev://jspaint.artcraft.invalid/src/tools.js"))
    ).text();
    expect(toolsAfterRemove).toContain("stock");
    const menusAfterRemove = await (
      await packages.serve(new Request("t3code-dev://jspaint.artcraft.invalid/src/menus.js"))
    ).text();
    expect(menusAfterRemove).toContain("Tile Preview");

    // With no packaged fallback, removing the last mod must leave a runnable local edition.
    await cold.applyReviewed("jspaint", {
      operation: "remove",
      patches: [{ id: "jspaint:" + tileSha, name: "Tile preview", patch: patchTile }],
      signal: new AbortController().signal,
    });
    const stock = await packages.serve(
      new Request("t3code-dev://jspaint.artcraft.invalid/src/menus.js"),
    );
    expect(await stock.text()).toBe("export const menus = ['View'];\n");
  } finally {
    packages.close();
  }
});

it.each([
  ["opencode", "packages/gui-plugins/src/review/panel.tsx"],
  ["posthog", "frontend/src/scenes/dashboard/Dashboard.tsx"],
] as const)(
  "sends a %s compile error in a reviewed change back to the agent without compiler output",
  async (id, file) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(await NodeFSP.realpath(NodeOS.tmpdir()), "src-build-"),
    );
    const real = editorSourceById(id);
    if (real?.kind !== "bun-vite" && real?.kind !== "pnpm-esbuild")
      throw new Error("Expected a Bun or pnpm editor.");
    const bin = NodePath.join(tmp.path, "bin");
    const errorFile = NodePath.join(tmp.path, "build-error.txt");
    await NodeFSP.mkdir(bin);
    await writeFixtureGit(bin);
    const exe = (name: string, script: string) =>
      NodeFSP.writeFile(NodePath.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    // Stands in for Vite and the PostHog esbuild script. Both run through the real build runner.
    await exe(
      "node",
      `if [ "$1" = "-v" ]; then echo v${real.nodeMajor}.24.0; exit 0; fi
if [ -f "${errorFile}" ]; then root="\${PWD%/${real.webDir}}"; /usr/bin/sed "s#@ROOT@#$root#g" "${errorFile}" >&2; exit 1; fi
case "$1" in *vite.js|build.mjs) ;; *) exit 0 ;; esac
/bin/mkdir -p dist
/usr/bin/printf '<!doctype html><title>${real.entryMarker}</title><div id="${real.entryMarker}"></div>\\n' > dist/index.html`,
    );
    await exe(
      "bun",
      `if [ "$1" = "--version" ]; then echo 1.4.5; exit 0; fi
if [ "$1" = "install" ]; then /bin/mkdir -p node_modules/vite/bin; : > node_modules/vite/bin/vite.js; fi`,
    );
    await exe("pnpm", `if [ "$1" = "--version" ]; then echo 11.28.5; fi`);

    const upstream = NodePath.join(tmp.path, "upstream");
    const files: Record<string, string> = {
      [NodePath.join(real.webDir, real.kind === "pnpm-esbuild" ? "src/index.html" : "index.html")]:
        `<!doctype html><title>${real.entryMarker}</title>\n`,
      [file]: "export const title = 'Stock';\n",
    };
    for (const root of real.editableRoots)
      if (root.endsWith("/") && !file.startsWith(root)) files[root + "keep.ts"] = "// keep\n";
      else if (!root.endsWith("/")) files[root] = "// keep\n";
    if (real.kind === "pnpm-esbuild")
      for (const prereq of real.workspacePrereqs)
        if (prereq.dir) files[NodePath.join(prereq.dir, "package.json")] = "{}\n";
    const revision = await makeFixtureRepo(upstream, files);
    const patch = [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      "@@ -1 +1 @@",
      "-export const title = 'Stock';",
      "+export const title = 'Reviewed';",
      "",
    ].join("\n");
    const digest = NodeCrypto.hash("sha256", patch);
    await NodeFSP.mkdir(NodePath.join(tmp.path, "reviewed"));
    await NodeFSP.writeFile(NodePath.join(tmp.path, "reviewed", revision + ".patch"), patch);
    const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
      resolveSpec: () => ({ ...real, source: upstream, revision, reviewedPatchSha256: digest }),
      env: { PATH: bin },
      basePatchesDir: () => tmp.path,
      freeBytes: async () => 10_000_000_000,
      diskPollMs: 600_000,
    });
    const get = () =>
      editions.applyReviewed(id, {
        operation: "install",
        signal: new AbortController().signal,
        patches: [{ id: id + ":" + digest, name: "Test", patch }],
      });
    await editions.ensureTools(id, async () => true);
    await editions.prepare(id);
    const prior = await editions.activeDist(id);

    const raw = "/private/secret/path";
    await NodeFSP.writeFile(
      errorFile,
      `[vite:esbuild] Transform failed with 1 error:\n@ROOT@/${file}:12:4: ERROR: The symbol "${raw}" has already been declared\n`,
    );
    const error = await get().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({
      _tag: "ReviewedConflict",
      sourceBuild: true,
      message: `Fix the duplicate declaration or export at ${file}:12:4.`,
    });
    expect(String((error as Error).message)).not.toContain(raw);
    expect(await editions.activeDist(id)).toEqual(prior);
    expect((await editions.batchPatch(id, digest))?.installed).toBe(false);

    await NodeFSP.rm(errorFile);
    await get();
    expect((await editions.batchPatch(id, digest))?.installed).toBe(true);
  },
);

it.each(["stdout", "stderr"])(
  "retains openDAW's V8 failure on %s despite a long stack and npm's stderr summary",
  async (stream) => {
    // The fixture simulates the entire toolchain so both streams reach the failing npm build on macOS.
    using _appleTools = vi.spyOn(AppleTools, "hasAppleTools").mockResolvedValue(true);
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "daw-heap-"));
    const bin = NodePath.join(tmp.path, "bin");
    const npm = NodePath.join(tmp.path, "lib/node_modules/npm/bin");
    await NodeFSP.mkdir(bin);
    await NodeFSP.mkdir(npm, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(npm, "npm-cli.js"), "");
    await writeFixtureGit(bin);
    const tool = (name: string, script: string) =>
      NodeFSP.writeFile(NodePath.join(bin, name), "#!/bin/sh\n" + script + "\n", { mode: 0o755 });
    await NodeFSP.mkdir(NodePath.join(tmp.path, "toolchains/nightly-aarch64-apple-darwin"), {
      recursive: true,
    });
    await tool("rustup", "echo rust-src\necho rust-std-wasm32-unknown-unknown");
    for (const name of ["cargo", "rustc"]) await tool(name, "echo nightly");
    for (const name of ["npm", "npx"]) await tool(name, "exit 1");
    await tool(
      "node",
      `
    if [ "$1" = "-v" ]; then echo v26.14.0; exit 0; fi
    case "$2" in
      --version) echo 11.21.3 ;;
      ci) test -z "$npm_config_node_options" ;;
      run)
        test "$npm_config_node_options" = "--enable-source-maps --max-old-space-size=4096" || exit 2
        {
          echo '@opendaw/app-studio:build: FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'
          printf '%4096s\\n' 'stack'
        } >&${stream === "stdout" ? 1 : 2}
        echo 'ERROR command /private/fixture/npm run build exited (134)' >&2
        exit 1 ;;
      *) exit 2 ;;
    esac`,
    );
    const source = NodePath.join(tmp.path, "source");
    const revision = await makeFixtureRepo(source, {
      "packages/app/studio/index.html": "openDAW Studio",
      "packages/app/studio/src/boot.ts": "export {}",
      "packages/lib/dom/src/css-utils.ts": "export {}",
      "packages/lib/dom/src/files.ts": "export {}",
    });
    const spec = { ...editorSourceById("opendaw")!, source, revision };
    const editions = createEditorSourceEditions(NodePath.join(tmp.path, "profile"), {
      resolveSpec: () => spec,
      autoInstall: false,
      env: {
        PATH: bin,
        RUSTUP_HOME: tmp.path,
        NODE_OPTIONS: "--enable-source-maps",
      },
      freeBytes: async () => 64e9,
    });
    await editions.ensureTools(spec.id, async () => true);
    await expect(editions.installBase(spec.id)).rejects.toThrow(
      /^npm failed\. JavaScript heap out of memory\.$/,
    );
    expect(await editions.activeDist(spec.id)).toBeUndefined();
  },
);

it("rejects a FigCraft preview withdrawn while building and keeps the draft", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "fig-preview-"));
  const id = "figcraft";
  const revision = "d".repeat(40);
  let revoked: string[] = [];
  const safety = createCommunitySafety(tmp.path, async () => ({ status: 200, json: { revoked } }));
  const harness = await createTestHarness(tmp.path, "Default", [], safety);
  const editor = harness.makeManager(async (input) => {
    await harness.buildCommand(input);
    revoked = [revision];
  });
  await editor.ensureTools(id, async () => true);
  await editor.prepare(id);
  const patch = await editor.stageReviewed(id);
  await safety.begin(id, { sha: patchSha(patch), title: "Theme", revision });
  await safety.check(patch, (await safety.pending(id))!);
  await expect(editor.preview(id, patch)).rejects.toThrow("blocked");
  expect(await editor.diff(id)).toBe(patch);
  expect((await editor.status(id)).preview).toBe(false);
});

it("refuses a withdrawn FigCraft stack from History and Personal Apps after uninstall", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "fig-stack-"));
  const id = "figcraft";
  const revision = "d".repeat(40);
  let revoked: string[] = [];
  const safety = createCommunitySafety(tmp.path, async () => ({ status: 200, json: { revoked } }));
  const harness = await createTestHarness(tmp.path, "Default", [], safety);
  const editor = harness.makeManager();
  await editor.ensureTools(id, async () => true);
  const cwd = await editor.prepare(id);
  const patch = await editor.stageReviewed(id);
  await safety.begin(id, { sha: patchSha(patch), title: "Theme", revision });
  await editor.preview(id, patch);
  await editor.save(id);
  await safety.keep(id, await editor.modVersion(id));
  await NodeFSP.appendFile(NodePath.join(cwd, "apps/figcraft-web/src/web.rs"), "// second\n");
  const next = await editor.diff(id);
  await safety.begin(id, { sha: patchSha(next), title: "Shortcuts" });
  await editor.preview(id, next);
  await editor.save(id);
  await safety.keep(id, await editor.modVersion(id));
  const saved = await editor.personalEdition(id);
  const [last, first] = (await editor.checkpoints(id)).checkpoints;
  await editor.restoreCheckpoint(id, "original");
  revoked = [revision];
  await expect(editor.restoreCheckpoint(id, first!.id)).rejects.toThrow("blocked");
  await expect(editor.restoreCheckpoint(id, last!.id)).rejects.toThrow("blocked");
  await expect(editor.rollback(id)).rejects.toThrow("blocked");
  expect(await editor.diff(id)).toBe("");
  expect((await editor.personalEdition(id)).patch).toBe("");
  await editor.remove(id);
  await safety.removed(id);
  const cold = harness.makeManager();
  await cold.ensureTools(id, async () => true);
  await cold.prepare(id);
  await expect(cold.restorePersonal(id, saved, "")).rejects.toThrow("blocked");
});

it("pins personal editions to bundled edits and keeps the restored source private", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-personal-"),
  );
  const harness = await createTestHarness(tmp.path);
  const id = "figcraft";
  const author = harness.makeManager();
  const stock = await author.personalEdition(id);
  expect(stock.base).toMatch(new RegExp("^" + harness.revision() + ":[a-f0-9]{64}$"));
  expect(stock.patch).toBe("");
  await author.ensureTools(id, async () => true);
  const original = await author.prepare(id);
  await author.preview(id, await author.stageReviewed(id));
  await author.save(id);
  const titlePath = (workspace: string) => NodePath.join(workspace, "apps/figcraft-web/src/web.rs");
  await NodeFSP.appendFile(titlePath(original), "// unsaved\n");
  const saved = await author.personalEdition(id);
  expect(saved.patch).toContain("Custom V1");
  expect(saved.patch).not.toContain("unsaved");

  const profile = NodePath.join(tmp.path, "recipient");
  const next = harness.makeManager(undefined, profile);
  await next.ensureTools(id, async () => true);
  const workspace = await next.prepare(id);
  await expect(
    next.restorePersonal(id, { ...saved, base: harness.revision() }, ""),
  ).rejects.toThrow("update");
  const installed = await next.restorePersonal(id, saved, "");
  expect(installed.saved).toBe(true);
  const cold = harness.makeManager(undefined, profile);
  expect(await cold.personalEdition(id)).toEqual(saved);
  expect(await cold.shareDiff(id)).toBeUndefined();
  const history = await cold.checkpoints(id);
  expect(history.savedDigest).toBeUndefined();
  expect(
    await NodeFSP.readFile(
      NodePath.join((await cold.activeDist(id))!.dir, "figcraft-web.js"),
      "utf8",
    ),
  ).toContain("Custom V1");
  await NodeFSP.appendFile(titlePath(workspace), "// new local edit\n");
  await cold.preview(id, await cold.diff(id));
  await expect(cold.restorePersonal(id, stock, saved.patch)).rejects.toThrow("preview");
  await cold.save(id);
  const latest = await cold.shareDiff(id);
  expect(latest?.patch).toContain("new local edit");
  expect(latest?.patch).not.toContain("Custom V1");
  await cold.restoreCheckpoint(id, history.checkpoints[0]!.id);
  expect(await cold.personalEdition(id)).toEqual(saved);
  expect(await cold.shareDiff(id)).toBeUndefined();
  await NodeFSP.rename(
    NodePath.join(tmp.path, "patches/001-native.patch"),
    NodePath.join(tmp.path, "patches/002-native.patch"),
  );
  await expect(cold.personalEdition(id)).rejects.toThrow("Update");
  await expect(cold.restorePersonal(id, stock, saved.patch)).rejects.toThrow("Update");
});

it("checks out repos without Git LFS unchanged and skips LFS filters when present", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-fetch-lfs-"),
  );
  const binDir = NodePath.join(tmp.path, "bin");
  const sysroot = NodePath.join(tmp.path, "sysroot");
  const toolPath = await makeFakeTools(binDir, sysroot);
  const fontsDir = NodePath.join(tmp.path, "fonts");
  const fontsRev = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });

  for (const kind of ["plain", "lfs"] as const) {
    const caseDir = NodePath.join(tmp.path, kind);
    const upstreamDir = NodePath.join(caseDir, "upstream");
    const patchesDir = NodePath.join(caseDir, "patches");
    const storeRoot = NodePath.join(caseDir, "store");
    await NodeFSP.mkdir(patchesDir, { recursive: true });
    const lfsPointer =
      "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 4\n";
    const files: Record<string, string> = {
      "Cargo.toml": "[workspace]\n",
      "apps/notecraft-web/index.html":
        '<!doctype html><body><canvas id="notecraft_canvas"></canvas></body>\n',
      "crates/model/src/lib.rs": 'pub const VALUE: &str = "ok";\n',
      ...(kind === "lfs"
        ? {
            ".gitattributes": "fixtures/*.one filter=lfs diff=lfs merge=lfs -text\n",
            "fixtures/sample.one": lfsPointer,
          }
        : {}),
    };
    const rev = await makeFixtureRepo(upstreamDir, files);
    const spec: EditorSourceSpec = {
      kind: "rust-trunk",
      id: "notecraft",
      name: "NoteCraft",
      source: upstreamDir,
      version: "0.0.42",
      revision: rev,
      webDir: "apps/notecraft-web",
      cargoBin: "notecraft-web",
      cargoProfile: "release",
      wasmBindgen: "0.2.129",
      minRustMinor: 95,
      fontsSource: fontsDir,
      fontsRevision: fontsRev,
      canvasId: "notecraft_canvas",
      editableRoots: ["apps/notecraft-web/", "crates/"],
    };
    const mgr = createEditorSourceEditions(storeRoot, {
      env: {
        PATH: toolPath,
        ...(kind === "lfs"
          ? {
              GIT_CONFIG_COUNT: "2",
              GIT_CONFIG_KEY_0: "filter.lfs.smudge",
              GIT_CONFIG_VALUE_0: "false",
              GIT_CONFIG_KEY_1: "filter.lfs.required",
              GIT_CONFIG_VALUE_1: "true",
            }
          : {}),
      },
      resolveSpec: (id) => (id === "notecraft" ? spec : undefined),
      basePatchesDir: () => patchesDir,
      buildCommand: async () => {},
    });
    await mgr.ensureTools("notecraft", async () => true);
    const workspace = await mgr.prepare("notecraft");
    expect(
      await NodeFSP.readFile(NodePath.join(workspace, "crates/model/src/lib.rs"), "utf8"),
    ).toBe('pub const VALUE: &str = "ok";\n');
    if (kind === "lfs") {
      expect(await NodeFSP.readFile(NodePath.join(workspace, "fixtures/sample.one"), "utf8")).toBe(
        lfsPointer,
      );
    }
  }
});

describe("base upgrades swap unchanged Store mods using real NoteCraft 0.0.34 and 0.0.42 patches", () => {
  const notecraftModsRoot = NodePath.resolve(
    import.meta.dirname,
    "../../../../agent-native/upstream/mods/notecraft",
  );

  async function readRealNoteCraftPatches() {
    const read = (rel: string) => NodeFSP.readFile(NodePath.join(notecraftModsRoot, rel), "utf8");
    const broken034 = await read(
      "notecraft-find-broken-links/previous/da18e42578d9ef948815b5ff86c71341b59e4f6dfc9e06644e74543f2d7b4f96.patch",
    );
    const broken042 = await read("notecraft-find-broken-links/changes.patch");
    const backlinks034 = await read(
      "notecraft-show-backlinks/previous/62e4d21ea55fb05a1c07c34b884d2d1232b49c37595cb99890cb9220412bf15f.patch",
    );
    const backlinks042 = await read("notecraft-show-backlinks/changes.patch");
    return {
      broken034,
      broken034Sha: NodeCrypto.hash("sha256", broken034),
      broken042,
      broken042Sha: NodeCrypto.hash("sha256", broken042),
      backlinks034,
      backlinks034Sha: NodeCrypto.hash("sha256", backlinks034),
      backlinks042,
      backlinks042Sha: NodeCrypto.hash("sha256", backlinks042),
    };
  }

  async function createRealNoteCraftUpgradeFixture(basePath: string) {
    const real = await readRealNoteCraftPatches();
    const upstreamDir = NodePath.join(basePath, "upstream");
    const fontsDir = NodePath.join(basePath, "fonts");
    const patchesDir = NodePath.join(basePath, "patches");
    const reviewedDir = NodePath.join(patchesDir, "reviewed");
    const binDir = NodePath.join(basePath, "bin");
    const sysroot = NodePath.join(basePath, "sysroot");
    const storeRoot = NodePath.join(basePath, "store");
    const toolPath = await makeFakeTools(binDir, sysroot);
    const fontsRev = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });

    const common = {
      "Cargo.toml": "[workspace]\n",
      "apps/figcraft-web/index.html":
        '<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n',
      "crates/ui-egui/src/personal.rs": 'pub const NOTE: &str = "stock";\n',
    };
    const rev034 = await makeFixtureRepo(
      upstreamDir,
      renderPreimages([real.broken034, real.backlinks034], common),
    );
    const files042 = renderPreimages([real.broken042, real.backlinks042], common);
    for (const [rel, content] of Object.entries(files042)) {
      const full = NodePath.join(upstreamDir, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    }
    await git(upstreamDir, ["add", "."]);
    await git(upstreamDir, ["commit", "--quiet", "-m", "notecraft 0.0.42"]);
    const rev042 = await git(upstreamDir, ["rev-parse", "HEAD"]);

    await NodeFSP.mkdir(reviewedDir, { recursive: true });
    for (const [sha, text] of [
      [real.broken034Sha, real.broken034],
      [real.broken042Sha, real.broken042],
      [real.backlinks034Sha, real.backlinks034],
      [real.backlinks042Sha, real.backlinks042],
    ] as const) {
      await NodeFSP.writeFile(NodePath.join(reviewedDir, sha + ".patch"), text);
    }

    let currentRev = rev034;
    let currentVersion = "0.0.34";
    let currentMods: Array<{
      name: string;
      description: string;
      sha256: string;
      previousPatchIds?: readonly string[];
    }> = [
      {
        name: "Find broken links",
        description: "Find broken links",
        sha256: real.broken034Sha,
      },
      {
        name: "Show backlinks",
        description: "Show backlinks",
        sha256: real.backlinks034Sha,
      },
    ];

    const id = "figcraft" as const;
    const resolveSpec = (editorId: string): EditorSourceSpec | undefined =>
      editorId === id
        ? {
            kind: "rust-trunk",
            id,
            name: "NoteCraft",
            source: upstreamDir,
            version: currentVersion,
            revision: currentRev,
            additionalReviewedPatches: currentMods,
            webDir: "apps/figcraft-web",
            cargoBin: "figcraft-web",
            cargoProfile: "release",
            wasmBindgen: "0.2.129",
            minRustMinor: 95,
            fontsSource: fontsDir,
            fontsRevision: fontsRev,
            canvasId: "figcraft_canvas",
            editableRoots: ["apps/figcraft-web/", "crates/"],
          }
        : undefined;

    const buildCommand: BuildCommand = async ({ workspace, distDir }) => {
      await NodeFSP.mkdir(distDir, { recursive: true });
      const html = await NodeFSP.readFile(
        NodePath.join(workspace, "apps/figcraft-web/index.html"),
        "utf8",
      );
      const app = await NodeFSP.readFile(
        NodePath.join(workspace, "crates/ui-egui/src/app.rs"),
        "utf8",
      );
      const personal = await NodeFSP.readFile(
        NodePath.join(workspace, "crates/ui-egui/src/personal.rs"),
        "utf8",
      );
      const broken = await NodeFSP.readFile(
        NodePath.join(workspace, "crates/store/src/broken_links.rs"),
        "utf8",
      ).catch(() => "");
      await NodeFSP.writeFile(NodePath.join(distDir, "index.html"), html);
      await NodeFSP.writeFile(
        NodePath.join(distDir, "figcraft-web.js"),
        JSON.stringify({ app, personal, broken }),
      );
      await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
    };

    const makeManager = (customBuild: BuildCommand = buildCommand) =>
      createEditorSourceEditions(storeRoot, {
        env: { PATH: toolPath },
        resolveSpec,
        basePatchesDir: () => patchesDir,
        buildCommand: customBuild,
      });

    const readActive = async (mgr: ReturnType<typeof makeManager>) => {
      const dist = await mgr.activeDist(id);
      if (!dist) return undefined;
      return JSON.parse(
        await NodeFSP.readFile(NodePath.join(dist.dir, "figcraft-web.js"), "utf8"),
      ) as { app: string; personal: string; broken: string };
    };

    const switchTo042 = () => {
      currentRev = rev042;
      currentVersion = "0.0.42";
      currentMods = [
        {
          name: "Find broken links",
          description: "Find broken links",
          sha256: real.broken042Sha,
          previousPatchIds: [real.broken034Sha],
        },
        {
          name: "Show backlinks",
          description: "Show backlinks",
          sha256: real.backlinks042Sha,
          previousPatchIds: [real.backlinks034Sha],
        },
      ];
    };

    const installOn034 = async (mods: Array<"broken" | "backlinks">) => {
      const mgr = makeManager();
      await mgr.ensureReviewed(id, async () => true);
      const workspace = await mgr.prepare(id);
      for (const which of mods) {
        const sha = which === "broken" ? real.broken034Sha : real.backlinks034Sha;
        const name = which === "broken" ? "Find broken links" : "Show backlinks";
        const entry = (await mgr.batchPatch(id, sha))!;
        await mgr.applyReviewed(id, {
          operation: "install",
          patches: [{ id: `${id}:${sha}`, name, patch: entry.text }],
          signal: new AbortController().signal,
        });
      }
      return { mgr, workspace };
    };

    return {
      id,
      real,
      reviewedDir,
      addMod: async (name: string, patch: string) => {
        const sha256 = NodeCrypto.hash("sha256", patch);
        await NodeFSP.writeFile(NodePath.join(reviewedDir, sha256 + ".patch"), patch);
        currentMods.push({ name, description: name, sha256 });
        return { id: id + ":" + sha256, name, patch };
      },
      versions: async (mgr: ReturnType<typeof makeManager>) => {
        const dist = await mgr.activeDist(id);
        if (!dist) throw new Error("Missing active edition");
        return (await AdaptedMods.readAdapted(NodePath.dirname(dist.dir))).map(
          (mod) => mod.version,
        );
      },
      rev034,
      rev042,
      storeRoot,
      buildCommand,
      makeManager,
      readActive,
      switchTo042,
      installOn034,
    };
  }

  it("swaps an unchanged Find Broken Links 0.0.34 build onto 0.0.42 and supports rollback", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-only-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr } = await fx.installOn034(["broken"]);
    const beforeDist = await mgr.activeDist(fx.id);

    fx.switchTo042();
    const next = fx.makeManager();
    await next.upgrade(fx.id, false);

    const status = await next.status(fx.id);
    expect(status.version).toBe("0.0.42");
    expect(status.updatePending).toBeUndefined();
    expect(status.canRollback).toBe(true);
    const card = await next.batchPatch(fx.id, fx.real.broken042Sha);
    expect(card).toMatchObject({
      installed: true,
      drift: false,
      blocked: undefined,
      text: fx.real.broken042,
    });
    const built = await fx.readActive(next);
    expect(built?.broken).toContain("BrokenReason");
    expect(built?.app).toContain("broken_links");

    await next.rollback(fx.id);
    expect(await next.activeDist(fx.id)).toEqual(beforeDist);
  });

  it("swaps both NoteCraft mods exactly once and removes only the selected one", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-both-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    await fx.installOn034(["broken", "backlinks"]);
    fx.switchTo042();
    const next = fx.makeManager();
    await next.upgrade(fx.id, false);

    const { broken042Sha, backlinks042Sha } = fx.real;
    expect(await fx.versions(next)).toEqual([broken042Sha, backlinks042Sha]);
    const built = await fx.readActive(next);
    expect(built?.app.match(/mod broken_links;/g)).toHaveLength(1);
    expect(built?.app.match(/mod backlinks;/g)).toHaveLength(1);
    const card = await next.batchPatch(fx.id, broken042Sha);
    expect(card).toMatchObject({ installed: true, text: fx.real.broken042 });
    await next.applyReviewed(fx.id, {
      operation: "remove",
      patches: [{ id: fx.id + ":" + broken042Sha, name: "Find broken links", patch: card!.text }],
      signal: new AbortController().signal,
    });
    expect(await fx.versions(next)).toEqual([backlinks042Sha]);
    const remaining = await fx.readActive(next);
    expect(remaining?.broken).toBe("");
    expect(remaining?.app).not.toContain("mod broken_links;");
    expect(remaining?.app.match(/mod backlinks;/g)).toHaveLength(1);
    expect(await next.batchPatch(fx.id, backlinks042Sha)).toMatchObject({
      installed: true,
      text: fx.real.backlinks042,
    });
  });

  it("recognizes and upgrades a saved NoteCraft mod without receipts", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-legacy-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr, workspace } = await fx.installOn034([]);
    await git(workspace, ["apply", NodePath.join(fx.reviewedDir, fx.real.broken034Sha + ".patch")]);
    await mgr.preview(fx.id, await mgr.diff(fx.id));
    await mgr.save(fx.id);
    expect(await fx.versions(mgr)).toEqual([]);

    fx.switchTo042();
    const next = fx.makeManager();
    await next.upgrade(fx.id, false);
    expect(await fx.versions(next)).toEqual([fx.real.broken042Sha]);
    expect((await fx.readActive(next))?.app.match(/mod broken_links;/g)).toHaveLength(1);
  });

  it("replays an unknown saved mod while swapping a known NoteCraft mod", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-unknown-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const unknown = await fx.addMod(
      "Custom label",
      [
        "diff --git a/crates/ui-egui/src/personal.rs b/crates/ui-egui/src/personal.rs",
        "--- a/crates/ui-egui/src/personal.rs",
        "+++ b/crates/ui-egui/src/personal.rs",
        "@@ -1 +1 @@",
        '-pub const NOTE: &str = "stock";',
        '+pub const NOTE: &str = "custom";',
        "",
      ].join("\n"),
    );
    const { mgr } = await fx.installOn034(["broken"]);
    await mgr.applyReviewed(fx.id, {
      operation: "install",
      patches: [unknown],
      signal: new AbortController().signal,
    });
    expect(await fx.versions(mgr)).toEqual([
      fx.real.broken034Sha,
      NodeCrypto.hash("sha256", unknown.patch),
    ]);

    fx.switchTo042();
    const next = fx.makeManager();
    await next.upgrade(fx.id, false);
    expect(await fx.versions(next)).toEqual([fx.real.broken042Sha]);
    const built = await fx.readActive(next);
    expect(built?.personal).toBe('pub const NOTE: &str = "custom";\n');
    expect(built?.broken).toContain("BrokenReason");
  });

  it("swaps Find Broken Links onto 0.0.42 while keeping a personal change elsewhere", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-personal-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr, workspace } = await fx.installOn034(["broken"]);
    await NodeFSP.writeFile(
      NodePath.join(workspace, "crates/ui-egui/src/personal.rs"),
      'pub const NOTE: &str = "mine";\n',
    );
    await mgr.preview(fx.id, await mgr.diff(fx.id));
    await mgr.save(fx.id);

    fx.switchTo042();
    const next = fx.makeManager();
    await next.upgrade(fx.id, false);

    const built = await fx.readActive(next);
    expect(built?.personal).toBe('pub const NOTE: &str = "mine";\n');
    expect(built?.broken).toContain("BrokenReason");
    expect(await next.batchPatch(fx.id, fx.real.broken042Sha)).toMatchObject({
      installed: true,
      drift: false,
      blocked: undefined,
    });
  });

  it("refuses to upgrade when the person edited inside Find Broken Links, keeping 0.0.34 active", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-edited-mod-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr, workspace } = await fx.installOn034(["broken"]);
    const modFile = NodePath.join(workspace, "crates/store/src/broken_links.rs");
    await NodeFSP.writeFile(
      modFile,
      (await NodeFSP.readFile(modFile, "utf8")).replace("Missing target", "Custom missing label"),
    );
    await mgr.preview(fx.id, await mgr.diff(fx.id));
    await mgr.save(fx.id);
    const beforeDist = await mgr.activeDist(fx.id);
    const stateFile = NodePath.join(fx.storeRoot, fx.id, "editions.json");
    const beforeState = await NodeFSP.readFile(stateFile, "utf8");

    fx.switchTo042();
    const next = fx.makeManager();
    await expect(next.upgrade(fx.id, false)).rejects.toThrow(/conflict|merge/i);

    expect(await next.activeDist(fx.id)).toEqual(beforeDist);
    expect(await NodeFSP.readFile(stateFile, "utf8")).toBe(beforeState);
    expect((await fx.readActive(next))?.broken).toContain("Custom missing label");
  });

  it("refuses to upgrade when one of two installed mods has no 0.0.42 version", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-missing-mod-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr } = await fx.installOn034(["broken", "backlinks"]);
    const beforeDist = await mgr.activeDist(fx.id);
    const stateFile = NodePath.join(fx.storeRoot, fx.id, "editions.json");
    const beforeState = await NodeFSP.readFile(stateFile, "utf8");

    fx.switchTo042();
    await NodeFSP.unlink(NodePath.join(fx.reviewedDir, fx.real.backlinks042Sha + ".patch"));
    const next = fx.makeManager();
    await expect(next.upgrade(fx.id, false)).rejects.toThrow(/does not have an update/i);

    expect(await next.activeDist(fx.id)).toEqual(beforeDist);
    expect(await NodeFSP.readFile(stateFile, "utf8")).toBe(beforeState);
  });

  it("leaves 0.0.34 active when the upgrade is cancelled or crashes mid-build", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-cancel-crash-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr } = await fx.installOn034(["broken"]);
    const beforeDist = await mgr.activeDist(fx.id);
    const appDir = NodePath.join(fx.storeRoot, fx.id);
    const stateFile = NodePath.join(appDir, "editions.json");
    const beforeState = await NodeFSP.readFile(stateFile, "utf8");
    const stages = async () =>
      (await NodeFSP.readdir(appDir)).filter((entry) => entry.startsWith("workspace-"));

    fx.switchTo042();

    // 1. Cancel in the middle of the build.
    const abort = new AbortController();
    const cancelled = fx.makeManager(async (ctx) => {
      abort.abort(new Error("user cancelled"));
      await fx.buildCommand(ctx);
    });
    await expect(cancelled.upgrade(fx.id, false, abort.signal)).rejects.toThrow("user cancelled");
    expect(await cancelled.activeDist(fx.id)).toEqual(beforeDist);
    expect(await NodeFSP.readFile(stateFile, "utf8")).toBe(beforeState);
    expect(await stages()).toEqual([]);

    // 2. Crash mid-build.
    const crashed = fx.makeManager(async () => {
      throw new Error("simulated crash during build");
    });
    await expect(crashed.upgrade(fx.id, false)).rejects.toThrow("simulated crash during build");
    expect(await crashed.activeDist(fx.id)).toEqual(beforeDist);
    expect(await NodeFSP.readFile(stateFile, "utf8")).toBe(beforeState);
    expect(await stages()).toEqual([]);

    // 3. Subsequent retry completes cleanly.
    const recovered = fx.makeManager();
    await recovered.upgrade(fx.id, false);
    expect((await recovered.status(fx.id)).version).toBe("0.0.42");
  });

  it("shows Find Broken Links as installed on 0.0.34 and lets Remove succeed there", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-remove-on-034-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    await fx.installOn034(["broken"]);

    fx.switchTo042();
    const next = fx.makeManager();
    const card = await next.batchPatch(fx.id, fx.real.broken042Sha);
    expect(card).toMatchObject({
      installed: true,
      drift: false,
      blocked: undefined,
      text: fx.real.broken034,
    });
    expect(card?.replacement).toBeUndefined();

    await next.applyReviewed(fx.id, {
      operation: "remove",
      patches: [
        {
          id: `${fx.id}:${fx.real.broken042Sha}`,
          name: "Find broken links",
          patch: card!.text,
        },
      ],
      signal: new AbortController().signal,
    });

    expect(await next.batchPatch(fx.id, fx.real.broken042Sha)).toMatchObject({
      installed: false,
      drift: true,
      blocked: expect.stringContaining("adaptation"),
    });
    const state = JSON.parse(
      await NodeFSP.readFile(NodePath.join(fx.storeRoot, fx.id, "editions.json"), "utf8"),
    ) as { active: { revision: string; version?: string } };
    expect(state.active.revision).toBe(fx.rev034);
    expect(state.active.version).toBe("0.0.34");
  });

  it("refuses atomically when an installed mod carries a draftPatch alongside a distant personal edit and a normal sibling", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-swap-draftpatch-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const { mgr, workspace } = await fx.installOn034(["backlinks"]);
    // Create a distant personal draft on 0.0.34 in a file shared with Find Broken Links (app.rs line 1, far from mod hunks) so reviewedApply creates a real draftPatch receipt.
    const appFile = NodePath.join(workspace, "crates/ui-egui/src/app.rs");
    await NodeFSP.writeFile(
      appFile,
      (await NodeFSP.readFile(appFile, "utf8")).replace("// gap 0", "// distant personal line"),
    );
    const mods = [
      {
        version: 1 as const,
        app: fx.id as "figcraft",
        base: fx.rev034,
        name: "Find broken links",
        instructions: "Install Find broken links beside draft.",
        patch: fx.real.broken034,
      },
    ];
    const { candidate } = await mgr.adapt(fx.id, { action: "reviewedAdapt", mods });
    if (!candidate) throw new Error("Expected adapt candidate");
    try {
      await git(candidate.workspace, [
        "apply",
        "--whitespace=nowarn",
        NodePath.join(tmp.path, "patches/reviewed", fx.real.broken034Sha + ".patch"),
      ]);
      const { patch } = await mgr.adapt(fx.id, { action: "reviewedInspect", mods, candidate });
      await mgr.adapt(fx.id, { action: "reviewedApply", mods, candidate, expected: patch });
    } finally {
      await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
    }
    // reviewedApply already saved the adapted edition (distant personal line + draftPatch receipt) with a clean checkout.
    const appDir = NodePath.join(fx.storeRoot, fx.id);
    const stateFile = NodePath.join(appDir, "editions.json");
    const beforeDist = await mgr.activeDist(fx.id);
    const beforeState = await NodeFSP.readFile(stateFile, "utf8");

    fx.switchTo042();
    const next = fx.makeManager();
    await expect(next.upgrade(fx.id, false)).rejects.toThrow(/personal edits/i);

    expect(await next.activeDist(fx.id)).toEqual(beforeDist);
    expect(await NodeFSP.readFile(stateFile, "utf8")).toBe(beforeState);
    expect(await NodeFSP.readFile(appFile, "utf8")).toContain("distant personal line");
  });

  it("removes an old 0.0.34 draftPatch receipt using the current 0.0.42 card ID and cleans draftMods", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-remove-draftpatch-034-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const mgr = fx.makeManager();
    await mgr.ensureReviewed(fx.id, async () => true);
    const workspace = await mgr.prepare(fx.id);
    // Live draft in a file shared with Find Broken Links (app.rs line 1, far from mod hunks) so reviewedApply records draftPatch + draftMods.
    const appFile = NodePath.join(workspace, "crates/ui-egui/src/app.rs");
    await NodeFSP.writeFile(
      appFile,
      (await NodeFSP.readFile(appFile, "utf8")).replace("// gap 0", "// live draft line"),
    );
    const mods = [
      {
        version: 1 as const,
        app: fx.id as "figcraft",
        base: fx.rev034,
        name: "Find broken links",
        instructions: "Install Find broken links beside live draft.",
        patch: fx.real.broken034,
      },
    ];
    const { candidate } = await mgr.adapt(fx.id, { action: "reviewedAdapt", mods });
    if (!candidate) throw new Error("Expected adapt candidate");
    try {
      await git(candidate.workspace, [
        "apply",
        "--whitespace=nowarn",
        NodePath.join(tmp.path, "patches/reviewed", fx.real.broken034Sha + ".patch"),
      ]);
      const { patch } = await mgr.adapt(fx.id, { action: "reviewedInspect", mods, candidate });
      await mgr.adapt(fx.id, { action: "reviewedApply", mods, candidate, expected: patch });
    } finally {
      await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
    }

    const stateFile = NodePath.join(fx.storeRoot, fx.id, "editions.json");
    const beforeState = JSON.parse(await NodeFSP.readFile(stateFile, "utf8")) as {
      draftMods?: string[];
    };
    expect(beforeState.draftMods).toContain(`${fx.id}:${fx.real.broken034Sha}`);

    fx.switchTo042();
    const next = fx.makeManager();
    const card = await next.batchPatch(fx.id, fx.real.broken042Sha);
    expect(card).toMatchObject({
      installed: true,
      drift: false,
      blocked: undefined,
      text: fx.real.broken034,
    });
    expect(card?.replacement).toBeUndefined();

    await next.applyReviewed(fx.id, {
      operation: "remove",
      patches: [
        {
          id: `${fx.id}:${fx.real.broken042Sha}`,
          name: "Find broken links",
          patch: card!.text,
        },
      ],
      signal: new AbortController().signal,
    });

    const afterState = JSON.parse(await NodeFSP.readFile(stateFile, "utf8")) as {
      draftMods?: string[];
    };
    expect(afterState.draftMods ?? []).not.toContain(`${fx.id}:${fx.real.broken034Sha}`);
    expect(await NodeFSP.readFile(appFile, "utf8")).toContain("live draft line");
    expect(await next.batchPatch(fx.id, fx.real.broken042Sha)).toMatchObject({
      installed: false,
      drift: true,
    });
  });

  it("prefers the recorded family receipt over an overlapping v1 patch so Remove leaves neither v2 file behind", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-family-receipt-v2-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const v1 = [
      "diff --git a/crates/store/src/file_a.rs b/crates/store/src/file_a.rs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/crates/store/src/file_a.rs",
      "@@ -0,0 +1 @@",
      "+pub const A: u32 = 1;",
      "",
    ].join("\n");
    const v2 =
      v1 +
      [
        "diff --git a/crates/store/src/file_b.rs b/crates/store/src/file_b.rs",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/crates/store/src/file_b.rs",
        "@@ -0,0 +1 @@",
        "+pub const B: u32 = 2;",
        "",
      ].join("\n");
    const v1Sha = NodeCrypto.hash("sha256", v1);
    const v2Sha = NodeCrypto.hash("sha256", v2);
    const reviewedDir = NodePath.join(tmp.path, "patches", "reviewed");
    await NodeFSP.writeFile(NodePath.join(reviewedDir, v1Sha + ".patch"), v1);
    await NodeFSP.writeFile(NodePath.join(reviewedDir, v2Sha + ".patch"), v2);

    let rev = fx.rev034;
    const id = fx.id;
    const fontsRev = await git(NodePath.join(tmp.path, "fonts"), ["rev-parse", "HEAD"]);
    const mgr = createEditorSourceEditions(fx.storeRoot, {
      env: {
        PATH: [NodePath.join(tmp.path, "bin"), NodePath.dirname(await gitBinary)].join(
          NodePath.delimiter,
        ),
      },
      resolveSpec: (editorId) =>
        editorId === id
          ? {
              kind: "rust-trunk",
              id,
              name: "NoteCraft",
              source: NodePath.join(tmp.path, "upstream"),
              version: rev === fx.rev034 ? "0.0.34" : "0.0.42",
              revision: rev,
              additionalReviewedPatches: [
                {
                  name: "Two-file mod",
                  description: "Adds A and B",
                  sha256: v2Sha,
                  previousPatchIds: [v1Sha],
                },
              ],
              webDir: "apps/figcraft-web",
              cargoBin: "figcraft-web",
              cargoProfile: "release",
              wasmBindgen: "0.2.129",
              minRustMinor: 95,
              fontsSource: NodePath.join(tmp.path, "fonts"),
              fontsRevision: fontsRev,
              canvasId: "figcraft_canvas",
              editableRoots: ["apps/figcraft-web/", "crates/"],
            }
          : undefined,
      basePatchesDir: () => NodePath.join(tmp.path, "patches"),
      buildCommand: fx.buildCommand,
    });
    await mgr.ensureReviewed(id, async () => true);
    const workspace = await mgr.prepare(id);
    await mgr.applyReviewed(id, {
      operation: "install",
      patches: [{ id: `${id}:${v2Sha}`, name: "Two-file mod", patch: v2 }],
      signal: new AbortController().signal,
    });
    // Switch base revision so mismatch is true; both v1 and v2 reverse-check, but v2's receipt must win.
    rev = fx.rev042;
    const card = await mgr.batchPatch(id, v2Sha);
    expect(card).toMatchObject({ installed: true, drift: false, blocked: undefined, text: v2 });

    await mgr.applyReviewed(id, {
      operation: "remove",
      patches: [{ id: `${id}:${v2Sha}`, name: "Two-file mod", patch: card!.text }],
      signal: new AbortController().signal,
    });
    await expect(
      NodeFSP.access(NodePath.join(workspace, "crates/store/src/file_a.rs")),
    ).rejects.toThrow();
    await expect(
      NodeFSP.access(NodePath.join(workspace, "crates/store/src/file_b.rs")),
    ).rejects.toThrow();
  });

  it("refuses ambiguous no-receipt v1/v2 fallback matches without modifying either file", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "notecraft-ambiguous-fallback-"),
    );
    const fx = await createRealNoteCraftUpgradeFixture(tmp.path);
    const v1 = [
      "diff --git a/crates/store/src/file_a.rs b/crates/store/src/file_a.rs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/crates/store/src/file_a.rs",
      "@@ -0,0 +1 @@",
      "+pub const A: u32 = 1;",
      "",
    ].join("\n");
    const v2 =
      v1 +
      [
        "diff --git a/crates/store/src/file_b.rs b/crates/store/src/file_b.rs",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/crates/store/src/file_b.rs",
        "@@ -0,0 +1 @@",
        "+pub const B: u32 = 2;",
        "",
      ].join("\n");
    const v1Sha = NodeCrypto.hash("sha256", v1);
    const v2Sha = NodeCrypto.hash("sha256", v2);
    const reviewedDir = NodePath.join(tmp.path, "patches", "reviewed");
    await NodeFSP.writeFile(NodePath.join(reviewedDir, v1Sha + ".patch"), v1);
    await NodeFSP.writeFile(NodePath.join(reviewedDir, v2Sha + ".patch"), v2);

    let rev = fx.rev034;
    const id = fx.id;
    const fontsRev = await git(NodePath.join(tmp.path, "fonts"), ["rev-parse", "HEAD"]);
    const mgr = createEditorSourceEditions(fx.storeRoot, {
      env: {
        PATH: [NodePath.join(tmp.path, "bin"), NodePath.dirname(await gitBinary)].join(
          NodePath.delimiter,
        ),
      },
      resolveSpec: (editorId) =>
        editorId === id
          ? {
              kind: "rust-trunk",
              id,
              name: "NoteCraft",
              source: NodePath.join(tmp.path, "upstream"),
              version: rev === fx.rev034 ? "0.0.34" : "0.0.42",
              revision: rev,
              additionalReviewedPatches: [
                {
                  name: "Two-file mod",
                  description: "Adds A and B",
                  sha256: v2Sha,
                  previousPatchIds: [v1Sha],
                },
              ],
              webDir: "apps/figcraft-web",
              cargoBin: "figcraft-web",
              cargoProfile: "release",
              wasmBindgen: "0.2.129",
              minRustMinor: 95,
              fontsSource: NodePath.join(tmp.path, "fonts"),
              fontsRevision: fontsRev,
              canvasId: "figcraft_canvas",
              editableRoots: ["apps/figcraft-web/", "crates/"],
            }
          : undefined,
      basePatchesDir: () => NodePath.join(tmp.path, "patches"),
      buildCommand: fx.buildCommand,
    });
    await mgr.ensureReviewed(id, async () => true);
    const workspace = await mgr.prepare(id);
    // Save both file_a.rs and file_b.rs manually (no adapted.json receipt), so both v1 and v2 reverse-check.
    await NodeFSP.writeFile(
      NodePath.join(workspace, "crates/store/src/file_a.rs"),
      "pub const A: u32 = 1;\n",
    );
    await NodeFSP.writeFile(
      NodePath.join(workspace, "crates/store/src/file_b.rs"),
      "pub const B: u32 = 2;\n",
    );
    await mgr.preview(id, await mgr.diff(id));
    await mgr.save(id);
    const beforeDist = await mgr.activeDist(id);

    rev = fx.rev042;
    expect(await mgr.batchPatch(id, v2Sha)).toMatchObject({ installed: false, drift: true });
    await expect(mgr.upgrade(id, false)).rejects.toThrow(/more than one version/i);
    expect(await mgr.activeDist(id)).toEqual(beforeDist);
    expect(
      await NodeFSP.readFile(NodePath.join(workspace, "crates/store/src/file_a.rs"), "utf8"),
    ).toBe("pub const A: u32 = 1;\n");
    expect(
      await NodeFSP.readFile(NodePath.join(workspace, "crates/store/src/file_b.rs"), "utf8"),
    ).toBe("pub const B: u32 = 2;\n");
  });
});

async function installedMailCraft(
  root: string,
  {
    install = true,
    community,
  }: { install?: boolean; community?: ReturnType<typeof createCommunitySafety> } = {},
) {
  const source = NodePath.join(root, "source");
  const revision = await makeFixtureRepo(source, {
    ...renderPreimages([mailCraftSourcePatch], {}),
    "crates/core/src/lib.rs": "",
    "Cargo.toml": "[workspace]",
  });
  const fontsSource = NodePath.join(root, "fonts");
  const fontsRevision = await makeFixtureRepo(fontsSource, { "README.md": "fonts" });
  const upstream = editorSourceById("mailcraft");
  if (upstream?.kind !== "rust-trunk") throw new Error("Missing MailCraft source");
  const profile = NodePath.join(root, "profile");
  expect(validEditorPatch(nativeAppSpec(upstream), mailCraftSourcePatch)).toBe(false);
  const browser = NodePath.join(profile, "mailcraft", "editions.json");
  await NodeFSP.mkdir(NodePath.dirname(browser), { recursive: true });
  await NodeFSP.writeFile(browser, "retained browser edition");
  let running = false;
  let compiled = "original";
  let builds = 0;
  let free = 64e9;
  let interrupt: ((signal: AbortSignal | undefined) => void) | undefined;
  const options: EditorSourceEditionsOptions = {
    ...(community && { community }),
    beforeEditionSwitch: async () => {
      if (running) throw new Error("Quit MailCraft first.");
    },
    resolveSpec: (id) =>
      id === "mailcraft"
        ? nativeAppSpec({ ...upstream, revision, source, fontsSource, fontsRevision })
        : undefined,
    env: {
      PATH: await makeFakeTools(NodePath.join(root, "bin"), NodePath.join(root, "sysroot")),
    },
    freeBytes: async () => free,
    buildCommand: async ({ distDir, workspace, signal }) => {
      builds++;
      interrupt?.(signal);
      // Linux and dev builds already provide sha2. The Mac release must declare it too.
      const manifest = await NodeFSP.readFile(
        NodePath.join(workspace, "apps/mailcraft/Cargo.toml"),
        "utf8",
      );
      expect(manifest).toContain(
        `[target.'cfg(target_os = "macos")'.dependencies]\nsha2 = { workspace = true }`,
      );
      const file = NodePath.join(distDir, "MailCraft.app/Contents/MacOS/MailCraft");
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, compiled);
    },
  };
  const restart = () => createEditorSourceEditions(profile, options);
  const editions = restart();
  await editions.ensureTools("mailcraft", async () => true);
  if (install) await editions.installBase("mailcraft");
  const dock = NodePath.join(profile, "mailcraft-mac", "MailCraft.app");
  const executable = NodePath.join(dock, "Contents/MacOS/MailCraft");
  return {
    editions,
    restart,
    dock,
    executable,
    browser,
    builds: () => builds,
    setRunning(value: boolean) {
      running = value;
    },
    compile(value: string) {
      compiled = value;
    },
    setFreeBytes(value: number) {
      free = value;
    },
    onBuild(value: typeof interrupt) {
      interrupt = value;
    },
  };
}

it("installs MailCraft on retry after low space, a cancel and a failed download", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
  const app = await installedMailCraft(tmp.path, { install: false });
  const nothingPublished = async () => {
    await expect(NodeFSP.stat(app.executable)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await app.editions.status("mailcraft")).saved).toBe(false);
  };

  app.setFreeBytes(1e9);
  await expect(app.editions.installBase("mailcraft")).rejects.toThrow("Not enough free space");
  expect(app.builds()).toBe(0);
  await nothingPublished();
  app.setFreeBytes(64e9);
  // Each attempt asks again, as the launcher does before it downloads or builds anything.
  const approve = () => app.editions.ensureTools("mailcraft", async () => true);
  await approve();

  const cancel = new AbortController();
  app.onBuild((signal) => {
    cancel.abort();
    signal?.throwIfAborted();
  });
  await expect(app.editions.installBase("mailcraft", cancel.signal)).rejects.toThrow();
  await nothingPublished();

  await approve();
  app.onBuild(() => {
    throw new Error("Could not download a dependency.");
  });
  await expect(app.editions.installBase("mailcraft")).rejects.toThrow("Could not download");
  await nothingPublished();

  app.onBuild(undefined);
  await approve();
  await app.editions.installBase("mailcraft");
  expect(await NodeFSP.readFile(app.executable, "utf8")).toBe("original");
});

it.each(["old moved", "new placed", "receipt staged"])(
  "restores MailCraft from the committed edition after interruption (%s)",
  async (point) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
    const app = await installedMailCraft(tmp.path);
    const dir = NodePath.dirname(app.dock);
    const receipt = NodePath.join(dir, "editions.json");
    const original = await NodeFSP.readFile(receipt, "utf8");
    const mailbox = NodePath.join(tmp.path, "profile/mailcraft/MailCraft/mailboxes/selected");
    await NodeFSP.mkdir(NodePath.dirname(mailbox), { recursive: true });
    await NodeFSP.writeFile(mailbox, "default");
    const stage = await NodeFSP.mkdtemp(NodePath.join(dir, ".publish-"));
    await NodeFSP.rename(NodePath.join(app.dock, "Contents"), NodePath.join(stage, "old"));
    if (point !== "old moved") {
      await NodeFSP.mkdir(NodePath.dirname(app.executable), { recursive: true });
      await NodeFSP.writeFile(app.executable, "uncommitted");
    }
    if (point === "receipt staged")
      await NodeFSP.writeFile(
        NodePath.join(dir, ".editions-" + "a".repeat(32) + ".tmp"),
        "uncommitted",
      );
    const restarted = app.restart();
    expect(await restarted.canLaunchNative("mailcraft")).toBe(true);
    expect(await restarted.activeDist("mailcraft", true)).toBeUndefined();
    app.setRunning(true);
    await expect(restarted.activeDist("mailcraft")).rejects.toThrow("Quit MailCraft");
    app.setRunning(false);
    if (point === "new placed") await restarted.installBase("mailcraft");
    else expect((await restarted.activeDist("mailcraft"))?.dir).toBe(dir);
    expect(await NodeFSP.readFile(app.executable, "utf8")).toBe("original");
    expect(await NodeFSP.readFile(receipt, "utf8")).toBe(original);
    expect(await NodeFSP.readFile(mailbox, "utf8")).toBe("default");
    expect(app.builds()).toBe(1);
  },
);

it("rebuilds missing saved MailCraft output on retry from the unchanged source", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
  const app = await installedMailCraft(tmp.path);
  const saved = (await app.editions.activeDist("mailcraft"))!;
  await NodeFSP.rm(NodePath.join(saved.dir, saved.id, "dist"), { recursive: true });
  await NodeFSP.rm(app.executable);
  app.compile("rebuilt");
  const restarted = app.restart();
  expect(await restarted.canLaunchNative("mailcraft")).toBe(false);
  app.setRunning(true);
  await expect(restarted.installBase("mailcraft")).rejects.toThrow("Quit MailCraft");
  expect(app.builds()).toBe(1);
  app.setRunning(false);
  await restarted.installBase("mailcraft");
  expect(await NodeFSP.readFile(app.executable, "utf8")).toBe("rebuilt");
  expect((await restarted.activeDist("mailcraft"))?.dir).toBe(saved.dir);
  expect(app.builds()).toBe(2);
});

it("refuses a withdrawn MailCraft undo before changing the workspace or Dock bundle", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mail-undo-"));
  let revoked: string[] = [];
  const safety = createCommunitySafety(tmp.path, async () => ({ status: 200, json: { revoked } }));
  const app = await installedMailCraft(tmp.path, { community: safety });
  const { editions, executable } = app;
  const id = "mailcraft";
  const file = NodePath.join(await editions.prepare(id), "crates/core/src/lib.rs");
  const original = await NodeFSP.readFile(file, "utf8");
  await NodeFSP.writeFile(file, "pub fn imported() {}\n");
  const patch = await editions.diff(id);
  const sha = patchSha(patch);
  await safety.begin(id, { sha, title: "Imported" });
  app.compile("imported");
  await editions.preview(id, patch);
  await editions.save(id);
  app.compile("original");
  await editions.restoreCheckpoint(id, "original");
  revoked = [sha];
  await expect(editions.rollback(id)).rejects.toThrow("blocked");
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("original");
  expect(await NodeFSP.readFile(file, "utf8")).toBe(original);
  expect(await editions.diff(id)).toBe("");
  await safety.assertAllowed(id);
});

it("verifies the native MailCraft edition separately from its retained browser edition", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "mailcraft-edition-"),
  );
  const app = await installedMailCraft(tmp.path);
  const { editions, dock, executable, browser } = app;
  const inode = (await NodeFSP.stat(dock)).ino;
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("original");
  app.compile("compiled");
  const file = NodePath.join(await editions.prepare("mailcraft"), "crates/core/src/lib.rs");
  await NodeFSP.writeFile(file, "pub fn changed() {}\n");
  await editions.preview("mailcraft", await editions.diff("mailcraft"));
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("original");
  await editions.save("mailcraft");
  expect((await NodeFSP.stat(dock)).ino).toBe(inode);
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("compiled");
  const active = await editions.activeDist("mailcraft");
  expect(active?.dir).toContain("mailcraft-mac");
  expect((await editions.status("mailcraft")).canViewOriginal).toBeFalsy();
  const before = await editions.diff("mailcraft");
  app.setRunning(true);
  await expect(editions.rollback("mailcraft")).rejects.toThrow("Quit MailCraft");
  await expect(
    editions.applyReviewed("mailcraft", {
      operation: "install",
      patches: [],
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Quit MailCraft");
  expect(await editions.diff("mailcraft")).toEqual(before);
  expect(await NodeFSP.readFile(file, "utf8")).toContain("changed");
  expect((await editions.activeDist("mailcraft"))?.id).toBe(active?.id);
  app.setRunning(false);
  await NodeFSP.writeFile(executable, "stale");
  expect(await editions.activeDist("mailcraft", true)).toBeUndefined();
  expect((await editions.activeDist("mailcraft"))?.id).toBe(active?.id);
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("compiled");
  await NodeFSP.writeFile(
    NodePath.join(active!.dir, active!.id, "dist/MailCraft.app/Contents/MacOS/MailCraft"),
    "changed",
  );
  expect((await editions.activeDist("mailcraft"))?.id).not.toBe(active?.id);
  await expect(editions.remove("mailcraft")).rejects.toThrow("has changed");
  await NodeFSP.writeFile(
    NodePath.join(active!.dir, active!.id, "dist/MailCraft.app/Contents/MacOS/MailCraft"),
    "compiled",
  );
  await editions.rollback("mailcraft");
  expect(await NodeFSP.readFile(executable, "utf8")).toBe("original");
  await editions.remove("mailcraft");
  await expect(NodeFSP.stat(dock)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await editions.activeDist("mailcraft")).toBeUndefined();
  expect(await NodeFSP.readFile(browser, "utf8")).toBe("retained browser edition");
});

it("retires a withdrawn editor trial without deleting later edits", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "edited-trial-"),
  );
  const harness = await createTestHarness(tmp.path);
  const mgr = harness.makeManager();
  const id = "figcraft";
  await mgr.ensureTools(id, async () => true);
  const cwd = await mgr.prepare(id);
  const patch = await mgr.stageReviewed(id);
  await mgr.preview(id, patch);
  await NodeFSP.appendFile(NodePath.join(cwd, "apps/figcraft-web/src/web.rs"), "// my edit\n");
  await expect(mgr.discard(id, "stale")).rejects.toThrow("changed");
  expect((await mgr.status(id)).previewing).toBe(true);
  await expect(mgr.discard(id, patch)).resolves.toMatchObject({ dirty: true, previewing: false });
  expect(await mgr.diff(id)).toContain("my edit");
});

it("recovers an inactive preview after restart and preserves kept mods and newer edits", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const mgr = harness.makeManager();
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");
  const path = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  const kept = (await NodeFSP.readFile(path, "utf8")) + "\n// kept\n";
  await NodeFSP.writeFile(path, kept);
  await mgr.preview("figcraft", await mgr.diff("figcraft"));
  await mgr.save("figcraft");
  for (const after of ["", "my newer edit", "already restored"]) {
    await NodeFSP.writeFile(path, kept + "// trial\n");
    const trial = await mgr.preview("figcraft", await mgr.diff("figcraft"));
    if (after) await NodeFSP.writeFile(path, after === "already restored" ? kept : kept + after);
    const reopened = harness.makeManager();
    expect(await reopened.status("figcraft")).toMatchObject({
      preview: true,
      previewing: false,
      inactivePreviewId: trial.editionId,
    });
    await expect(reopened.discardInactivePreview("figcraft", "another-build")).rejects.toThrow(
      "preview changed",
    );
    const result = await reopened.discardInactivePreview("figcraft", trial.editionId);
    expect(result).toMatchObject({ preview: false, saved: true, dirty: after === "my newer edit" });
    expect(await NodeFSP.readFile(path, "utf8")).toBe(
      after === "my newer edit" ? kept + after : kept,
    );
  }
});

it.each([false, true])(
  "unblocks installs, editing, rollback and removal after a cancelled trial (restart %s)",
  async (restart) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "editor-src-"),
    );
    const harness = await createTestHarness(tmp.path);
    const mgr = harness.makeManager();
    const id = "figcraft";
    await mgr.ensureTools(id, async () => true);
    const workspace = await mgr.prepare(id);
    // Older clients closed the confirmation without discarding the built changes.
    const patch = await mgr.stageReviewed(id);
    const trial = await mgr.preview(id, patch);
    const editor = restart ? harness.makeManager() : mgr;
    const status = await editor.status(id);
    expect(status).toMatchObject({ preview: true, previewing: !restart });
    if (restart) {
      expect(status.inactivePreviewId).toBe(trial.editionId);
      await editor.discardInactivePreview(id, trial.editionId);
    } else {
      await editor.discard(id, patch);
    }
    expect(await editor.diff(id)).toBe("");
    expect(await editor.stageReviewed(id)).toBe(patch);
    await editor.discard(id, patch);
    await NodeFSP.appendFile(
      NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
      "// my change\n",
    );
    await editor.preview(id, await editor.diff(id));
    await editor.save(id);
    await editor.rollback(id);
    expect((await editor.status(id)).saved).toBe(false);
    await editor.remove(id);
    expect((await editor.status(id)).prepared).toBe(false);
  },
);

it.each(["v1", "v2", "v3"] as const)(
  "keeps installed retired Excalidraw mod (%s) removable alongside sibling mod install/update/remove and saved boards",
  async (version) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), `excalidraw-retired-${version}-`),
    );
    const upstreamDir = NodePath.join(tmp.path, "upstream");
    const patchesDir = NodePath.join(tmp.path, "patches");
    const binDir = NodePath.join(tmp.path, "bin");
    const storeRoot = NodePath.join(tmp.path, "store");
    const boardPath = NodePath.join(storeRoot, "excalidraw", "saved-board.excalidraw");
    const savedBoardContent = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [{ id: "rect-1", type: "rectangle", backgroundColor: "#2563eb" }],
    });
    await NodeFSP.mkdir(binDir, { recursive: true });
    await writeFixtureGit(binDir);
    await NodeFSP.writeFile(NodePath.join(binDir, "node"), `#!/bin/sh\necho "v22.24.0"\n`, {
      mode: 0o755,
    });
    await NodeFSP.writeFile(
      NodePath.join(binDir, "yarn"),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.22.22"; else echo "v22.24.0"; fi\n`,
      {
        mode: 0o755,
      },
    );

    const rev = await makeFixtureRepo(upstreamDir, {
      "package.json": `{"name":"excalidraw"}\n`,
      "excalidraw-app/index.html": `<!doctype html><title>excalidraw</title>\n`,
      "excalidraw-app/useHandleAppTheme.ts": `export const themeMode = "stock";\n`,
      "packages/excalidraw/siblingA.ts": `export const siblingA = "stock";\n`,
      "packages/excalidraw/siblingB.ts": `export const siblingB = "stock";\n`,
    });

    const makePatch = (file: string, before: string, after: string) =>
      [
        `diff --git a/${file} b/${file}`,
        `--- a/${file}`,
        `+++ b/${file}`,
        `@@ -1 +1 @@`,
        `-${before}`,
        `+${after}`,
        "",
      ].join("\n");

    const darkPatches = {
      v1: makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "stock";`,
        `export const themeMode = "dark-v1";`,
      ),
      v2: makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "stock";`,
        `export const themeMode = "dark-v2";`,
      ),
      v3: makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "stock";`,
        `export const themeMode = "dark-v3";`,
      ),
    };
    const siblingAV1 = makePatch(
      "packages/excalidraw/siblingA.ts",
      `export const siblingA = "stock";`,
      `export const siblingA = "v1";`,
    );
    const siblingAV2 = makePatch(
      "packages/excalidraw/siblingA.ts",
      `export const siblingA = "stock";`,
      `export const siblingA = "v2";`,
    );
    const siblingB = makePatch(
      "packages/excalidraw/siblingB.ts",
      `export const siblingB = "stock";`,
      `export const siblingB = "installed";`,
    );

    const sha = (text: string) => NodeCrypto.hash("sha256", text);
    const darkSha = { v1: sha(darkPatches.v1), v2: sha(darkPatches.v2), v3: sha(darkPatches.v3) };
    const sibAShaV1 = sha(siblingAV1);
    const sibAShaV2 = sha(siblingAV2);
    const sibBSha = sha(siblingB);

    await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"), { recursive: true });
    for (const [name, text] of [
      [`${rev}.patch`, siblingAV1],
      [`${sibAShaV1}.patch`, siblingAV1],
      [`${sibAShaV2}.patch`, siblingAV2],
      [`${sibBSha}.patch`, siblingB],
      [`${darkSha.v1}.patch`, darkPatches.v1],
      [`${darkSha.v2}.patch`, darkPatches.v2],
      [`${darkSha.v3}.patch`, darkPatches.v3],
    ] as const) {
      await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", name), text);
    }

    const baseSpec: EditorSourceSpec = {
      kind: "node-vite",
      ...drawingCapabilities,
      id: "excalidraw",
      name: "Excalidraw",
      source: upstreamDir,
      version: "0.18.1",
      revision: rev,
      webDir: "excalidraw-app",
      nodeMajor: 22,
      yarnVersion: "1.22.22",
      entryMarker: "excalidraw",
      editableRoots: ["excalidraw-app/", "packages/excalidraw/"],
    };

    const preRetirementSpec: EditorSourceSpec = {
      ...baseSpec,
      additionalReviewedPatches: [
        {
          name: "Sibling A",
          description: "First sibling mod",
          sha256: sibAShaV1,
        },
        {
          name: "Fixed Dark Mode",
          description: "Dark canvas",
          sha256: darkSha[version],
        },
        {
          name: "Sibling B",
          description: "Second sibling mod",
          sha256: sibBSha,
        },
      ],
    };

    const postRetirementSpec: EditorSourceSpec = {
      ...baseSpec,
      additionalReviewedPatches: [
        {
          name: "Sibling A",
          description: "First sibling mod",
          sha256: sibAShaV2,
          previousPatchIds: [sibAShaV1],
        },
        {
          name: "Sibling B",
          description: "Second sibling mod",
          sha256: sibBSha,
        },
      ],
      retiredReviewedPatches: [
        {
          name: "Fixed Dark Mode",
          description: "No longer offered in the Store. You can keep using it or remove it.",
          sha256: darkSha.v3,
          previousPatchIds: [darkSha.v1, darkSha.v2],
        },
      ],
    };

    const makeManager = (spec: EditorSourceSpec) =>
      createEditorSourceEditions(storeRoot, {
        resolveSpec: (id) => (id === "excalidraw" ? spec : undefined),
        basePatchesDir: () => patchesDir,
        env: { PATH: binDir },
        buildCommand: async ({ workspace, distDir }) => {
          await NodeFSP.mkdir(distDir, { recursive: true });
          const theme = await NodeFSP.readFile(
            NodePath.join(workspace, "excalidraw-app/useHandleAppTheme.ts"),
            "utf8",
          );
          const a = await NodeFSP.readFile(
            NodePath.join(workspace, "packages/excalidraw/siblingA.ts"),
            "utf8",
          );
          const b = await NodeFSP.readFile(
            NodePath.join(workspace, "packages/excalidraw/siblingB.ts"),
            "utf8",
          );
          await NodeFSP.writeFile(
            NodePath.join(distDir, "index.html"),
            `<!doctype html><title>excalidraw</title><!-- ${theme.trim()} | ${a.trim()} | ${b.trim()} -->`,
          );
        },
      });

    const readDist = async (mgr: ReturnType<typeof makeManager>) => {
      const dist = await mgr.activeDist("excalidraw");
      expect(dist).toBeDefined();
      return NodeFSP.readFile(NodePath.join(dist!.dir, "index.html"), "utf8");
    };

    const listRows = async (mgr: ReturnType<typeof makeManager>, spec: EditorSourceSpec) => {
      const builtIn = [
        ...(spec.reviewedPatchSha256
          ? [{ name: "Sibling A", description: "", sha256: spec.reviewedPatchSha256 }]
          : []),
        ...(spec.additionalReviewedPatches ?? []),
        ...(spec.retiredReviewedPatches ?? []).map((p) => ({ ...p, retired: true as const })),
      ];
      return sourceModRows(
        builtIn.map((p) => ({ ...p, mod: undefined })),
        [],
        (digest, listed, earlier) => mgr.batchPatch("excalidraw", digest, listed, earlier),
      );
    };

    const ac = new AbortController();

    // 1. Pre-retirement install: retired mod (v1/v2/v3) + sibling A v1 + saved board.
    const before = makeManager(preRetirementSpec);
    await before.ensureTools("excalidraw", async () => true);
    await before.prepare("excalidraw");
    await NodeFSP.writeFile(boardPath, savedBoardContent);
    await before.applyReviewed("excalidraw", {
      operation: "install",
      patches: [
        { id: `excalidraw:${sibAShaV1}`, name: "Sibling A", patch: siblingAV1 },
        {
          id: `excalidraw:${darkSha[version]}`,
          name: "Fixed Dark Mode",
          patch: darkPatches[version],
        },
      ],
      signal: ac.signal,
    });
    const beforeHtml = await readDist(before);
    expect(beforeHtml).toContain(`dark-${version}`);
    expect(beforeHtml).toContain(`siblingA = "v1"`);

    // 2. After retirement: saved board and both mods still load; retired mod stays visible & removable with no Update offer.
    const after = makeManager(postRetirementSpec);
    expect(await NodeFSP.readFile(boardPath, "utf8")).toBe(savedBoardContent);
    const afterHtml = await readDist(after);
    expect(afterHtml).toContain(`dark-${version}`);
    expect(afterHtml).toContain(`siblingA = "v1"`);

    const rowsAfterRetire = await listRows(after, postRetirementSpec);
    const retiredRow = rowsAfterRetire.find((r) => r.patch.name === "Fixed Dark Mode");
    expect(retiredRow).toBeDefined();
    expect(retiredRow!.entry.installed).toBe(true);
    expect(retiredRow!.entry.text).toBe(darkPatches[version]);
    expect(retiredRow!.entry.replacement).toBeUndefined();

    // 3. Installing, updating, and removing sibling mods all succeed while retired mod stays installed.
    await after.applyReviewed("excalidraw", {
      operation: "install",
      patches: [{ id: `excalidraw:${sibBSha}`, name: "Sibling B", patch: siblingB }],
      signal: ac.signal,
    });
    expect(await readDist(after)).toContain(`siblingB = "installed"`);
    expect(await readDist(after)).toContain(`dark-${version}`);

    await after.applyReviewed("excalidraw", {
      operation: "update",
      patches: [
        {
          id: `excalidraw:${sibAShaV2}`,
          name: "Sibling A",
          patch: siblingAV1,
          replacement: { id: `excalidraw:${sibAShaV2}`, patch: siblingAV2 },
        },
      ],
      signal: ac.signal,
    });
    const updatedHtml = await readDist(after);
    expect(updatedHtml).toContain(`siblingA = "v2"`);
    expect(updatedHtml).toContain(`dark-${version}`);
    expect(updatedHtml).toContain(`siblingB = "installed"`);

    await after.applyReviewed("excalidraw", {
      operation: "remove",
      patches: [{ id: `excalidraw:${sibBSha}`, name: "Sibling B", patch: siblingB }],
      signal: ac.signal,
    });
    const afterSibBRemove = await readDist(after);
    expect(afterSibBRemove).toContain(`siblingB = "stock"`);
    expect(afterSibBRemove).toContain(`siblingA = "v2"`);
    expect(afterSibBRemove).toContain(`dark-${version}`);

    // 4. Removing the retired mod cleanly leaves sibling A v2 and the saved board intact.
    await after.applyReviewed("excalidraw", {
      operation: "remove",
      patches: [
        {
          id: `excalidraw:${darkSha.v3}`,
          name: "Fixed Dark Mode",
          patch: retiredRow!.entry.text,
        },
      ],
      signal: ac.signal,
    });
    const afterDarkRemove = await readDist(after);
    expect(afterDarkRemove).toContain(`themeMode = "stock"`);
    expect(afterDarkRemove).toContain(`siblingA = "v2"`);
    expect(await NodeFSP.readFile(boardPath, "utf8")).toBe(savedBoardContent);

    // 5. Re-installing the retired mod is blocked; once undo clears, it disappears from sourceModRows.
    await expect(
      after.applyReviewed("excalidraw", {
        operation: "install",
        patches: [
          { id: `excalidraw:${darkSha.v3}`, name: "Fixed Dark Mode", patch: darkPatches.v3 },
        ],
        signal: ac.signal,
      }),
    ).rejects.toThrow(/retired/);

    await after.applyReviewed("excalidraw", {
      operation: "install",
      patches: [{ id: `excalidraw:${sibBSha}`, name: "Sibling B", patch: siblingB }],
      signal: ac.signal,
    });
    const finalRows = await listRows(after, postRetirementSpec);
    expect(finalRows.find((r) => r.patch.name === "Fixed Dark Mode")).toBeUndefined();
    expect(await NodeFSP.readFile(boardPath, "utf8")).toBe(savedBoardContent);
  },
);

it.each(["v1", "v2", "v3"] as const)(
  "strips unchanged superseded retired mod (%s) during a conflicting base upgrade while keeping sibling mods and saved board",
  async (version) => {
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), `excalidraw-base-upgrade-${version}-`),
    );
    const root = tmp.path;
    const upstream = NodePath.join(root, "upstream");
    const patchesDir = NodePath.join(root, "patches");
    const reviewedDir = NodePath.join(patchesDir, "reviewed");
    const storeRoot = NodePath.join(root, "editions");
    const binDir = NodePath.join(root, "bin");
    const boardPath = NodePath.join(storeRoot, "saved-board.excalidraw");
    const savedBoardContent = JSON.stringify({ type: "excalidraw", elements: [{ id: "board-1" }] });
    await NodeFSP.mkdir(NodePath.join(upstream, "excalidraw-app"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(upstream, "packages/excalidraw"), { recursive: true });
    await NodeFSP.mkdir(reviewedDir, { recursive: true });
    await NodeFSP.mkdir(storeRoot, { recursive: true });
    await NodeFSP.mkdir(binDir, { recursive: true });
    await writeFixtureGit(binDir);
    await NodeFSP.writeFile(NodePath.join(binDir, "node"), `#!/bin/sh\necho "v22.24.0"\n`, {
      mode: 0o755,
    });
    await NodeFSP.writeFile(
      NodePath.join(binDir, "yarn"),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.22.22"; else echo "v22.24.0"; fi\n`,
      { mode: 0o755 },
    );

    const runGit = (args: string[], cwd = upstream) =>
      NodeChildProcess.execFileSync("git", args, {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
        encoding: "utf8",
      });

    runGit(["init", "-q"]);
    await NodeFSP.writeFile(NodePath.join(upstream, "package.json"), `{"name":"excalidraw"}\n`);
    await NodeFSP.writeFile(
      NodePath.join(upstream, "excalidraw-app/index.html"),
      `<!doctype html><title>excalidraw</title>\n`,
    );
    await NodeFSP.writeFile(
      NodePath.join(upstream, "excalidraw-app/useHandleAppTheme.ts"),
      `export const themeMode = "stock";\n`,
    );
    await NodeFSP.writeFile(
      NodePath.join(upstream, "packages/excalidraw/siblingA.ts"),
      `export const siblingA = "stock";\n`,
    );
    runGit(["add", "."]);
    runGit(["commit", "-q", "-m", "initial"]);
    const rev = runGit(["rev-parse", "HEAD"]).trim();

    const makePatch = async (file: string, next: string) => {
      const full = NodePath.join(upstream, file);
      const original = await NodeFSP.readFile(full, "utf8");
      await NodeFSP.writeFile(full, next);
      const diff = runGit(["diff"]);
      await NodeFSP.writeFile(full, original);
      return diff;
    };

    const darkPatches = {
      v1: await makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "dark-v1";\n`,
      ),
      v2: await makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "dark-v2";\n`,
      ),
      v3: await makePatch(
        "excalidraw-app/useHandleAppTheme.ts",
        `export const themeMode = "dark-v3";\n`,
      ),
    };
    const darkSha = {
      v1: NodeCrypto.hash("sha256", darkPatches.v1),
      v2: NodeCrypto.hash("sha256", darkPatches.v2),
      v3: NodeCrypto.hash("sha256", darkPatches.v3),
    };
    const baseDarkPatch = await makePatch(
      "excalidraw-app/useHandleAppTheme.ts",
      `export const themeMode = "base-008-system";\n`,
    );
    const siblingAV1 = await makePatch(
      "packages/excalidraw/siblingA.ts",
      `export const siblingA = "v1";\n`,
    );
    const siblingAV2 = await makePatch(
      "packages/excalidraw/siblingA.ts",
      `export const siblingA = "v2-for-base-008";\n`,
    );
    const sibAShaV1 = NodeCrypto.hash("sha256", siblingAV1);
    const sibAShaV2 = NodeCrypto.hash("sha256", siblingAV2);

    for (const [sha, text] of [
      [darkSha.v1, darkPatches.v1],
      [darkSha.v2, darkPatches.v2],
      [darkSha.v3, darkPatches.v3],
      [sibAShaV1, siblingAV1],
      [sibAShaV2, siblingAV2],
    ] as const) {
      await NodeFSP.writeFile(NodePath.join(reviewedDir, `${sha}.patch`), text);
    }

    const baseSpec: EditorSourceSpec = {
      kind: "node-vite",
      id: "excalidraw",
      name: "Excalidraw",
      source: upstream,
      version: "0.18.1",
      revision: rev,
      webDir: "excalidraw-app",
      nodeMajor: 22,
      yarnVersion: "1.22.22",
      entryMarker: "excalidraw",
      editableRoots: ["excalidraw-app/", "packages/excalidraw/"],
    };

    const preUpgradeSpec: EditorSourceSpec = {
      ...baseSpec,
      additionalReviewedPatches: [
        {
          name: "Sibling A",
          description: "Sibling mod",
          sha256: sibAShaV1,
        },
        {
          name: "Fixed Dark Mode",
          description: "Dark canvas",
          sha256: darkSha[version],
        },
      ],
    };

    const postBaseUpgradeSpec: EditorSourceSpec = {
      ...baseSpec,
      additionalReviewedPatches: [
        {
          name: "Sibling A",
          description: "Sibling mod",
          sha256: sibAShaV2,
          previousPatchIds: [sibAShaV1],
        },
      ],
      retiredReviewedPatches: [
        {
          name: "Fixed Dark Mode",
          description: "No longer offered in the Store. You can keep using it or remove it.",
          sha256: darkSha.v3,
          previousPatchIds: [darkSha.v1, darkSha.v2],
          supersededByBase: true,
        },
      ],
    };

    const makeManager = (spec: EditorSourceSpec) =>
      createEditorSourceEditions(storeRoot, {
        resolveSpec: (id) => (id === "excalidraw" ? spec : undefined),
        basePatchesDir: () => patchesDir,
        env: { PATH: binDir },
        buildCommand: async ({ workspace, distDir }) => {
          await NodeFSP.mkdir(distDir, { recursive: true });
          const theme = await NodeFSP.readFile(
            NodePath.join(workspace, "excalidraw-app/useHandleAppTheme.ts"),
            "utf8",
          );
          const a = await NodeFSP.readFile(
            NodePath.join(workspace, "packages/excalidraw/siblingA.ts"),
            "utf8",
          );
          await NodeFSP.writeFile(
            NodePath.join(distDir, "index.html"),
            `<!doctype html><title>excalidraw</title><!-- ${theme.trim()} | ${a.trim()} -->`,
          );
        },
      });

    const readDist = async (mgr: ReturnType<typeof makeManager>) => {
      const dist = await mgr.activeDist("excalidraw");
      expect(dist).toBeDefined();
      return NodeFSP.readFile(NodePath.join(dist!.dir, "index.html"), "utf8");
    };

    const ac = new AbortController();

    // 1. Pre-upgrade install: retired dark mod (v1/v2/v3) + Sibling A v1 + saved board.
    const before = makeManager(preUpgradeSpec);
    await before.ensureTools("excalidraw", async () => true);
    await before.prepare("excalidraw");
    await NodeFSP.writeFile(boardPath, savedBoardContent);
    await before.applyReviewed("excalidraw", {
      operation: "install",
      patches: [
        { id: `excalidraw:${sibAShaV1}`, name: "Sibling A", patch: siblingAV1 },
        {
          id: `excalidraw:${darkSha[version]}`,
          name: "Fixed Dark Mode",
          patch: darkPatches[version],
        },
      ],
      signal: ac.signal,
    });
    expect(await readDist(before)).toContain(`dark-${version}`);
    expect(await readDist(before)).toContain(`siblingA = "v1"`);

    // 2. Ship the new base patch touching the same line as Fixed Dark Mode and upgrade.
    await NodeFSP.writeFile(NodePath.join(patchesDir, "008-dark-mode-base.patch"), baseDarkPatch);
    const after = makeManager(postBaseUpgradeSpec);
    await after.upgrade("excalidraw");

    // Retired mod is stripped cleanly, new base patch + upgraded sibling A v2 are live, saved board intact.
    const upgradedHtml = await readDist(after);
    expect(upgradedHtml).toContain(`base-008-system`);
    expect(upgradedHtml).not.toContain(`dark-${version}`);
    expect(upgradedHtml).toContain(`siblingA = "v2-for-base-008"`);
    expect(await NodeFSP.readFile(boardPath, "utf8")).toBe(savedBoardContent);

    const rows = await sourceModRows(
      [
        ...(postBaseUpgradeSpec.additionalReviewedPatches ?? []).map((p) => ({
          ...p,
          mod: undefined,
        })),
        ...(postBaseUpgradeSpec.retiredReviewedPatches ?? []).map((p) => ({
          ...p,
          retired: true as const,
          mod: undefined,
        })),
      ],
      [],
      (digest, listed, earlier) => after.batchPatch("excalidraw", digest, listed, earlier),
    );
    expect(rows.find((r) => r.patch.name === "Fixed Dark Mode")).toBeUndefined();
    expect(rows.find((r) => r.patch.name === "Sibling A")?.entry.installed).toBe(true);
  },
);

it("keeps the current working edition if a superseded retired mod has conflicting hand edits", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "excalidraw-base-upgrade-conflict-"),
  );
  const root = tmp.path;
  const upstream = NodePath.join(root, "upstream");
  const patchesDir = NodePath.join(root, "patches");
  const reviewedDir = NodePath.join(patchesDir, "reviewed");
  const storeRoot = NodePath.join(root, "editions");
  const binDir = NodePath.join(root, "bin");
  await NodeFSP.mkdir(NodePath.join(upstream, "excalidraw-app"), { recursive: true });
  await NodeFSP.mkdir(reviewedDir, { recursive: true });
  await NodeFSP.mkdir(storeRoot, { recursive: true });
  await NodeFSP.mkdir(binDir, { recursive: true });
  await writeFixtureGit(binDir);
  await NodeFSP.writeFile(NodePath.join(binDir, "node"), `#!/bin/sh\necho "v22.24.0"\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(binDir, "yarn"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.22.22"; else echo "v22.24.0"; fi\n`,
    { mode: 0o755 },
  );

  const runGit = (args: string[], cwd = upstream) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      encoding: "utf8",
    });

  runGit(["init", "-q"]);
  await NodeFSP.writeFile(NodePath.join(upstream, "package.json"), `{"name":"excalidraw"}\n`);
  await NodeFSP.writeFile(
    NodePath.join(upstream, "excalidraw-app/index.html"),
    `<!doctype html><title>excalidraw</title>\n`,
  );
  await NodeFSP.writeFile(
    NodePath.join(upstream, "excalidraw-app/useHandleAppTheme.ts"),
    `export const themeMode = "stock";\n`,
  );
  runGit(["add", "."]);
  runGit(["commit", "-q", "-m", "initial"]);
  const rev = runGit(["rev-parse", "HEAD"]).trim();

  const makePatch = async (next: string) => {
    const full = NodePath.join(upstream, "excalidraw-app/useHandleAppTheme.ts");
    const original = await NodeFSP.readFile(full, "utf8");
    await NodeFSP.writeFile(full, next);
    const diff = runGit(["diff"]);
    await NodeFSP.writeFile(full, original);
    return diff;
  };

  const darkV3 = await makePatch(`export const themeMode = "dark-v3";\n`);
  const darkShaV3 = NodeCrypto.hash("sha256", darkV3);
  const baseDarkPatch = await makePatch(`export const themeMode = "base-008-system";\n`);
  await NodeFSP.writeFile(NodePath.join(reviewedDir, `${darkShaV3}.patch`), darkV3);

  const baseSpec: EditorSourceSpec = {
    kind: "node-vite",
    id: "excalidraw",
    name: "Excalidraw",
    source: upstream,
    version: "0.18.1",
    revision: rev,
    webDir: "excalidraw-app",
    nodeMajor: 22,
    yarnVersion: "1.22.22",
    entryMarker: "excalidraw",
    editableRoots: ["excalidraw-app/"],
  };

  const preSpec: EditorSourceSpec = {
    ...baseSpec,
    additionalReviewedPatches: [
      { name: "Fixed Dark Mode", description: "Dark", sha256: darkShaV3 },
    ],
  };
  const postSpec: EditorSourceSpec = {
    ...baseSpec,
    retiredReviewedPatches: [
      {
        name: "Fixed Dark Mode",
        description: "No longer offered in the Store. You can keep using it or remove it.",
        sha256: darkShaV3,
        supersededByBase: true,
      },
    ],
  };

  const makeManager = (spec: EditorSourceSpec) =>
    createEditorSourceEditions(storeRoot, {
      resolveSpec: (id) => (id === "excalidraw" ? spec : undefined),
      basePatchesDir: () => patchesDir,
      env: { PATH: binDir },
      buildCommand: async ({ workspace, distDir }) => {
        await NodeFSP.mkdir(distDir, { recursive: true });
        const theme = await NodeFSP.readFile(
          NodePath.join(workspace, "excalidraw-app/useHandleAppTheme.ts"),
          "utf8",
        );
        await NodeFSP.writeFile(
          NodePath.join(distDir, "index.html"),
          `<!doctype html><title>excalidraw</title><!-- ${theme.trim()} -->`,
        );
      },
    });

  const before = makeManager(preSpec);
  await before.ensureTools("excalidraw", async () => true);
  const cwd = await before.prepare("excalidraw");
  await before.applyReviewed("excalidraw", {
    operation: "install",
    patches: [{ id: `excalidraw:${darkShaV3}`, name: "Fixed Dark Mode", patch: darkV3 }],
    signal: new AbortController().signal,
  });
  // User edits the exact line touched by Fixed Dark Mode and publishes a custom build.
  await NodeFSP.writeFile(
    NodePath.join(cwd, "excalidraw-app/useHandleAppTheme.ts"),
    `export const themeMode = "dark-v3-hand-customized";\n`,
  );
  await before.preview("excalidraw", await before.diff("excalidraw"));
  await before.save("excalidraw");

  // Base upgrade fails safely instead of silently dropping edits or double-converting.
  await NodeFSP.writeFile(NodePath.join(patchesDir, "008-dark-mode-base.patch"), baseDarkPatch);
  const after = makeManager(postSpec);
  await expect(after.upgrade("excalidraw")).rejects.toThrow();

  const stillActive = await after.activeDist("excalidraw");
  expect(stillActive).toBeDefined();
  expect(await NodeFSP.readFile(NodePath.join(stillActive!.dir, "index.html"), "utf8")).toContain(
    "dark-v3-hand-customized",
  );
});
