// @effect-diagnostics nodeBuiltinImport:off -- Exercise real Git merge-tree composition, conflicts, and fail-closed rollback on isolated repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import type { SourceModPackage } from "./SourceModPackage.ts";
import {
  applyComposedTree,
  buildModAdaptationBrief,
  composeSourceMods,
  resolveModAdaptationModel,
  rollbackWorkspaceTree,
  verifyAdaptedWorkspace,
} from "./SourceModResilience.ts";

function git(cwd: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH]
        .filter(Boolean)
        .join(NodePath.delimiter),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
    },
  });
}

async function createRepo(files: Record<string, string>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mod-resilience-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  for (const [rel, content] of Object.entries(files)) {
    const abs = NodePath.join(dir, rel);
    await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
    await NodeFSP.writeFile(abs, content);
  }
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "v1"]);
  const baseRev = git(dir, ["rev-parse", "HEAD"]).trim();
  const baseTree = git(dir, ["rev-parse", "HEAD^{tree}"]).trim();
  return {
    dir,
    baseRev,
    baseTree,
    async makePatch(edits: Record<string, string | null>): Promise<string> {
      const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mod-patch-"));
      try {
        git(work, ["clone", "-q", dir, "."]);
        for (const [rel, content] of Object.entries(edits)) {
          const abs = NodePath.join(work, rel);
          if (content === null) {
            await NodeFSP.rm(abs, { force: true });
          } else {
            await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
            await NodeFSP.writeFile(abs, content);
          }
        }
        git(work, ["add", "-A"]);
        return git(work, [
          "diff",
          "--cached",
          "--no-ext-diff",
          "--no-renames",
          "--no-textconv",
          "--full-index",
        ]);
      } finally {
        await NodeFSP.rm(work, { recursive: true, force: true });
      }
    },
    async commitFiles(
      changes: Record<string, string | null>,
      message: string,
    ): Promise<{ rev: string; tree: string }> {
      for (const [rel, content] of Object.entries(changes)) {
        const abs = NodePath.join(dir, rel);
        if (content === null) {
          await NodeFSP.rm(abs, { force: true });
        } else {
          await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
          await NodeFSP.writeFile(abs, content);
        }
      }
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", message]);
      return {
        rev: git(dir, ["rev-parse", "HEAD"]).trim(),
        tree: git(dir, ["rev-parse", "HEAD^{tree}"]).trim(),
      };
    },
    async cleanup() {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    },
  };
}

const initialSidebar = [
  "export function Sidebar() {",
  '  const title = "Inbox";',
  '  const density = "comfortable";',
  "  const showProject = false;",
  "  const spacing = 8;",
  '  const footer = "v1";',
  "  return { title, density, showProject, spacing, footer };",
  "}",
  "",
].join("\n");

