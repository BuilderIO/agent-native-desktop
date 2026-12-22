// oxlint-disable effecttsgo/node-builtin-import -- The experimental stdio connector serves local Kept editor assets.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createConsentStore, type HostId } from "./consentStore.ts";
import { readEditorEdition } from "./editorEdition.ts";
import { renderFigcraftView } from "./figcraftView.ts";

const viewPrefix = "ui://agent-native/figcraft/";
const wasmPrefix = "agent-native://figcraft-wasm/";
const editionPattern = /^edition-[a-zA-Z0-9]{6}$/;
// Leave room for JSON and base64 under the MCP TypeScript SDK's default 10 MiB stdio limit.
const chunkSize = 1536 * 1024;
const maxWasm = 96 * 1024 * 1024;

async function withAsset<T>(
  root: string,
  file: string,
  limit: number,
  read: (handle: NodeFSP.FileHandle, size: number) => Promise<T>,
) {
  const name = NodePath.join(root, file);
  if ((await NodeFSP.realpath(name)) !== name) throw new Error("Unexpected asset path");
  const handle = await NodeFSP.open(
    name,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit) {
      throw new Error("Unsupported FigCraft asset");
    }
    return await read(handle, stat.size);
  } finally {
    await handle.close();
  }
}

async function readAsset(
  dir: string,
  editionId: string,
  part: number | undefined,
  signal?: AbortSignal,
) {
  const text = (file: string, max: number) =>
    withAsset(dir, file, max, (handle) => handle.readFile({ encoding: "utf8", signal }));
  const index = await text("index.html", 32 * 1024);
  const wasm = /module_or_path: '\.\/(figcraft-web-[a-f0-9]{16}_bg\.wasm)'/.exec(index)?.[1];
  if (!wasm) return null;
  const prefix = wasmPrefix + editionId + "/";
  return withAsset(dir, wasm, maxWasm, async (handle, size) => {
    if (part !== undefined) {
      const offset = part * chunkSize;
      if (offset >= size) return null;
      const buffer = Buffer.alloc(Math.min(chunkSize, size - offset));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead !== buffer.length) return null;
      return {
        uri: prefix + part,
        mimeType: "application/octet-stream",
        blob: buffer.toString("base64"),
      };
    }

    // Only Trunk's single-module FigCraft build is supported. Never forward the edition HTML,
    // preload links, arbitrary import paths, agent-native.js, or the desktop control attribute.
    const js = /import init, \* as bindings from '\.\/(figcraft-web-[a-f0-9]{16}\.js)'/.exec(
      index,
    )?.[1];
    if (!js) return null;
    const bindings = await text(js, 512 * 1024);
    const dependency =
      /^import \{ [\w, ]+ \} from '\.\/(snippets\/eframe-[a-f0-9]{16}\/inline0\.js)';/.exec(
        bindings,
      );
    if (!dependency || !bindings.includes("export { initSync, __wbg_init as default };"))
      return null;
    const snippet = await text(dependency[1]!, 16 * 1024);
    const module = snippet + "\n" + bindings.slice(dependency[0].length);
    return {
      ...resource(editionId),
      text: renderFigcraftView({ editionId, prefix, size, chunkSize, module }),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [] } } },
    };
  });
}

function resource(editionId: string) {
  if (!editionPattern.test(editionId)) throw new Error("Expected a Kept FigCraft edition");
  return { uri: viewPrefix + editionId, name: "FigCraft", mimeType: "text/html;profile=mcp-app" };
}

export function createFigcraftMcpApp(options: {
  readonly launcherRoot: string;
  readonly consentFilePath: string;
  readonly hostId: HostId;
}) {
  const consent = createConsentStore(options.consentFilePath);
  async function allowed() {
    const grants = await consent.list(options.hostId);
    return grants.some(
      ({ hostId, appId, scopes }) =>
        hostId === options.hostId &&
        appId === "figcraft" &&
        Array.isArray(scopes) &&
        scopes.includes("read") &&
        scopes.includes("embed"),
    );
  }

  async function readResource(uri: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const view = uri.startsWith(viewPrefix);
    const match = /^agent-native:\/\/figcraft-wasm\/(edition-[a-zA-Z0-9]{6})\/(0|[1-9]\d?)$/.exec(
      uri,
    );
    const editionId = view ? uri.slice(viewPrefix.length) : match?.[1];
    if (!editionId || !editionPattern.test(editionId)) return null;
    try {
      if (!(await allowed())) return null;
      const root = await NodeFSP.realpath(options.launcherRoot);
      const current = async () => {
        const state = NodePath.join(root, "editor-source", "figcraft", "editions.json");
        if ((await NodeFSP.realpath(state)) !== state) return false;
        const installed = await withAsset(
          root,
          "figcraft/installed.json",
          64 * 1024,
          async (file) => {
            const manifest: { version?: unknown } = JSON.parse(await file.readFile("utf8"));
            return typeof manifest.version === "string" && !!manifest.version.trim();
          },
        );
        if (!installed) return false;
        const edition = await readEditorEdition(root, "figcraft");
        // The view packages the Rust application only. A modified HTML shell would be lost.
        return (
          edition.kind === "saved" &&
          edition.editionId === editionId &&
          !edition.changedFilesTruncated &&
          edition.changedFiles.length > 0 &&
          edition.changedFiles.every((file) => file.path.endsWith(".rs"))
        );
      };
      if (!(await current())) return null;
      signal?.throwIfAborted();
      const dir = NodePath.join(root, "editor-source", "figcraft", editionId, "dist");
      const asset = await readAsset(dir, editionId, view ? undefined : Number(match?.[2]), signal);
      if (!asset || !(await current()) || !(await allowed())) return null;
      signal?.throwIfAborted();
      return { contents: [asset] };
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }
  return { resource, readResource };
}
