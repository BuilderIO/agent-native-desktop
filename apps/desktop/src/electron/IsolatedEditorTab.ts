import * as Electron from "electron";
import { createAppTab } from "./AppTab.ts";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { isolatedView } from "./LocalTab.ts";

export function createIsolatedEditorTab(options: {
  readonly id: "actual-budget" | "affine" | "opendaw" | "pireel";
  readonly name: string;
  readonly root: string;
  readonly origin: string;
  readonly activeDist: () => Promise<EditorActiveDist | undefined>;
  readonly navigate: (url: string) => boolean;
  readonly request: (url: URL, method: string) => boolean;
  readonly download: (event: Electron.Event, item: Electron.DownloadItem) => void;
  readonly serve: (request: Request, edition: EditorActiveDist) => Promise<Response>;
  readonly enableInputs?: (tab: ReturnType<typeof isolatedView>, signal: AbortSignal) => void;
}) {
  const { id, name, root, origin, activeDist, navigate, request: allow, download, serve } = options;
  return createAppTab({
    id,
    name,
    url: origin + "/",
    createView(signal) {
      const session = Electron.session.fromPath(root);
      const tab = isolatedView(navigate, allow, undefined, {
        session,
        download,
        savePicker: id === "opendaw" ? {} : undefined,
        stageDownloads: id === "pireel",
      });
      const ready = Promise.all([
        tab.ready,
        session.clearCache(),
        session.clearStorageData({ storages: ["serviceworkers", "cachestorage"] }),
        activeDist(),
      ]).then(([, , , edition]) => {
        signal.throwIfAborted();
        if (!edition?.verifyAsset) throw new Error(`Rebuild ${name} before opening the studio.`);
        if (id === "opendaw" && edition.unmodified && !edition.preview) {
          options.enableInputs?.(tab, signal);
        }
        if (session.protocol.isProtocolHandled?.("https")) session.protocol.unhandle("https");
        session.protocol.handle("https", (request) =>
          serve(request, edition).catch(() => new Response(null, { status: 500 })),
        );
        signal.addEventListener("abort", () => session.protocol.unhandle("https"), { once: true });
      });
      return { ...tab, ready };
    },
  });
}