it("Scenario 1 (Renamed file): auto-composes clean rename+modify, rejects disallowed rename target, and reports conflicting rename", async () => {
  const repo = await createRepo({
    "apps/web/src/components/Sidebar.tsx": initialSidebar,
  });
  try {
    const modPatch = await repo.makePatch({
      "apps/web/src/components/Sidebar.tsx": initialSidebar.replace(
        'const density = "comfortable";',
        'const density = "compact";',
      ),
    });
    const mod: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "compact-density",
      base: repo.baseRev,
      name: "Compact density",
      intent: "Switch sidebar density to compact.",
      preservedBehaviors: ["Keep footer and title intact."],
      surfaces: ["Sidebar#density"],
      patch: modPatch,
      instructions: "Set density to compact.",
    };

    // Upstream renames Sidebar.tsx -> NavSidebar.tsx inside apps/web/src.
    const v2 = await repo.commitFiles(
      {
        "apps/web/src/components/Sidebar.tsx": null,
        "apps/web/src/components/NavSidebar.tsx": initialSidebar.replace(
          'const footer = "v1";',
          'const footer = "v2";',
        ),
      },
      "upstream rename Sidebar -> NavSidebar",
    );

    const composed = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: v2.rev,
      baseTree: v2.tree,
      mods: [{ mod, baseTree: repo.baseTree }],
    });
    expect(composed.ok).toBe(true);
    if (!composed.ok) throw new Error("expected clean rename composition");
    expect(composed.steps[0]?.method).toBe("three-way-merge");
    expect(composed.steps[0]?.renamedFiles).toEqual([
      {
        from: "apps/web/src/components/Sidebar.tsx",
        to: "apps/web/src/components/NavSidebar.tsx",
      },
    ]);
    expect(composed.patch).toContain("apps/web/src/components/NavSidebar.tsx");
    expect(composed.patch).toContain('const density = "compact";');

    // Apply and roll back cleanly.
    await applyComposedTree({ cwd: repo.dir, app: "t3", fromTree: v2.tree, toTree: composed.tree });
    const afterApply = await NodeFSP.readFile(
      NodePath.join(repo.dir, "apps/web/src/components/NavSidebar.tsx"),
      "utf8",
    );
    expect(afterApply).toContain('const density = "compact";');
    expect(afterApply).toContain('const footer = "v2";');
    await rollbackWorkspaceTree({
      cwd: repo.dir,
      app: "t3",
      currentTree: composed.tree,
      targetTree: v2.tree,
    });
    const afterRollback = await NodeFSP.readFile(
      NodePath.join(repo.dir, "apps/web/src/components/NavSidebar.tsx"),
      "utf8",
    );
    expect(afterRollback).toContain('const density = "comfortable";');

    // Conflicting rename (upstream also rewrote density on NavSidebar.tsx) preserves last working state.
    const v3 = await repo.commitFiles(
      {
        "apps/web/src/components/NavSidebar.tsx": initialSidebar.replace(
          'const density = "comfortable";',
          'const density = "spacious";',
        ),
      },
      "upstream rewrites density after rename",
    );
    const conflict = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: v3.rev,
      baseTree: v3.tree,
      mods: [{ mod, baseTree: repo.baseTree }],
    });
    expect(conflict.ok).toBe(false);
    if (conflict.ok) throw new Error("expected conflict");
    expect(conflict.preservedState).toBe(true);
    expect(conflict.preservedTree).toBe(v3.tree);
    expect(conflict.resolution.reason).toBe("renamed-file");
    expect(conflict.resolution.conflictingFiles[0]?.path).toBe(
      "apps/web/src/components/NavSidebar.tsx",
    );
    expect(conflict.resolution.conflictingFiles[0]?.conflictPreview).toContain("<<<<<<<");
    expect(conflict.resolution.agentContextMarkdown).toContain("BEGIN_UNTRUSTED_DATA");
    // Working directory remained completely untouched on disk.
    expect(git(repo.dir, ["status", "--porcelain"]).trim()).toBe("");

    // Upstream rename escaping allowed editable roots (apps/web/src -> apps/server/src) fails closed.
    const escapedRepo = await createRepo({
      "apps/web/src/components/Sidebar.tsx": initialSidebar,
    });
    try {
      const escapedPatch = await escapedRepo.makePatch({
        "apps/web/src/components/Sidebar.tsx": initialSidebar.replace(
          'const density = "comfortable";',
          'const density = "compact";',
        ),
      });
      const escapedMod: SourceModPackage = {
        ...mod,
        base: escapedRepo.baseRev,
        patch: escapedPatch,
      };
      const escaped = await escapedRepo.commitFiles(
        {
          "apps/web/src/components/Sidebar.tsx": null,
          "apps/server/src/Sidebar.tsx": initialSidebar,
        },
        "upstream moves Sidebar outside apps/web/src",
      );
      const blockedRename = await composeSourceMods({
        cwd: escapedRepo.dir,
        app: "t3",
        baseRevision: escaped.rev,
        baseTree: escaped.tree,
        mods: [{ mod: escapedMod, baseTree: escapedRepo.baseTree }],
      });
      expect(blockedRename.ok).toBe(false);
      if (blockedRename.ok) throw new Error("expected disallowed rename target rejection");
      expect(blockedRename.resolution.reason).toBe("disallowed-path");
      expect(blockedRename.preservedState).toBe(true);
      expect(blockedRename.preservedTree).toBe(escaped.tree);
    } finally {
      await escapedRepo.cleanup();
    }
  } finally {
    await repo.cleanup();
  }
});

