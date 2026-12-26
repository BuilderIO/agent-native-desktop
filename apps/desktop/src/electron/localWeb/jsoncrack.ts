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

export const jsoncrack: LocalWebManifest = {
  id: "jsoncrack",
  name: "JSON Crack",
  version: "5.0.0",
  repo: "https://github.com/AykutSarac/jsoncrack.com",
  license: "Apache-2.0",
  release: {
    arm64: release,
    x64: release,
  },
  staticSite: {
    root: "site",
    build: {
      sourceRoot: sourceFolder,
      prereqFilters: ["jsoncrack-react"],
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
    allowedReadOrigins: ["https://unpkg.com"],
  },
  mods: jsoncrackMods,
  promptHint:
    "JSON Crack is a JSON visualizer with a Monaco editor on the left and a graph/tree viewer on the right. Tools live in the top toolbar dropdown menu.",
};
