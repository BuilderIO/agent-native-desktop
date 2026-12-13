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

async function createTestHarness(basePath: string) {
  const upstreamDir = NodePath.join(basePath, "upstream");
  const fontsDir = NodePath.join(basePath, "fonts");
  const patchesDir = NodePath.join(basePath, "patches");
  const binDir = NodePath.join(basePath, "bin");
  const sysroot = NodePath.join(basePath, "sysroot");
  const storeRoot = NodePath.join(basePath, "store");
  await makeFakeTools(binDir, sysroot);

  const rev1 = await makeFixtureRepo(upstreamDir, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/web.rs": `pub const TITLE: &str = "Stock";\n`,
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });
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

  let currentSource = upstreamDir;
  let currentRev = rev1;
  let currentVersion = "0.20.0";
  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === "figcraft"
      ? {
          id: "figcraft",
          name: "FigCraft",
          source: currentSource,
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

  return {
    upstreamDir,
    setRelease(rev: string, version: string, source = upstreamDir) {
      currentSource = source;
      currentRev = rev;
      currentVersion = version;
    },
    makeManager(customBuild = buildCommand) {
      return createEditorSourceEditions(storeRoot, {
        resolveSpec,
        basePatchesDir: (id) => (id === "figcraft" ? patchesDir : undefined),
        env: { PATH: binDir },
        buildCommand: customBuild,
      });
    },
  };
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
    `-let label = "Old";`,
    `+let label = "New";`,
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

it("supports base patches, edit, preview, keep, cold restart, discard and rollback to stock", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-src-"));
  const harness = await createTestHarness(tmp.path);
  const mgr = harness.makeManager();
  await mgr.ensureTools("figcraft", async () => true);
  const workspace = await mgr.prepare("figcraft");

  const menusPath = NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
  expect(await NodeFSP.readFile(menusPath, "utf8")).toContain("Edit copy in PhotoCraft");
  expect(await mgr.diff("figcraft")).toBe("");

  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n# bad\n");
  await expect(mgr.diff("figcraft")).rejects.toThrow("Cargo.toml");
  await NodeFSP.writeFile(NodePath.join(workspace, "Cargo.toml"), "[workspace]\n");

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

  await mgr.save("figcraft");
  const relaunched = harness.makeManager();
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
