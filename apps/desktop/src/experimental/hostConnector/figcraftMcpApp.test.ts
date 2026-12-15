// @effect-diagnostics nodeBuiltinImport:off -- Temporary local edition and consent store.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createFigcraftMcpApp } from "./figcraftMcpApp.ts";

const id = "edition-ABC123";
const js = "figcraft-web-0123456789abcdef.js";
const wasm = "figcraft-web-0123456789abcdef_bg.wasm";
const snippet = "snippets/eframe-0123456789abcdef/inline0.js";
const binary = Buffer.alloc(2 * 1024 * 1024, 17);
binary[binary.length - 1] = 42;

async function fixture(root: string) {
  const consentFilePath = NodePath.join(root, "consent.json");
  const grant = (appId: string, scopes: string[], hostId = "agent-native") =>
    NodeFSP.writeFile(
      consentFilePath,
      JSON.stringify({
        version: 1,
        grants: [{ hostId, appId, scopes, grantedAt: 1, expiresAt: null }],
      }),
    );
  const app = createFigcraftMcpApp({ launcherRoot: root, consentFilePath, hostId: "agent-native" });
  const dir = NodePath.join(root, "editor-source", "figcraft");
  const dist = NodePath.join(dir, id, "dist");
  await NodeFSP.mkdir(NodePath.join(dist, NodePath.dirname(snippet)), { recursive: true });
  const files: Record<string, string | Buffer> = {
    "index.html": `<script>neverForward()</script><script type="module">
      import init, * as bindings from './${js}';
      await init({ module_or_path: './${wasm}' });
    </script>`,
    [js]: `import { read } from './${snippet}';\nexport { initSync, __wbg_init as default };`,
    [snippet]: 'export function read() { return "</script><script>early()</script>" }',
    [wasm]: binary,
  };
  await NodeFSP.mkdir(NodePath.join(root, "figcraft"));
  await NodeFSP.writeFile(
    NodePath.join(root, "figcraft", "installed.json"),
    JSON.stringify({ version: "1" }),
  );
  const patch =
    "diff --git a/crates/ui/src/toolbar.rs b/crates/ui/src/toolbar.rs\n@@ -1 +1 @@\n-old\n+new\n";
  await NodeFSP.writeFile(NodePath.join(dir, id, "changes.patch"), patch);
  const hash = NodeCrypto.createHash("sha256")
    .update("changes.patch")
    .update("\0")
    .update(NodeCrypto.hash("sha256", patch));
  for (const file of Object.keys(files).sort((a, b) => a.localeCompare(b))) {
    const bytes = files[file]!;
    await NodeFSP.writeFile(NodePath.join(dist, file), bytes);
    hash.update(NodePath.join("dist", file)).update("\0").update(NodeCrypto.hash("sha256", bytes));
  }
  const digest = hash.digest("hex");
  const saved = { id, digest, sourceDigest: digest };
  const select = (selected: string) =>
    NodeFSP.writeFile(
      NodePath.join(dir, "editions.json"),
      JSON.stringify({
        active: { id: "workspace", revision: "a".repeat(40), basePatchDigest: digest },
        saved: { ...saved, id: selected },
        previous: saved,
      }),
    );
  await select(id);
  return {
    grant,
    select,
    dist,
    read: app.readResource,
    uri: app.resource(id).uri,
    part: `agent-native://figcraft-wasm/${id}/`,
  };
}

it("requires this host's explicit read and embed grants on the view and every chunk", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "figcraft-view-"),
  );
  const { grant, read, uri, part } = await fixture(tmp.path);
  expect(await read(uri)).toBeNull();
  await grant("*", ["read", "embed"]);
  expect(await read(uri)).toBeNull();
  await grant("figcraft", ["read", "embed"], "claude-desktop");
  expect(await read(uri)).toBeNull();
  await grant("figcraft", ["read", "launch", "modify"]);
  expect(await read(part + "0")).toBeNull();
  await grant("figcraft", ["read", "embed"]);
  const view = (await read(uri))?.contents[0];
  if (!view || !("text" in view)) throw new Error("Missing view");
  expect(view.text).not.toContain("neverForward()");
  expect(view.text).not.toContain("</script><script>early()");
  const chunks = [];
  for (const suffix of ["0", "1"]) {
    const chunk = (await read(part + suffix))?.contents[0];
    if (!chunk || !("blob" in chunk)) throw new Error("Missing chunk");
    chunks.push(Buffer.from(chunk.blob, "base64"));
  }
  expect(Buffer.concat(chunks).equals(binary)).toBe(true);
  await expect(read(uri, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  await grant("figcraft", ["embed"]);
  expect(await read(part + "1")).toBeNull();
  await grant("figcraft", []);
  expect(await read(uri)).toBeNull();
});

it("refuses stale, malformed and out of range requests, links, tampering and fallback editions", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "figcraft-view-"),
  );
  const { grant, select, dist, read, uri, part } = await fixture(tmp.path);
  await grant("figcraft", ["read", "embed"]);
  for (const key of [
    uri + "/../index.html",
    uri.replace(id, "stock"),
    uri.replace(id, "edition-123456"),
    part + "-1",
    part + "00",
    part + "2",
    part + "0?x",
  ]) {
    expect(await read(key)).toBeNull();
  }
  await select("edition-123456");
  expect(await read(uri)).toBeNull();
  expect(await read(part + "0")).toBeNull();
  await select(id);
  const file = NodePath.join(dist, wasm);
  const alias = NodePath.join(tmp.path, "alias");
  await NodeFSP.link(file, alias);
  expect(await read(part + "0")).toBeNull();
  await NodeFSP.unlink(alias);
  expect(await read(uri)).not.toBeNull();
  await NodeFSP.appendFile(file, "changed");
  expect(await read(part + "0")).toBeNull();
});
