// oxlint-disable effecttsgo/node-builtin-import -- The static editor shares Desktop's verified downloads, private app profiles and loopback gateway.
import { fetchStoreDownload } from "../StoreDownload.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import { bindAppGateway } from "../AppGateway.ts";
import { createAppTab } from "../AppTab.ts";
import { drawDBExportExtensions } from "../LocalTab.ts";
import { loadLocalGuest } from "../GuestRecovery.ts";
import { readEditionFile } from "../LauncherPackages.ts";
import type { LocalWebMod } from "../LocalWebManifest.ts";
import { createLocalWebModStore, directory } from "../LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "../LocalWebGateway.ts";
import { downloadPinned, extractPinnedArchive, verifyTool } from "../T3BuildTools.ts";
import { trackedAssets } from "./liveMods.ts";
import { importDrawDB } from "./drawdbStorage.ts";
import {
  mods as drawdb,
  updateDrawMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/drawdbMods.ts";
import { mods as mermaid } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/mermaidMods.ts";
import { mods as stackedit } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/stackeditMods.ts";
import { connectEditor, mermaidDownloads, type StaticEditor } from "./staticEditors.ts";

const catalogs: Readonly<Record<StaticEditor["id"], readonly LocalWebMod[]>> = {
  drawdb,
  stackedit,
  mermaid,
  chartdb: [],
  mazanoke: [],
};
const version = (editor: StaticEditor) => editor.sha256.slice(0, 12);

// Only the upstream image's static build layer is needed. Never pull an image tag, run a
// container or execute downloaded setup scripts. Public registries issue anonymous pull tokens.
export async function installStaticEditor(
  editor: StaticEditor,
  base: string,
  signal: AbortSignal,
  beforePublish?: () => void,
) {
  const root = await directory(base);
  const runtime = await directory(NodePath.join(root, "runtime"));
  const file = NodePath.join(runtime, editor.sha256);
  try {
    await verifyTool(file, editor.sha256, signal);
    return version(editor);
  } catch {
    signal.throwIfAborted();
  }
  const docker = editor.id === "stackedit";
  const registry = docker ? "https://registry-1.docker.io" : "https://ghcr.io";
  const auth = docker
    ? "https://auth.docker.io/token?service=registry.docker.io"
    : "https://ghcr.io/token?service=ghcr.io";
  const limited = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  const response = await fetchStoreDownload(auth + "&scope=repository:" + editor.repo + ":pull", {
    credentials: "omit",
    signal: limited,
  });
  const data: unknown = response.ok ? await response.json() : null;
  if (!data || typeof data !== "object" || !("token" in data) || typeof data.token !== "string")
    throw new Error("Could not download " + editor.name + ".");
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".download-"));
  try {
    const pending = NodePath.join(stage, "archive");
    await downloadPinned(
      {
        title: editor.name,
        url: registry + "/v2/" + editor.repo + "/blobs/sha256:" + editor.sha256,
        bytes: editor.bytes,
        hash: editor.sha256,
      },
      pending,
      limited,
      { Authorization: "Bearer " + data.token },
    );
    signal.throwIfAborted();
    beforePublish?.();
    await NodeFSP.rename(pending, file);
    return version(editor);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

export async function editorFile(
  editor: StaticEditor,
  root: string,
  path: string,
  enabled: boolean,
  drawDBAssets = NodePath.join(import.meta.dirname, "drawdb"),
) {
  // Do not let an upstream service worker replay a page from an earlier mod selection.
  if (path === "/sw.js" || path === "/service-worker.js") return;
  if (editor.id === "chartdb" && path === "/config.js") {
    return {
      type: "text/javascript; charset=utf-8",
      data: Buffer.from(
        'window.env = { HIDE_CHARTDB_CLOUD: "true", DISABLE_ANALYTICS: "true" };\n',
      ),
    };
  }
  const page =
    path === "/" ||
    path === editor.path ||
    (editor.id === "drawdb" && path.startsWith("/editor/")) ||
    (editor.id === "chartdb" &&
      (path === "/examples" ||
        path === "/templates" ||
        path.startsWith("/templates/") ||
        path.startsWith("/diagrams/")));
  const name = page ? editor.page : decodeURIComponent(path.slice(1));
  if (!page && name.endsWith(".html")) return;
  const bytes =
    editor.id === "drawdb" && name.startsWith("drawdb/")
      ? await readEditionFile(drawDBAssets, name.slice("drawdb/".length))
      : await readEditionFile(root, name);
  if (!bytes) return;
  const type = Option.getOrElse(Mime.getType(name), () => "application/octet-stream");
  if (page && editor.id === "drawdb") {
    const html = Buffer.from(bytes)
      .toString("utf8")
      .replace(
        "https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.1/font/bootstrap-icons.css",
        "/drawdb/bootstrap-icons/font/bootstrap-icons.css",
      )
      .replace(
        "https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css",
        "/drawdb/@fortawesome/fontawesome-free/css/all.min.css",
      );
    return { type, data: Buffer.from(html) };
  }
  if (
    editor.hooks.length > 0 &&
    (enabled || editor.id === "drawdb" || editor.id === "stackedit") &&
    name === editor.bundle
  )
    return {
      type,
      data: Buffer.from(connectEditor(editor, Buffer.from(bytes).toString("utf8"), enabled)),
    };
  return { type, data: bytes };
}

export function createStaticEditor(editor: StaticEditor, base: string) {
  const store = createLocalWebModStore(base, async () => catalogs[editor.id]);
  const tab = createAppTab({
    id: editor.id,
    name: editor.name,
    async start(signal) {
      const installed = await installStaticEditor(editor, base, signal);
      const root = await directory(base);
      const storage = await directory(NodePath.join(root, "web"));
      const runtime = NodePath.join(root, "runtime");
      const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".site-"));
      const active = await store.enabled();
      const assets = editor.id === "drawdb" ? [] : trackedAssets(active);
      const token = NodeCrypto.randomBytes(32).toString("base64url");
      const closed = Promise.withResolvers<void>();
      let close: (() => Promise<void>) | undefined;
      async function stop() {
        await close?.();
        closed.resolve();
        await NodeFSP.rm(stage, { recursive: true, force: true });
      }
      try {
        await extractPinnedArchive(
          NodePath.join(runtime, editor.sha256),
          stage,
          [editor.root],
          signal,
        );
        const folder = NodePath.join(stage, editor.root);
        const gateway = await bindAppGateway(root, (port) =>
          startLocalWebGateway({
            port,
            token,
            mods: () => assets,
            staticFile: (path) => editorFile(editor, folder, path, active.length > 0),
          }),
        );
        close = gateway.close;
        const loaded = store.live.open(
          signal,
          gateway.origin,
          active,
          editor.id === "drawdb" ? { enabled: store.enabled, script: updateDrawMods } : undefined,
        );
        signal.throwIfAborted();
        return {
          origin: gateway.origin,
          url: gateway.origin + editor.path,
          version: installed,
          exited: closed.promise,
          stop,
          async onLoaded(contents: Electron.WebContents) {
            if (editor.id === "drawdb" && (await importDrawDB(root, contents))) {
              await loadLocalGuest(contents, gateway.origin + editor.path, { signal });
            }
            await loaded(contents);
          },
          guest: {
            storage,
            headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
            blobUrls: true,
            ...{
              drawdb: { exportExtensions: drawDBExportExtensions },
              stackedit: { exportExtensions: ["md", "html", "txt", "json"] },
              mermaid: mermaidDownloads,
              chartdb: { exportExtensions: ["sql", "dbml", "json", "png", "svg"] },
              mazanoke: { exportExtensions: ["jpg", "jpeg", "png", "webp", "ico", "zip"] },
            }[editor.id],
          },
        };
      } catch (error) {
        await stop();
        throw error;
      }
    },
    async remove() {
      await NodeFSP.rm(NodePath.join(base, "runtime"), { recursive: true, force: true });
      await NodeFSP.rm(NodePath.join(base, "mods.json"), { force: true });
    },
  });
  return {
    tab,
    mods: store.mods,
    setMod: store.setMod,
  };
}