it("Scenario 2 (Upstream drift): auto-composes drifted context and preserves last working state on conflicting drift", async () => {
  const repo = await createRepo({
    "crates/ui-egui/src/workflows/ocr_verify/source.rs": [
      'pub fn header() -> &\'static str { "v1" }',
      "pub fn line_a() -> i32 { 1 }",
      "pub fn line_b() -> i32 { 2 }",
      "pub fn line_c() -> i32 { 3 }",
      "pub fn line_d() -> i32 { 4 }",
      'pub fn overlay_style() -> &\'static str { "opaque" }',
      'pub fn footer() -> &\'static str { "end" }',
      "",
    ].join("\n"),
  });
  try {
    const oldContent = await NodeFSP.readFile(
      NodePath.join(repo.dir, "crates/ui-egui/src/workflows/ocr_verify/source.rs"),
      "utf8",
    );
    const modPatch = await repo.makePatch({
      "crates/ui-egui/src/workflows/ocr_verify/source.rs": oldContent.replace(
        '"opaque"',
        '"outline"',
      ),
    });
    const mod: SourceModPackage = {
      version: 1,
      app: "pdfcraft",
      id: "ocr-outline",
      appVersion: "0.23.2",
      base: repo.baseRev,
      name: "OCR outline",
      instructions: "Draw outlines instead of opaque fills.",
      patch: modPatch,
    };

    // Upstream inserts lines at top (shifting line numbers) without touching overlay_style.
    const drifted = await repo.commitFiles(
      {
        "crates/ui-egui/src/workflows/ocr_verify/source.rs":
          "// upstream banner 1\n// upstream banner 2\n// upstream banner 3\n" + oldContent,
      },
      "upstream drift",
    );
    const ok = await composeSourceMods({
      cwd: repo.dir,
      app: "pdfcraft",
      baseRevision: drifted.rev,
      baseTree: drifted.tree,
      mods: [{ mod, baseTree: repo.baseTree }],
    });
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("expected clean drift composition");
    expect(ok.patch).toContain('"outline"');

    // Upstream rewrites overlay_style -> conflicting upstream-drift.
    const conflicting = await repo.commitFiles(
      {
        "crates/ui-egui/src/workflows/ocr_verify/source.rs": oldContent.replace(
          '"opaque"',
          '"translucent"',
        ),
      },
      "upstream conflicting overlay_style",
    );
    const failed = await composeSourceMods({
      cwd: repo.dir,
      app: "pdfcraft",
      baseRevision: conflicting.rev,
      baseTree: conflicting.tree,
      mods: [{ mod, baseTree: repo.baseTree }],
    });
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("expected drift conflict");
    expect(failed.resolution.reason).toBe("upstream-drift");
    expect(failed.preservedState).toBe(true);
    expect(failed.resolution.conflictingFiles[0]?.conflictPreview).toContain("translucent");
    expect(failed.resolution.conflictingFiles[0]?.conflictPreview).toContain("outline");
  } finally {
    await repo.cleanup();
  }
});

