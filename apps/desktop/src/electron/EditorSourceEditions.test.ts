// @effect-diagnostics nodeBuiltinImport:off -- Exercise real Git checkouts, base patches, builds, save, restart, rollback and upgrade replay.
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions, validEditorPatch } from "./EditorSourceEditions.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function git(cwd: string, args: string[]) {
  const { stdout } = await execFile("git", args, {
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
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(binDir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const realGit = (await execFile("which", ["git"])).stdout.trim();
  await writeExe("git", `exec "${realGit}" "$@"`);
  await writeExe(
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.100.0 (test)"; fi`,
  );
  await writeExe("cargo", `echo "cargo 1.100.0 (test)"`);
  await writeExe("trunk", `echo "trunk 0.22.2"`);
  await writeExe("wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
}

it("validates allowed editor paths and rejects build scripts or Cargo manifests", () => {
  const spec: EditorSourceSpec = {
    id: "figcraft",
    name: "FigCraft",
    source: "https://example.invalid/figcraft",
    version: "0.20.0",
    revision: "a".repeat(40),
    webDir: "apps/figcraft-web",
    cargoBin: "figcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129",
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
    '-let label = "Old";',
    '+let label = "New";',
    "",
  ].join("\n");
  expect(validEditorPatch(spec, good)).toBe(true);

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

it("supports base patches, edit, review, preview, keep, restart persistence, discard, rollback to stock and pin upgrade replay", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const upstreamDir = NodePath.join(tmp.path, "upstream");
  const fontsDir = NodePath.join(tmp.path, "fonts");
  const patchesDir = NodePath.join(tmp.path, "patches");
  const binDir = NodePath.join(tmp.path, "bin");
  const sysroot = NodePath.join(tmp.path, "sysroot");
  const storeRoot = NodePath.join(tmp.path, "store");
  await makeFakeTools(binDir, sysroot);

  const rev1 = await makeFixtureRepo(upstreamDir, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": `pub const TITLE: &str = "Stock";\n`,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });
  const fontsRev = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });

  // Base native default patch (must be applied underneath user diffs).
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(patchesDir, "001-native.patch"),
    [
      "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
      "--- a/crates/ui-egui/src/menus.rs",
      "+++ b/crates/ui-egui/src/menus.rs",
      "@@ -1,2 +1,2 @@",
      '-pub const MENU: &str = "Copy";',
      '+pub const MENU: &str = "Edit copy in PhotoCraft";',
      ' pub const FOOTER: &str = "Default";',
      "",
    ].join("\n"),
  );

  let currentRev = rev1;
  let currentVersion = "0.20.0";
  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === "figcraft"
      ? {
          id: "figcraft",
          name: "FigCraft",
          source: upstreamDir,
          version: currentVersion,
          revision: currentRev,
          webDir: "apps/figcraft-web",
          cargoBin: "figcraft-web",
          cargoProfile: "web-release",
          wasmBindgen: "0.2.129",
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

  const makeManager = () =>
    createEditorSourceEditions(storeRoot, {
      resolveSpec,
      basePatchesDir: (id) => (id === "figcraft" ? patchesDir : undefined),
      env: { PATH: binDir },
      buildCommand,
    });

  const mgr = makeManager();
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");

  // Base patch is present in workspace, yet user diff starts empty.
  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Edit copy in PhotoCraft");
  expect(await mgr.diff("figcraft")).toBe("");

  // Disallowed file edits are rejected.
  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n# bad\n");
  await expect(mgr.diff("figcraft")).rejects.toThrow("Cargo.toml");
  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n");

  // Make a real Rust source edit, review, build preview, verify activeDist.
  await NodeFSP.writeFile(
    menusPath,
    `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Custom V1";\n`,
  );
  const diff1 = await mgr.diff("figcraft");
  expect(diff1).toContain("Custom V1");
  expect(diff1).not.toContain("Copy");

  const previewed = await mgr.preview("figcraft", diff1);
  expect((await mgr.status("figcraft")).previewing).toBe(true);
  const activePreview = await mgr.activeDist("figcraft");
  expect(activePreview?.preview).toBe(true);
  expect(activePreview?.dir).toBe(previewed.distDir);
  expect(
    await NodeFSP.readFile(NodePath.join(activePreview!.dir, "figcraft-web.js"), "utf8"),
  ).toContain("Custom V1");

  // Keep promotes preview -> saved and survives a cold restart (new manager instance).
  await mgr.save("figcraft");
  expect((await mgr.status("figcraft")).saved).toBe(true);
  expect((await mgr.status("figcraft")).previewing).toBe(false);

  const relaunched = makeManager();
  const afterRelaunch = await relaunched.activeDist("figcraft");
  expect(afterRelaunch?.preview).toBe(false);
  expect(
    await NodeFSP.readFile(NodePath.join(afterRelaunch!.dir, "figcraft-web.js"), "utf8"),
  ).toContain("Custom V1");

  // Draft edit + discard restores saved edition cleanly.
  await NodeFSP.writeFile(
    menusPath,
    `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "Discarded";\n`,
  );
  const discardDiff = await relaunched.diff("figcraft");
  await relaunched.discard("figcraft", discardDiff);
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Custom V1");

  // Upstream pin upgrade cleanly replays user mod + base patch onto new commit.
  await NodeFSP.writeFile(
    NodePath.join(upstreamDir, "apps/figcraft-web/src/web.rs"),
    `pub const TITLE: &str = "Upstream 0.21";\n`,
  );
  await git(upstreamDir, ["add", "."]);
  await git(upstreamDir, ["commit", "--quiet", "-m", "upstream 0.21"]);
  currentRev = await git(upstreamDir, ["rev-parse", "HEAD"]);
  currentVersion = "0.21.0";

  expect((await relaunched.status("figcraft")).updatePending).toBe(true);
  await relaunched.upgrade("figcraft", false);
  expect((await relaunched.status("figcraft")).updatePending).toBeUndefined();
  const upgraded = await relaunched.activeDist("figcraft");
  expect(await NodeFSP.readFile(NodePath.join(upgraded!.dir, "figcraft-web.js"), "utf8")).toContain(
    "Custom V1",
  );

  // Rollback restores prior edition, and second rollback reverts all the way to stock (undefined).
  await relaunched.rollback("figcraft");
  expect((await relaunched.status("figcraft")).saved).toBe(true);
  await relaunched.rollback("figcraft");
  expect((await relaunched.status("figcraft")).saved).toBe(false);
  expect(await relaunched.activeDist("figcraft")).toBeUndefined();
});
