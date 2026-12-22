// oxlint-disable effecttsgo/node-builtin-import -- Paths for the isolated Electron profile and media directory.
import * as NodePath from "node:path";
import type * as Electron from "electron";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { createIsolatedEditorTab } from "./IsolatedEditorTab.ts";
import { createPireelMedia } from "./PireelMedia.ts";
import {
  pireelExport,
  pireelNavigation,
  pireelOrigin,
  pireelRequest,
  servePireel,
} from "./PireelSource.ts";

function download(event: Electron.Event, item: Electron.DownloadItem) {
  if (!pireelExport(item.getURL(), item.getFilename())) event.preventDefault();
}

export function createPireel(
  root: string,
  activeDist: () => Promise<EditorActiveDist | undefined>,
) {
  const media = createPireelMedia(NodePath.join(root, "media"));
  return createIsolatedEditorTab({
    id: "pireel",
    name: "Pireel",
    root: NodePath.join(root, "profile"),
    activeDist,
    origin: pireelOrigin,
    navigate: pireelNavigation,
    request: pireelRequest,
    download,
    serve: (request, edition) => servePireel(request, edition, media),
  });
}
