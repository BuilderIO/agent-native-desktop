// oxlint-disable effecttsgo/node-builtin-import -- Prepare the pinned static site inside its isolated install folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { jsoncrackMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/jsoncrackMods.ts";

const commit = "bf642ceb1a49fdf87a800c1c86c181b61f1d6499";
const sourceFolder = `jsoncrack.com-${commit}`;

const release = {
  url: `https://codeload.github.com/AykutSarac/jsoncrack.com/tar.gz/${commit}`,
  bytes: 1_728_402,
  sha256: "3d31c971954b6dd5b84fb2944fe4d7fce1f213b47bfc00843a78d94231ddc0c4",
  extract: [sourceFolder],
  entry: "site/editor.html",
  entrySha256: "",
} as const;

// The pinned @monaco-editor/react peer is installed by pnpm before Next
// exports the site. Keep AMD chunks and worker paths relative to the loader.
async function prepareEditor(source: string) {
  const app = NodePath.join(source, "apps/www");
  const react = NodeModule.createRequire(NodePath.join(app, "package.json")).resolve(
    "@monaco-editor/react",
  );
  const manifest = NodeModule.createRequire(react).resolve("monaco-editor/package.json");
  const root = NodePath.dirname(await NodeFSP.realpath(manifest));
  if (!root.startsWith((await NodeFSP.realpath(source)) + NodePath.sep))
    throw new Error("Expected Monaco in the pinned JSON Crack workspace.");
  const editor = NodePath.join(app, "src/features/editor/TextEditor.tsx");
  const original = await NodeFSP.readFile(editor, "utf8");
  const url = "https://unpkg.com/monaco-editor@0.55.1/min/vs";
  if (!original.includes(url)) throw new Error("Unexpected JSON Crack editor source.");
  for (const name of ["LICENSE", "ThirdPartyNotices.txt", "min/vs"]) {
    await NodeFSP.cp(NodePath.join(root, name), NodePath.join(app, "public/monaco", name), {
      recursive: true,
    });
  }
  await NodeFSP.writeFile(editor, original.replaceAll(url, "/monaco/min/vs"));
}

export const jsoncrack: LocalWebManifest = {
  id: "jsoncrack",
  name: "JSON Crack",
  version: "5.0.0-local.1",
  repo: "https://github.com/AykutSarac/jsoncrack.com",
  license: "Apache-2.0",
  release: {
    arm64: release,
    x64: release,
  },
  staticSite: {
    root: "site",
    previous: { version: "5.0.0", allowedReadOrigins: ["https://unpkg.com"] },
    build: {
      sourceRoot: sourceFolder,
      prereqFilters: ["jsoncrack-react"],
      prepare: prepareEditor,
      buildFilter: "www",
      outputDir: "apps/www/out",
      env: { NEXT_PUBLIC_DISABLE_EXTERNAL_MODE: "true" },
    },
  },
  run: {
    args: () => [],
    ready: "/editor.html",
    startPath: () => "/editor.html",
  },
  guest: {
    blobUrls: true,
    downloadFilenames: ["jsoncrack.json", "jsoncrack.yaml", "jsoncrack.xml", "jsoncrack.csv"],
    imageDataExtensions: ["png", "jpeg", "svg"],
  },
  mods: jsoncrackMods,
  promptHint:
    "JSON Crack is a JSON visualizer with a Monaco editor on the left and a graph/tree viewer on the right. Tools live in the top toolbar dropdown menu.",
};
