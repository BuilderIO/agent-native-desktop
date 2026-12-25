import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { graphvizMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/graphvizMods.ts";

const commit = "ecaf161aade6111e60f49abf03a5442a6f6beec5";
const folder = `GraphvizOnline-${commit}`;

const release = {
  url: `https://codeload.github.com/dreampuf/GraphvizOnline/tar.gz/${commit}`,
  bytes: 2_465_725,
  sha256: "2d22fc4c91611566e49dd3397d1279616d26641a2dda4397f300503bd14897a3",
  extract: [folder],
  entry: `${folder}/index.html`,
  entrySha256: "e28c1770de96de0acf5389dda946624d76c5e353f3541dd18536edd7776fd2ac",
} as const;

export const graphviz: LocalWebManifest = {
  id: "graphviz",
  name: "Graphviz Online",
  version: "2026.12.18",
  repo: "https://github.com/dreampuf/GraphvizOnline",
  license: "MIT",
  release: {
    arm64: release,
    x64: release,
  },
  staticSite: {
    root: folder,
  },
  run: {
    args: () => [],
    ready: "/index.html",
    startPath: () => "/index.html",
  },
  guest: {
    blobUrls: true,
    imageDataExtensions: ["png", "svg"],
  },
  mods: graphvizMods,
  promptHint:
    "Graphviz Online renders DOT source from Ace editor (#editor) into an SVG inside #review with g.node and g.edge elements carrying node/edge IDs in <title>.",
};
