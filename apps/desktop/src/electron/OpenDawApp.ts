import type * as Electron from "electron";
import { createIsolatedEditorTab } from "./IsolatedEditorTab.ts";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import {
  openDawExport,
  openDawNavigation,
  openDawOrigin,
  openDawRequest,
  serveOpenDaw,
} from "./OpenDawSource.ts";

interface OpenDawOptions {
  readonly root: string;
  readonly activeDist: () => Promise<EditorActiveDist | undefined>;
}

function download(event: Electron.Event, item: Electron.DownloadItem) {
  if (!openDawExport(item.getURL(), item.getFilename())) event.preventDefault();
}

export function createOpenDaw({ root, activeDist }: OpenDawOptions) {
  return createIsolatedEditorTab({
    id: "opendaw",
    name: "openDAW",
    root,
    activeDist,
    origin: openDawOrigin,
    navigate: openDawNavigation,
    request: openDawRequest,
    download,
    serve: serveOpenDaw,
  });
}
