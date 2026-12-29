// oxlint-disable effecttsgo/node-builtin-import -- Exercise Git against disposable package preimages without network access.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { composeEditorChange } from "./AdaptedMods.ts";
import { preimages } from "./modPreimages.ts";

const root = NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods");

function indexFor(cwd: string, patches: string[]) {
  const git = (args: string[], input?: string) =>
    NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      input,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
  git(["init", "-q"]);
  for (const [file, lines] of preimages(patches)) {
    const path = NodePath.resolve(cwd, file);
    if (!path.startsWith(cwd + NodePath.sep)) throw new Error("Unexpected patch path");
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(
      path,
      Array.from(lines, (line, i) => line ?? "gap " + i).join("\n") + "\n",
    );
  }
  git(["add", "."]);
  const base = git(["write-tree"]).trim();
  return { git, base };
}

const known: Record<string, string[]> = {
  openslide: ["player.tsx", "present/control-bar.tsx", "../routes/presenter.tsx"].map(
    (file) =>
      "openslide-loop-slides openslide-skip-slides " +
      NodePath.posix.join("packages/core/src/app/components", file),
  ),
  squoosh: [
    "squoosh-choose-background squoosh-presets src/client/lazy-app/Compress/Options/style.css",
  ],
  opencode: [
    "opencode-diff-bookmarks opencode-review packages/gui-plugins/src/review/i18n/en.ts",
    "opencode-diff-bookmarks opencode-review packages/gui-plugins/src/review/panel.tsx",
    "opencode-diff-bookmarks opencode-review packages/gui-plugins/src/review/renderer.tsx",
  ],
  posthog: [
    "posthog-pin-baseline posthog-rotate-dashboards products/dashboards/frontend/DashboardSceneMenuBar.tsx",
  ],
};
it.each([
  "excalidraw",
  "univer",
  "openpencil",
  "openslide",
  "materialcraft",
  "effectcraft",
  "squoosh",
  "opencode",
  "posthog",
  "figcraft",
  "pdfcraft",
  "notecraft",
  "mailcraft",
  "solidcraft",
  "texturecraft",
  "mailspring",
])("stacks every packaged %s pair against shared source", (app) => {
  using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "mod-pairs-"));
  const cwd = temp.path;
  const dir = NodePath.join(root, app);
  const mods = NodeFS.globSync("*/changes.patch", { cwd: dir })
    .sort()
    .map((path) => ({
      name: NodePath.dirname(path),
      patch: NodeFS.readFileSync(NodePath.join(dir, path), "utf8"),
    }));
  expect(mods.length).toBeGreaterThan(1);
  const { git, base } = indexFor(
    cwd,
    mods.map((m) => m.patch),
  );
  const trees = mods.map(({ name, patch }) => {
    git(["read-tree", base]);
    // Mailspring installs each extension under its own package directory.
    git(
      [
        "apply",
        "--cached",
        "--whitespace=nowarn",
        ...(app === "mailspring" ? ["--directory=" + name] : []),
        "-",
      ],
      patch,
    );
    const tree = git(["write-tree"]).trim();
    return { name, tree, patch: git(["diff", "--full-index", base, tree]) };
  });
  const conflicts: string[] = [];
  for (const [index, a] of trees.entries()) {
    for (const b of trees.slice(index + 1)) {
      git(["read-tree", a.tree]);
      try {
        git(["apply", "--3way", "--cached", "--whitespace=nowarn", "-"], b.patch);
      } catch (error) {
        const paths = git(["diff", "--cached", "--name-only", "--diff-filter=U"]).trim();
        if (!paths) throw error;
        for (const file of paths.split("\n")) conflicts.push([a.name, b.name, file].join(" "));
      }
    }
  }
  expect(conflicts.sort()).toEqual([...(known[app] ?? [])].sort());
  if (!conflicts.length) {
    // In particular, stack both PDFCraft tools on top of OCR and vice versa.
    const stack = (order: typeof trees) => {
      git(["read-tree", base]);
      for (const mod of order)
        git(["apply", "--3way", "--cached", "--whitespace=nowarn", "-"], mod.patch);
      return git(["write-tree"]);
    };
    expect(stack(trees)).toBe(stack(trees.toReversed()));
  }
});