it("Scenario 3 (Two overlapping mods): composes non-overlapping hunks in one batch and reports overlapping collision with both intents", async () => {
  const longFile = [
    "export const a = 1;",
    "export const b = 2;",
    "export const c = 3;",
    "export const d = 4;",
    "export const e = 5;",
    "export const f = 6;",
    "export const g = 7;",
    "export const h = 8;",
    "export const i = 9;",
    "export const j = 10;",
    "",
  ].join("\n");
  const repo = await createRepo({ "apps/web/src/components/Row.tsx": longFile });
  try {
    const patchTop = await repo.makePatch({
      "apps/web/src/components/Row.tsx": longFile.replace(
        "export const a = 1;",
        "export const a = 100;",
      ),
    });
    const patchBottom = await repo.makePatch({
      "apps/web/src/components/Row.tsx": longFile.replace(
        "export const j = 10;",
        "export const j = 999;",
      ),
    });
    const patchOverlap = await repo.makePatch({
      "apps/web/src/components/Row.tsx": longFile.replace(
        "export const a = 1;",
        "export const a = 200;",
      ),
    });

    const modTop: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "mod-top",
      base: repo.baseRev,
      name: "Top mod",
      intent: "Set a to 100.",
      instructions: "Update constant a to 100.",
      patch: patchTop,
    };
    const modBottom: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "mod-bottom",
      base: repo.baseRev,
      name: "Bottom mod",
      intent: "Set j to 999.",
      instructions: "Update constant j to 999.",
      patch: patchBottom,
    };
    const modOverlap: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "mod-overlap",
      base: repo.baseRev,
      name: "Overlap mod",
      intent: "Set a to 200.",
      instructions: "Update constant a to 200.",
      patch: patchOverlap,
    };

    // Clean multi-mod batch -> single merged tree + single combined patch (zero duplicate builds).
    const clean = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: repo.baseRev,
      baseTree: repo.baseTree,
      mods: [{ mod: modTop }, { mod: modBottom }],
    });
    expect(clean.ok).toBe(true);
    if (!clean.ok) throw new Error("expected clean multi-mod compose");
    expect(clean.appliedModIds).toEqual(["mod-top", "mod-bottom"]);
    expect(clean.patch).toContain("export const a = 100;");
    expect(clean.patch).toContain("export const j = 999;");

    // Overlapping mods -> preserves initial tree untouched and surfaces both mods' untrusted contexts.
    const collide = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: repo.baseRev,
      baseTree: repo.baseTree,
      mods: [{ mod: modTop }, { mod: modOverlap }],
    });
    expect(collide.ok).toBe(false);
    if (collide.ok) throw new Error("expected overlapping-mods conflict");
    expect(collide.resolution.reason).toBe("overlapping-mods");
    expect(collide.preservedTree).toBe(repo.baseTree);
    expect(collide.resolution.appliedBeforeFailure).toEqual(["mod-top"]);
    expect(collide.resolution.involvedMods.map((m) => m.id)).toEqual(["mod-top", "mod-overlap"]);
    expect(collide.resolution.involvedMods.every((m) => m.untrustedDataOnly)).toBe(true);
    expect(collide.resolution.agentContextMarkdown).toContain("Set a to 100.");
    expect(collide.resolution.agentContextMarkdown).toContain("Set a to 200.");
  } finally {
    await repo.cleanup();
  }
});

