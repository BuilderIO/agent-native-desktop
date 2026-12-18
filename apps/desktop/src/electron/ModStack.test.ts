// @effect-diagnostics nodeBuiltinImport:off -- Exercise Git against disposable package preimages without network access.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const root = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods");

// Reconstruct only the old lines each patch actually depends on. Unique filler
// keeps unrelated hunks apart without downloading any upstream checkouts.
function preimages(patches: string[]) {
  const files = new Map<string, string[]>();
  for (const patch of patches) {
    for (const diff of patch.split(/^diff --git /m).slice(1)) {
      const file = diff.split(" b/")[0]!.slice(2);
      if (diff.includes("\n--- /dev/null\n")) continue;
      const lines = files.get(file) ?? [];
      files.set(file, lines);
      for (const hunk of diff.split(/^@@ -/m).slice(1)) {
        const [header, ...body] = hunk.split("\n");
        let at = Number.parseInt(header!, 10) - 1;
        const old = body
          .slice(0, -1)
          .filter((line) => line === "" || line.startsWith(" ") || line.startsWith("-"))
          .map((line) => line.slice(1));
        // Patches can carry stale line numbers. Git locates the context by content.
        while (old.some((line, i) => lines[at + i] !== undefined && lines[at + i] !== line)) at++;
        for (const line of old) lines[at++] = line;
      }
    }
  }
  return files;
}

const locales = [
  "de-DE",
  "en",
  "es-ES",
  "fr-FR",
  "ja-JP",
  "ko-KR",
  "pt-BR",
  "ru-RU",
  "sv-SE",
  "zh-CN",
];
const known: Record<string, string[]> = {
  excalidraw: [
    ...[
      "agent-mentions excalidraw-highlight-words",
      "agent-mentions excalidraw-slides",
      "highlight-words excalidraw-slides",
    ].flatMap((pair) =>
      locales.map((lang) => `excalidraw-${pair} packages/excalidraw/locales/${lang}.json`),
    ),
    "excalidraw-code excalidraw-highlight-words packages/excalidraw/components/App.tsx",
    "excalidraw-code excalidraw-insert-equation packages/excalidraw/components/Actions.tsx",
    "excalidraw-insert-equation excalidraw-slides packages/excalidraw/types.ts",
  ],
  openpencil: [
    "openpencil-remap-fonts openpencil-stress-test-text src/app/shell/menu/schema/text.ts",
  ],
  openslide: ["player.tsx", "present/control-bar.tsx", "../routes/presenter.tsx"].map(
    (file) =>
      "openslide-loop-slides openslide-skip-slides " +
      NodePath.posix.join("packages/core/src/app/components", file),
  ),
  squoosh: [
    "squoosh-choose-background squoosh-presets src/client/lazy-app/Compress/Options/style.css",
  ],
  figcraft: [
    "figcraft-simulate-colorblindness figcraft-stress-test-text crates/engine/src/cmd/view.rs",
  ],
};
it.each([
  "excalidraw",
  "univer",
  "openpencil",
  "openslide",
  "squoosh",
  "figcraft",
  "pdfcraft",
  "notecraft",
  "mailcraft",
  "materialcraft",
  "effectcraft",
  "solidcraft",
  "texturecraft",
  "mailspring",
])("stacks every packaged %s pair against shared source", (app) => {
  using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "mod-pairs-"));
  const cwd = temp.path;
  const git = (args: string[], input?: string) =>
    NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      input,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    });
  const dir = NodePath.join(root, app);
  const mods = NodeFS.globSync("*/changes.patch", { cwd: dir })
    .sort()
    .map((path) => ({
      name: NodePath.dirname(path),
      patch: NodeFS.readFileSync(NodePath.join(dir, path), "utf8"),
    }));
  expect(mods.length).toBeGreaterThan(1);
  git(["init", "-q"]);
  for (const [file, lines] of preimages(mods.map((m) => m.patch))) {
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
