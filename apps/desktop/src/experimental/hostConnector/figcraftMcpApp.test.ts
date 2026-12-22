// oxlint-disable effecttsgo/node-builtin-import -- Temporary local edition and consent store.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { listenDesktop } from "./desktopSocket.ts";
import {
  createHostConnectorCore,
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
} from "./mcpAppsServer.ts";
import { createFigcraftMcpApp } from "./figcraftMcpApp.ts";
import { renderFigcraftView } from "./figcraftView.ts";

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

it("registers the saved view only on negotiated Desktop stdio and rechecks the active target on every read", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "view-registration-"),
  );
  const { uri, part } = await fixture(tmp.path);
  let active = id;
  const close = await listenDesktop(tmp.path, async () => ({
    status: "ok",
    editionId: active,
    verified: true,
    version: "1",
  }));
  const hostId = "claude-desktop";
  const appId = "figcraft";
  const make = (figcraftView: boolean) =>
    createHostConnectorCore({
      hostId,
      launcherRoot: tmp.path,
      consentFilePath: NodePath.join(tmp.path, "host-consent.json"),
      desktop: true,
      figcraftView,
      blenderSupported: false,
    });
  const core = make(true);
  const initialize = (ui: unknown, client = core) =>
    client.handleMessage({
      id: 1,
      method: "initialize",
      params: { capabilities: { extensions: { [MCP_APP_EXTENSION_ID]: ui } } },
    });
  const name = "open_figcraft_view";
  const list = async (client = core) => {
    const result = (await client.handleMessage({ id: 2, method: "tools/list" }))?.result as {
      tools: { name: string }[];
    };
    expect(result.tools.some((t) => t.name === "desktop_catalog")).toBe(true);
    return result.tools.find((t) => t.name === name);
  };
  const read = (uri: string) =>
    core.handleMessage({ id: 3, method: "resources/read", params: { uri } });
  const open = (expectedEditionId: string) =>
    core.handleMessage({
      id: 4,
      method: "tools/call",
      params: { name, arguments: { expectedEditionId } },
    });
  try {
    const supported = { mimeTypes: [MCP_APP_MIME_TYPE] };
    await core.consent.grant({ appId, hostId, scopes: ["read", "embed"] });
    const disabled = make(false);
    await initialize(supported, disabled);
    expect(await list(disabled)).toBeUndefined();
    for (const ui of [{}, { mimeTypes: ["text/html"] }, { ...supported, serverResources: false }]) {
      await initialize(ui);
      expect(await list()).toBeUndefined();
      expect(await open(id)).toMatchObject({
        result: { isError: true, structuredContent: { status: "unsupported_capability" } },
      });
      expect(await read(uri)).toHaveProperty("error");
    }
    await initialize(supported);
    expect(await list()).toMatchObject({ _meta: { ui: { resourceUri: uri } } });
    expect(await open("edition-stale1")).toMatchObject({ result: { isError: true } });
    expect(await open(id)).toMatchObject({
      result: { structuredContent: { appId, editionId: id } },
    });
    expect(await read(uri)).toMatchObject({
      result: { contents: [{ uri, mimeType: MCP_APP_MIME_TYPE }] },
    });
    expect(await read(part + "0")).toHaveProperty("result.contents.0.blob");
    active = "edition-other1";
    expect(await read(part + "1")).toHaveProperty("error");
    expect(await list()).toBeUndefined();
    active = id;
    await core.consent.grant({ appId, hostId, scopes: ["read"] });
    expect(await read(uri)).toHaveProperty("error");
    expect(await list()).toBeUndefined();
  } finally {
    await close();
  }
});

it("acknowledges parent teardown after a failed FigCraft load without restarting the view", async () => {
  const html = renderFigcraftView({
    editionId: id,
    prefix: "fixture:",
    size: 1,
    chunkSize: 1,
    module: "",
  });
  const script = html.split('<script type="module">')[1]!.split("</script>")[0]!;
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  const loading = { textContent: "" };
  let cleared = false;
  let receive!: (event: { source: unknown; data: unknown }) => void;
  const frame = {
    origin: "null",
    addEventListener: (_: string, handler: typeof receive) => {
      receive = handler;
    },
  };
  NodeVM.runInNewContext(script, {
    parent,
    self: frame,
    window: frame,
    setTimeout,
    clearTimeout,
    document: {
      getElementById: () => loading,
      body: {
        replaceChildren: () => {
          cleared = true;
        },
      },
    },
  });
  expect(sent).toMatchObject([{ method: "ui/initialize" }]);
  receive({
    source: parent,
    data: {
      jsonrpc: "2.0",
      id: (sent[0] as { id: string }).id,
      result: { protocolVersion: "2026-01-26", hostCapabilities: {} },
    },
  });
  await Promise.resolve();
  expect(loading.textContent).toContain("could not open");
  const data = { jsonrpc: "2.0", method: "ui/resource-teardown", id: 9 };
  receive({ source: frame, data });
  receive({ source: parent, data: { ...data, jsonrpc: "1.0" } });
  expect(cleared).toBe(false);
  expect(sent).toHaveLength(1);
  receive({ source: parent, data });
  expect(cleared).toBe(true);
  expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: 9, result: {} });
});

