import * as Electron from "electron";
import { createAppTab } from "./AppTab.ts";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { isolatedView } from "./LocalTab.ts";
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
  return createAppTab({
    id: "opendaw",
    name: "openDAW",
    url: openDawOrigin + "/",
    createView(signal) {
      const session = Electron.session.fromPath(root);
      const tab = isolatedView(openDawNavigation, openDawRequest, undefined, { session, download });
      const ready = Promise.all([
        tab.ready,
        session.clearCache(),
        session.clearStorageData({ storages: ["serviceworkers", "cachestorage"] }),
        activeDist(),
      ]).then(([, , , edition]) => {
        signal.throwIfAborted();
        if (!edition?.verifyAsset) throw new Error("Rebuild openDAW before opening the studio.");
        if (session.protocol.isProtocolHandled?.("https")) session.protocol.unhandle("https");
        session.protocol.handle("https", (request) =>
          serveOpenDaw(request, edition).catch(() => new Response(null, { status: 500 })),
        );
        signal.addEventListener("abort", () => session.protocol.unhandle("https"), { once: true });
      });
      return { ...tab, ready };
    },
  });
}