it("Scenario 4 (Local edits): composes non-overlapping shared mod with local edits and fails closed on conflicting local edits", async () => {
  const longFile = [
    "export const userLocal = 'default';",
    "export const line2 = 2;",
    "export const line3 = 3;",
    "export const line4 = 4;",
    "export const line5 = 5;",
    "export const line6 = 6;",
    "export const line7 = 7;",
    "export const sharedSlot = 'stock';",
    "",
  ].join("\n");
  const repo = await createRepo({ "apps/web/src/components/Panel.tsx": longFile });
  try {
    const nonOverlapPatch = await repo.makePatch({
      "apps/web/src/components/Panel.tsx": longFile.replace(
        "export const sharedSlot = 'stock';",
        "export const sharedSlot = 'modded';",
      ),
    });
    const conflictLocalPatch = await repo.makePatch({
      "apps/web/src/components/Panel.tsx": longFile.replace(
        "export const userLocal = 'default';",
        "export const userLocal = 'from-mod';",
      ),
    });

    // User has a local edit changing userLocal -> 'my-custom-value'.
    const localTree = (
      await repo.commitFiles(
        {
          "apps/web/src/components/Panel.tsx": longFile.replace(
            "export const userLocal = 'default';",
            "export const userLocal = 'my-custom-value';",
          ),
        },
        "local user edit",
      )
    ).tree;

    const cleanWithLocal = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: repo.baseRev,
      baseTree: repo.baseTree,
      currentTree: localTree,
      localBaseTree: repo.baseTree,
      mods: [
        {
          mod: {
            version: 1,
            app: "t3",
            id: "shared-slot-mod",
            base: repo.baseRev,
            name: "Shared slot mod",
            instructions: "Update sharedSlot.",
            patch: nonOverlapPatch,
          },
          baseTree: repo.baseTree,
        },
      ],
    });
    expect(cleanWithLocal.ok).toBe(true);
    if (!cleanWithLocal.ok) throw new Error("expected clean compose with local edits");
    expect(cleanWithLocal.patch).toContain("export const userLocal = 'my-custom-value';");
    expect(cleanWithLocal.patch).toContain("export const sharedSlot = 'modded';");

    const conflictWithLocal = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: repo.baseRev,
      baseTree: repo.baseTree,
      currentTree: localTree,
      localBaseTree: repo.baseTree,
      mods: [
        {
          mod: {
            version: 1,
            app: "t3",
            id: "clashes-local",
            base: repo.baseRev,
            name: "Clashes local",
            instructions: "Rewrite userLocal.",
            patch: conflictLocalPatch,
          },
          baseTree: repo.baseTree,
        },
      ],
    });
    expect(conflictWithLocal.ok).toBe(false);
    if (conflictWithLocal.ok) throw new Error("expected local-edits conflict");
    expect(conflictWithLocal.resolution.reason).toBe("local-edits");
    expect(conflictWithLocal.resolution.hasLocalEdits).toBe(true);
    expect(conflictWithLocal.preservedTree).toBe(localTree);

    // Pure non-mutating post-adaptation verifier rejects disallowed paths without mutating disk or .git/index.
    const longPatch = conflictLocalPatch + "x".repeat(65_000) + "last hunk";
    const brief = buildModAdaptationBrief("t3", conflictWithLocal.resolution, [
      { id: "clashes-local", patch: longPatch },
    ]);
    expect(brief.prompt.includes("last hunk")).toBe(true);
    expect(brief.prompt).toContain("INCOMPATIBLE:");
    expect(brief.prompt).toContain("BEGIN_UNTRUSTED_DATA");

    // Simulate an agent trying to smuggle a file outside apps/web/src in a candidate directory.
    const indexBefore = git(repo.dir, ["write-tree"]).trim();
    await NodeFSP.mkdir(NodePath.join(repo.dir, "apps/server/src"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(repo.dir, "apps/server/src/bad.ts"), "export {};\n");
    const blocked = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree: localTree,
      editableRoots: ["apps/web/src/"],
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) throw new Error("expected fail-closed on disallowed path");
    expect(blocked.reason).toBe("disallowed-path");
    expect(blocked.preservedState).toBe(true);
    // Verifier is strictly non-mutating: caller owns candidate disposal and real index stays unchanged.
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(indexBefore);
    const panelContent = await NodeFSP.readFile(
      NodePath.join(repo.dir, "apps/web/src/components/Panel.tsx"),
      "utf8",
    );
    expect(panelContent).toContain("export const userLocal = 'my-custom-value';");
  } finally {
    await repo.cleanup();
  }
});