// What window.top.document does in a real browser: it throws across origins.
const otherOrigin = {
  get document(): object {
    throw new Error("cross-origin");
  },
};

function loadView(
  editionId: string,
  bytes: Buffer,
  host: {
    origin?: string;
    top?: { document: object };
    setTimeout?: (fn: () => void, ms: number) => unknown;
    clearTimeout?: (handle: unknown) => void;
  } = {},
) {
  const html = renderFigcraftView({
    editionId,
    prefix: "fixture:",
    size: bytes.length,
    chunkSize: 4,
    module: "",
  });
  const script = html.split('<script type="module">')[1]!.split("</script>")[0]!;
  const sent: { id: string; method?: string; result?: unknown; params?: { uri?: string } }[] = [];
  const parent = {
    postMessage: (message: { id?: string }) => {
      if (message.id !== undefined) sent.push(message as (typeof sent)[number]);
    },
  };
  const loading = { textContent: "Loading FigCraft…" };
  const frame = {
    origin: host.origin ?? "null",
    top: host.top ?? otherOrigin,
    figcraftBytes: undefined as Uint8Array | undefined,
    figcraftInit: undefined as ((ok: boolean) => void) | undefined,
    addEventListener: (_: string, handler: (event: unknown) => void) => {
      receive = handler;
    },
  };
  let receive!: (event: unknown) => void;
  let appended = 0;
  let cleared = false;
  let lastScript: { textContent?: string } | undefined;
  NodeVM.runInNewContext(script, {
    parent,
    self: frame,
    window: frame,
    setTimeout: host.setTimeout ?? setTimeout,
    clearTimeout: host.clearTimeout ?? clearTimeout,
    atob,
    WebAssembly: { compile: async () => ({}) },
    document: {
      getElementById: () => loading,
      createElement: () => ({}),
      body: {
        append: (element?: { textContent?: string }) => {
          lastScript = element;
          appended++;
        },
        replaceChildren: () => {
          cleared = true;
        },
      },
    },
  });
  const reply = (data: object) => receive({ source: parent, data: { jsonrpc: "2.0", ...data } });
  const flush = async () => {
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  };
  const until = async (count: number) => {
    for (let wait = 0; sent.length < count && wait < 100; wait++) await flush();
  };
  const initialize = async () => {
    reply({
      id: sent[0]!.id,
      result: { protocolVersion: "2026-01-26", hostCapabilities: { serverResources: {} } },
    });
    await flush();
  };
  const open = async () => {
    await initialize();
    reply({
      method: "ui/notifications/tool-result",
      params: { structuredContent: { appId: "figcraft", editionId } },
    });
    await until(2);
  };
  const chunk = (index: number) => ({
    contents: [
      {
        uri: "fixture:" + index,
        blob: bytes.subarray(index * 4, index * 4 + 4).toString("base64"),
      },
    ],
  });
  return {
    sent,
    loading,
    initialize,
    open,
    host: reply,
    frame,
    flush,
    until,
    chunk,
    appended: () => appended,
    cleared: () => cleared,
    lastScript: () => lastScript?.textContent ?? "",
    loaded: () => frame.figcraftBytes && Buffer.from(frame.figcraftBytes),
  };
}

it("ignores a late host reply that belongs to an earlier FigCraft view", async () => {
  const oldBytes = Buffer.alloc(10, 65);
  const newBytes = Buffer.alloc(10, 66);
  for (const sameEdition of [false, true]) {
    const stale = loadView(id, oldBytes);
    await stale.open();
    expect(stale.sent.map((m) => m.method)).toEqual(["ui/initialize", "resources/read"]);
    const late = { id: stale.sent[1]!.id, result: stale.chunk(0) };

    const fresh = loadView(sameEdition ? id : "edition-other1", newBytes);
    expect(fresh.sent[0]!.id).not.toBe(stale.sent[0]!.id);
    await fresh.open();
    expect(fresh.sent[1]!.id).not.toBe(late.id);
    fresh.host(late);
    await fresh.flush();
    expect(fresh.sent).toHaveLength(2);
    expect(fresh.loading.textContent).not.toContain("could not open");
    for (let index = 0; index < 3; index++) {
      fresh.host({ id: fresh.sent[index + 1]!.id, result: fresh.chunk(index) });
      if (index < 2) await fresh.until(index + 3);
    }
    await fresh.flush();
    expect(fresh.appended()).toBe(1);
    expect(fresh.loaded()).toEqual(newBytes);
  }
});

