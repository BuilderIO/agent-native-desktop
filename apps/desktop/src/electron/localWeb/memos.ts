// @effect-diagnostics nodeBuiltinImport:off -- Builds paths inside the app's private profile folder.
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { memoAction } from "./memosMods.ts";

const version = "26.11.3";
const base = `https://github.com/usememos/memos/releases/download/${version}`;

export const memos: LocalWebManifest = {
  id: "memos",
  name: "Memos",
  version,
  repo: "https://github.com/usememos/memos",
  license: "MIT",
  release: {
    arm64: {
      url: `${base}/memos_${version}_darwin_arm64.tar.gz`,
      bytes: 25_127_782,
      sha256: "bfb9a69d71b109bac9d5f4f5240dfe3610ddf35fff02f8fdcceceb0ddaf4d458",
      extract: ["memos"],
      entry: "memos",
      entrySha256: "246cbf522c7fd6d4c33d34c33e91f911a94ef051b9e6c6f3ec1490a507d71fc1",
    },
    x64: {
      url: `${base}/memos_${version}_darwin_amd64.tar.gz`,
      bytes: 26_566_004,
      sha256: "086612418537586ee8cecab1f3c162a4c2d6c889b5b9fbfbc0ab780a060fb53d",
      extract: ["memos"],
      entry: "memos",
      entrySha256: "b24e9a4efeaf66dfc01dadd6ca53190e741deb3d6414f1019e7a980441a11f04",
    },
  },
  run: {
    // Memos listens on the private socket only and keeps every note in one SQLite file under data/.
    // Its configuration folder is private and never applied, so no global setting is read.
    args: ({ socket, profile }) => [
      "--unix-sock",
      socket,
      "--data",
      NodePath.join(profile, "data"),
      "--driver",
      "sqlite",
      "--config-dir",
      NodePath.join(profile, "config"),
      "--config-apply",
      "off",
      "--trusted-proxies",
      "none",
      "--log-level",
      "error",
    ],
    folders: ["data", "config"],
    ready: "/healthz",
  },
  mods: [
    memoAction(
      "carry-unfinished",
      "Carry unfinished",
      "Start a linked draft with only the unchecked tasks from a memo.",
    ),
    memoAction(
      "split-headings",
      "Split headings",
      "Review and create a linked memo for each Markdown heading.",
    ),
  ],
  assistant: {
    actions: [
      { id: "summarize", label: "Summarize with assistant" },
      { id: "action-items", label: "Find action items with assistant" },
    ],
  },
  promptHint:
    "Memos is a note app. Notes are cards in a feed with a composer on top and a sidebar of search, tags and filters. Class names change between releases, so prefer tags, roles, aria labels and attributes. Notes are Markdown text and tags start with #.",
};