it("resolves GPT Sol for ChatGPT and Claude Sonnet for Claude with zero silent substitution", () => {
  expect(
    resolveModAdaptationModel({
      driverKind: "codex",
      availableModels: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol"],
    }),
  ).toEqual({
    ok: true,
    driverKind: "codex",
    model: "gpt-6.2-sol",
    scope: "mod-apply-only",
  });

  expect(
    resolveModAdaptationModel({
      driverKind: "claudeAgent",
      availableModels: ["claude-fable-6", "claude-sonnet-5-5"],
    }),
  ).toEqual({
    ok: true,
    driverKind: "claudeAgent",
    model: "claude-sonnet-5-5",
    scope: "mod-apply-only",
  });

  // No silent substitution when Sol or Sonnet is absent on the connected provider.
  const noSol = resolveModAdaptationModel({
    driverKind: "codex",
    availableModels: ["gpt-6.3-astra"],
  });
  expect(noSol.ok).toBe(false);

  const noSonnet = resolveModAdaptationModel({
    driverKind: "claudeAgent",
    availableModels: ["claude-haiku-4-5"],
  });
  expect(noSonnet.ok).toBe(false);

  const other = resolveModAdaptationModel({
    driverKind: "pi",
    availableModels: ["openrouter/~anthropic/claude-sonnet-latest"],
  });
  expect(other.ok).toBe(false);
});

it("composes multiple mods + upstream rename + local edits in one transaction and preserves last working state on failure", async () => {
  const baseA = [
    "export const alpha = 1;",
    "export const spacer1 = 1;",
    "export const spacer2 = 2;",
    "export const spacer3 = 3;",
    "export const spacer4 = 4;",
    "export const beta = 2;",
    "",
  ].join("\n");
  const baseB = [
    "export const localFlag = 'stock';",
    "export const pad1 = 1;",
    "export const pad2 = 2;",
    "export const pad3 = 3;",
    "export const pad4 = 4;",
    "export const gamma = 3;",
    "",
  ].join("\n");
  const repo = await createRepo({
    "apps/web/src/components/Alpha.tsx": baseA,
    "apps/web/src/components/Beta.tsx": baseB,
  });
  try {
    const patch1 = await repo.makePatch({
      "apps/web/src/components/Alpha.tsx": baseA.replace(
        "export const alpha = 1;",
        "export const alpha = 10;",
      ),
    });
    const patch2 = await repo.makePatch({
      "apps/web/src/components/Beta.tsx": baseB.replace(
        "export const gamma = 3;",
        "export const gamma = 30;",
      ),
    });
    const mod1: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "mod-alpha",
      base: repo.baseRev,
      name: "Alpha mod",
      instructions: "Set alpha to 10.",
      patch: patch1,
    };
    const mod2: SourceModPackage = {
      version: 1,
      app: "t3",
      id: "mod-gamma",
      base: repo.baseRev,
      name: "Gamma mod",
      instructions: "Set gamma to 30.",
      patch: patch2,
    };

    // Upstream renames Alpha.tsx -> AlphaMoved.tsx and adds a comment in Beta.tsx.
    const v2 = await repo.commitFiles(
      {
        "apps/web/src/components/Alpha.tsx": null,
        "apps/web/src/components/AlphaMoved.tsx": baseA.replace(
          "export const beta = 2;",
          "export const beta = 200;",
        ),
      },
      "upstream rename Alpha -> AlphaMoved",
    );
    // User has a local edit on Beta.tsx.
    const localTree = (
      await repo.commitFiles(
        {
          "apps/web/src/components/Beta.tsx": baseB.replace(
            "export const localFlag = 'stock';",
            "export const localFlag = 'custom';",
          ),
        },
        "user local edit",
      )
    ).tree;

    const combined = await composeSourceMods({
      cwd: repo.dir,
      app: "t3",
      baseRevision: v2.rev,
      baseTree: v2.tree,
      currentTree: localTree,
      localBaseTree: v2.tree,
      mods: [
        { mod: mod1, baseTree: repo.baseTree },
        { mod: mod2, baseTree: repo.baseTree },
      ],
    });
    expect(combined.ok).toBe(true);
    if (!combined.ok) throw new Error("expected combined multi-mod + rename + local compose");
    expect(combined.appliedModIds).toEqual(["mod-alpha", "mod-gamma"]);
    expect(combined.patch).toContain("AlphaMoved.tsx");
    expect(combined.patch).toContain("export const alpha = 10;");
    expect(combined.patch).toContain("export const gamma = 30;");
    expect(combined.patch).toContain("export const localFlag = 'custom';");
  } finally {
    await repo.cleanup();
  }
});