it("ignores a late host reply that belongs to an earlier view while initializing", async () => {
  const stale = loadView(id, Buffer.alloc(4));
  const fresh = loadView(id, Buffer.alloc(4));
  fresh.host({
    id: stale.sent[0]!.id,
    result: { protocolVersion: "2026-01-26", hostCapabilities: { serverResources: {} } },
  });
  await fresh.flush();
  fresh.host({
    method: "ui/notifications/tool-result",
    params: { structuredContent: { appId: "figcraft", editionId: id } },
  });
  await fresh.flush();
  expect(fresh.sent).toHaveLength(1);
});

it("loads behind a spec sandbox proxy, which gives the view a real origin", async () => {
  const view = loadView(id, Buffer.alloc(4, 65), { origin: "https://sandbox.example" });
  await view.open();
  expect(view.sent.map((m) => m.method)).toEqual(["ui/initialize", "resources/read"]);
  // Crash-recovery copies on that origin would reach the next view.
  expect((view.frame as { localStorage?: unknown }).localStorage).toBeNull();
});

it("refuses a FigCraft view that can reach the host page", async () => {
  const view = loadView(id, Buffer.alloc(4), {
    origin: "https://host.example",
    top: { document: {} },
  });
  await view.flush();
  expect(view.sent).toHaveLength(0);
  expect(view.loading.textContent).toContain("could not open");
});

it("ignores a late previous-edition tool-result on reconnect and stops on timeout", async () => {
  const bytes = Buffer.alloc(4, 71);
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const fakeTimers = {
    setTimeout: (fn: () => void) => {
      const handle = nextTimer++;
      timers.set(handle, fn);
      return handle;
    },
    clearTimeout: (handle: unknown) => {
      timers.delete(handle as number);
    },
  };

  const fresh = loadView("edition-other1", bytes, fakeTimers);
  await fresh.initialize();
  fresh.host({
    method: "ui/notifications/tool-result",
    params: { structuredContent: { appId: "figcraft", editionId: id } },
  });
  await fresh.flush();
  expect(fresh.loading.textContent).not.toContain("could not open");
  expect(fresh.sent).toHaveLength(1);

  fresh.host({
    method: "ui/notifications/tool-result",
    params: { structuredContent: { appId: "figcraft", editionId: "edition-other1" } },
  });
  await fresh.until(2);
  fresh.host({ id: fresh.sent[1]!.id, result: fresh.chunk(0) });
  await fresh.flush();
  expect(fresh.appended()).toBe(1);
  expect(fresh.loaded()).toEqual(bytes);

  const errorResult = loadView("edition-other1", bytes, fakeTimers);
  await errorResult.initialize();
  errorResult.host({
    method: "ui/notifications/tool-result",
    params: { isError: true, structuredContent: { status: "stale_target" } },
  });
  await errorResult.flush();
  expect(errorResult.loading.textContent).toContain("could not open");

  timers.clear();
  const stuck = loadView("edition-other1", bytes, fakeTimers);
  await stuck.initialize();
  stuck.host({
    method: "ui/notifications/tool-result",
    params: { structuredContent: { appId: "figcraft", editionId: id } },
  });
  await stuck.flush();
  expect(timers.size).toBe(1);
  for (const fire of timers.values()) fire();
  expect(stuck.loading.textContent).toContain("could not open");
});

it("ignores a late tool-cancelled notification once the FigCraft module has loaded", async () => {
  const bytes = Buffer.alloc(4, 72);
  const view = loadView(id, bytes);
  await view.open();
  view.host({ id: view.sent[1]!.id, result: view.chunk(0) });
  await view.flush();
  expect(view.appended()).toBe(1);
  expect(typeof view.frame.figcraftInit).toBe("function");

  view.frame.figcraftInit!(true);
  expect(view.frame.figcraftBytes).toBeUndefined();
  expect(view.frame.figcraftInit).toBeUndefined();

  view.host({ method: "ui/notifications/tool-cancelled", params: { reason: "stale" } });
  await view.flush();
  expect(view.loading.textContent).not.toContain("could not open");

  view.host({ method: "ui/resource-teardown", id: "td-1" });
  expect(view.cleared()).toBe(true);
  expect(view.sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "td-1", result: {} });
});

it("stops and clears buffered bytes if WebAssembly startup fails after download", async () => {
  const bytes = Buffer.alloc(4, 73);
  const view = loadView(id, bytes);
  await view.open();
  view.host({ id: view.sent[1]!.id, result: view.chunk(0) });
  await view.flush();
  expect(view.appended()).toBe(1);
  expect(view.frame.figcraftBytes).not.toBeUndefined();

  const tail = view.lastScript().split("\n").at(-1)!;
  await NodeVM.runInNewContext(`(async () => {\n${tail}\n})()`, {
    window: view.frame,
    __wbg_init: async () => {
      throw new RangeError("out of memory");
    },
  });
  expect(view.loading.textContent).toContain("could not open");
  expect(view.frame.figcraftBytes).toBeUndefined();
  expect(view.frame.figcraftInit).toBeUndefined();

  view.host({ method: "ui/resource-teardown", id: "td-2" });
  expect(view.cleared()).toBe(true);
  expect(view.sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "td-2", result: {} });
});