// Pin the conflicting revisions. Newer archives may sort first and apply cleanly.
const conflictingRevision = {
  code: "477da61e7eb0477d1935407c343f25f8e74ddd7d4ba85467415a20de50266ace",
  "highlight-words": "b809c326e8b0b632cb34bc8686fee14eef3cd514cdf3dc6f773e917cc4ec6647",
  "insert-equation": "0ad59bb14189faafda700a3ef62c739b9f5f12da54ed4ae67b48df0b29b5e3e7",
  "agent-mentions": "6aae98bfdeae30973bf82d9fd13f176ade698b5c1d52ddb10793b143bd7157aa",
};

// Keep both sides in the same order as a successful manual resolution.
it.each([
  ["highlight-words", "code", true],
  ["insert-equation", "code", false],
  ["agent-mentions", "slides", false],
  ["highlight-words", "slides", false],
  ["insert-equation", "slides", true],
] as const)(
  "separates Excalidraw %s and %s after a combined install",
  async (first, second, direct) => {
    using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "combined-"));
    const folder = (id: string) => NodePath.join(root, "excalidraw", "excalidraw-" + id);
    const mod = (id: typeof first | typeof second) => ({
      id,
      name: id,
      patch: NodeFS.readFileSync(NodePath.join(folder(id), "changes.patch"), "utf8"),
    });
    const latest = mod(first);
    const archived = (id: keyof typeof conflictingRevision) => ({
      id,
      name: id,
      patch: NodeFS.readFileSync(
        NodePath.join(folder(id), "previous", conflictingRevision[id] + ".patch"),
        "utf8",
      ),
    });
    const old = archived(first);
    const sibling = second === "code" ? archived(second) : mod(second);
    const { git, base } = indexFor(temp.path, [old.patch, sibling.patch, latest.patch]);
    const repo = {
      indexed: async (args: string[], input?: string) => git(args, input),
      tree: async () => git(["write-tree"]).trim(),
      patch: async (a: string, b: string) => git(["diff", "--no-renames", "--full-index", a, b]),
    };
    const standalone = async (patch: string) => {
      git(["read-tree", base]);
      git(["apply", "--cached", "-"], patch);
      return repo.tree();
    };
    const b = await standalone(sibling.patch);
    const a = await standalone(old.patch);
    // Materialize a full-index patch so Git can identify the common ancestor.
    expect(() =>
      git(["apply", "--cached", "--3way", "-"], git(["diff", "--full-index", base, b])),
    ).toThrow();
    const conflicts = git(["diff", "--cached", "--name-only", "--diff-filter=U"])
      .trim()
      .split("\n");
    for (const path of conflicts) {
      const paths = [2, 1, 3].map((stage) => {
        const file = NodePath.join(temp.path, String(stage));
        NodeFS.writeFileSync(file, git(["show", ":" + stage + ":" + path]));
        return file;
      });
      const content = git(["merge-file", "--union", "-p", ...paths]);
      const blob = git(["hash-object", "-w", "--stdin"], content).trim();
      git(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path]);
    }
    const together = await repo.tree();
    type Receipt = Parameters<typeof composeEditorChange>[3][number];
    const change = async (
      tree: string,
      mods: readonly Receipt[],
      operation: "remove" | "update" | "install",
      item: typeof old | typeof sibling,
      addition?: Receipt,
    ) =>
      composeEditorChange(
        repo,
        base,
        tree,
        mods,
        {
          operation,
          patches: [operation === "update" ? { ...item, replacement: latest } : item],
          signal: new AbortController().signal,
        },
        addition,
      );
    const combined = await change(a, [old], "install", sibling, {
      id: second,
      patch: await repo.patch(a, together),
    });
    for (const receipts of [combined.mods, combined.mods.map(({ removal: _, ...rest }) => rest)]) {
      for (const [one, two, left] of [
        [old, sibling, b],
        [sibling, old, a],
      ] as const) {
        const result = await change(together, receipts, "remove", one);
        git(["read-tree", together]);
        git(["apply", "--cached", "--reverse", "-"], result.change.patches[0]!.patch);
        expect(await repo.tree()).toBe(left);
        const last = await change(left, result.mods, "remove", two);
        git(["read-tree", left]);
        git(["apply", "--cached", "--reverse", "-"], last.change.patches[0]!.patch);
        expect(await repo.tree()).toBe(base);
      }
      const update = change(together, receipts, "update", old);
      if (direct) await expect(update).resolves.toBeDefined();
      else {
        // If the sibling cannot be separated, an automatic retry could overwrite its edits.
        await expect(update).rejects.toMatchObject({
          _tag: "ReviewedConflict",
          modId: first,
          message: "These changes cannot be separated safely.",
          unclearPlace: true,
        });
      }
    }
  },
);