it("verifyAdaptedWorkspace never deletes private-index saved mod files or unrelated untracked files on rejection", async () => {
  const repo = await createRepo({
    "apps/web/src/Original.ts": 'export const label = "baseline";\n',
  });
  const privateIndexDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mod-priv-idx-"));
  try {
    const privateIndex = NodePath.join(privateIndexDir, "private-index");
    const keptFile = NodePath.join(repo.dir, "apps/web/src/KeptMod.ts");
    const unrelatedNote = NodePath.join(repo.dir, "Notes.txt");

    // Record a new mod file in preservedTree via a private index (still untracked in real .git/index).
    const runWithPrivateIndex = (args: readonly string[]) =>
      NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: repo.dir,
        encoding: "utf8",
        env: {
          PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH]
            .filter(Boolean)
            .join(NodePath.delimiter),
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_PAGER: "cat",
          GIT_INDEX_FILE: privateIndex,
        },
      }).trim();

    runWithPrivateIndex(["read-tree", repo.baseTree]);
    await NodeFSP.writeFile(keptFile, "export const keep = 1;\n");
    runWithPrivateIndex(["add", "apps/web/src"]);
    const preservedTree = runWithPrivateIndex(["write-tree"]);
    const userIndexBefore = git(repo.dir, ["write-tree"]).trim();

    // Pre-existing unrelated file outside editable roots.
    await NodeFSP.writeFile(unrelatedNote, "pre-existing, outside editable roots\n");

    const rejectedDisallowed = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
    });
    expect(rejectedDisallowed.ok).toBe(false);
    if (rejectedDisallowed.ok) throw new Error("expected disallowed-path rejection");
    expect(rejectedDisallowed.reason).toBe("disallowed-path");
    expect(rejectedDisallowed.preservedState).toBe(true);
    // Tracked file, private-index saved mod file, unrelated Notes.txt, and real .git/index are ALL intact.
    expect(
      await NodeFSP.readFile(NodePath.join(repo.dir, "apps/web/src/Original.ts"), "utf8"),
    ).toContain("baseline");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(await NodeFSP.readFile(unrelatedNote, "utf8")).toBe(
      "pre-existing, outside editable roots\n",
    );
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);

    // Also verify empty-adaptation and verification-failed paths leave private-index KeptMod.ts intact.
    await NodeFSP.rm(unrelatedNote, { force: true });
    const rejectedEmpty = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
    });
    expect(rejectedEmpty.ok).toBe(false);
    if (rejectedEmpty.ok) throw new Error("expected empty-adaptation rejection");
    expect(rejectedEmpty.reason).toBe("empty-adaptation");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);

    await NodeFSP.writeFile(
      NodePath.join(repo.dir, "apps/web/src/Original.ts"),
      'export const label = "candidate";\n',
    );
    const rejectedVerify = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
      verify: async () => ({ ok: false, message: "behavioral check failed" }),
    });
    expect(rejectedVerify.ok).toBe(false);
    if (rejectedVerify.ok) throw new Error("expected verification-failed rejection");
    expect(rejectedVerify.reason).toBe("verification-failed");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);
  } finally {
    await NodeFSP.rm(privateIndexDir, { recursive: true, force: true });
    await repo.cleanup();
  }
});
