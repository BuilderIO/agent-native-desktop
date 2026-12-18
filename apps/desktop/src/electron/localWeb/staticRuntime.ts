// @effect-diagnostics nodeBuiltinImport:off -- The static editor shares Desktop's verified downloads, private app profiles and loopback gateway.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import { bindAppGateway } from "../AppGateway.ts";
import { createAppTab } from "../AppTab.ts";
import { loadLocalGuest } from "../GuestRecovery.ts";
import { readEditionFile } from "../LauncherPackages.ts";
import { createLocalWebModStore, directory } from "../LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "../LocalWebGateway.ts";
import { downloadPinned, verifyTool } from "../T3BuildTools.ts";
import { importDrawDB } from "./drawdbStorage.ts";
import { mods as drawdb, updateDrawMods } from "./drawdbMods.ts";
import { mods as mermaid } from "./mermaidMods.ts";
import { mods as stackedit } from "./stackeditMods.ts";
import { connectEditor, type StaticEditor } from "./staticEditors.ts";

const catalogs = { drawdb, stackedit, mermaid };
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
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
  // @effect-diagnostics-next-line globalFetch:off -- Public registry discovery never uses the user's browser session.
  const response = await fetch(auth + "&scope=repository:" + editor.repo + ":pull", {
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
) {
  // Do not let an upstream service worker replay a page from an earlier mod selection.
  if (path === "/sw.js" || path === "/service-worker.js") return;
  const page =
    path === "/" || path === editor.path || (editor.id === "drawdb" && path.startsWith("/editor/"));
  const name = page ? editor.page : decodeURIComponent(path.slice(1));
  if (!page && name.endsWith(".html")) return;
  const bytes = await readEditionFile(root, name);
  if (!bytes) return;
  const type = Option.getOrElse(Mime.getType(name), () => "application/octet-stream");
  if ((enabled || editor.id === "drawdb") && name === editor.bundle)
    return { type, data: Buffer.from(connectEditor(editor, Buffer.from(bytes).toString("utf8"))) };
  return { type, data: bytes };
}

export function createStaticEditor(editor: StaticEditor, base: string) {
  const store = createLocalWebModStore(base, async () => catalogs[editor.id]);
  let refresh: (() => Promise<void>) | undefined;
  const tab = createAppTab({
    id: editor.id,
    name: editor.name,
    async start(signal) {
      const installed = await installStaticEditor(editor, base, signal);
      const root = await directory(base);
      const storage = await directory(NodePath.join(root, "web"));
      const runtime = NodePath.join(root, "runtime");
      const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".site-"));
      let active = await store.enabled();
      const token = NodeCrypto.randomBytes(32).toString("base64url");
      const closed = Promise.withResolvers<void>();
      let close: (() => Promise<void>) | undefined;
      async function stop() {
        refresh = undefined;
        await close?.();
        closed.resolve();
        await NodeFSP.rm(stage, { recursive: true, force: true });
      }
      try {
        await exec(
          "/usr/bin/tar",
          ["-xf", NodePath.join(runtime, editor.sha256), "-C", stage, editor.root],
          { env: { PATH: "/usr/bin:/bin" }, signal, timeout: 60_000 },
        );
        const folder = NodePath.join(stage, editor.root);
        const gateway = await bindAppGateway(root, (port) =>
          startLocalWebGateway({
            port,
            token,
            mods: () => active,
            staticFile: (path) => editorFile(editor, folder, path, active.length > 0),
          }),
        );
        close = gateway.close;
        signal.throwIfAborted();
        return {
          origin: gateway.origin,
          url: gateway.origin + editor.path,
          version: installed,
          exited: closed.promise,
          stop,
          async onLoaded(contents: Electron.WebContents) {
            if (editor.id !== "drawdb") return;
            if (await importDrawDB(root, contents)) {
              await loadLocalGuest(contents, gateway.origin + editor.path, { signal });
            }
            refresh = async () => {
              const next = await store.enabled();
              if (contents.isDestroyed() || new URL(contents.getURL()).origin !== gateway.origin)
                return;
              if (next.length === active.length && next.every((mod, i) => mod === active[i]))
                return;
              await contents.executeJavaScript(updateDrawMods(next));
              active = next;
            };
            await refresh();
          },
          guest: {
            storage,
            headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
            blobUrls: true,
            exportExtensions: {
              drawdb: ["sql", "json", "dbml", "md", "png", "jpg", "jpeg"],
              stackedit: ["md", "html", "txt", "json"],
              mermaid: ["mmd", "svg", "png"],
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
    async setMod(id: string, enabled: boolean) {
      await store.setMod(id, enabled);
      await refresh?.();
    },
  };
}
