// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise temp directories, stdio streams, and loopback HTTP.
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { listenDesktop } from "./desktopSocket.ts";
import * as EditorEdition from "./editorEdition.ts";
import { manageDesktopGrants, parseHostConnectorArgs, stableNodePath } from "./cli.ts";
import { buildHostConnectorManifests } from "./hostManifests.ts";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  createHostConnectorCore,
} from "./mcpAppsServer.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "host-connector-test-"));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("Experimental unified host MCP Apps connector", () => {
  it("routes installed apps through one connector and enforces scoped consent (default-deny -> grant -> revoke)", async () => {
    const dir = await makeTempDir();
    const launcherRoot = NodePath.join(dir, "launcher");
    await NodeFSP.mkdir(NodePath.join(launcherRoot, "figcraft"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(launcherRoot, "figcraft", "installed.json"),
      JSON.stringify({ version: "0.20.0", sha256: "a".repeat(64), checkedAt: 1 }),
    );

    const retired = NodePath.join(launcherRoot, "craft-anything");
    await NodeFSP.mkdir(retired);
    await NodeFSP.writeFile(
      NodePath.join(retired, "installed.json"),
      JSON.stringify({ version: "0.7.0" }),
    );

    const parsedArgs = parseHostConnectorArgs([
      "node",
      "cli.ts",
      "--host",
      "claude-desktop",
      "--transport",
      "stdio",
      "--launcher-root",
      launcherRoot,
    ]);
    expect(parsedArgs.hostId).toBe("claude-desktop");

    const core = createHostConnectorCore({
      hostId: "claude-desktop",
      launcherRoot,
      consentFilePath: NodePath.join(dir, "consent.json"),
      blenderSupported: false,
    });

    const initReply = await core.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        clientInfo: { name: "claude-desktop", version: "19.9903.1" },
        capabilities: {
          extensions: { [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
        },
      },
    });
    expect(initReply).not.toBeNull();
    const initResult = initReply!.result as {
      capabilities?: { extensions?: Record<string, unknown> };
    };
    expect(initResult.capabilities?.extensions?.[MCP_APP_EXTENSION_ID]).toBeDefined();

    const listReply = await core.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_installed_apps", arguments: {} },
    });
    expect(listReply).not.toBeNull();
    const listData = (
      listReply!.result as {
        structuredContent: {
          apps: Array<{ id: string; hostSupport: { mode: string } }>;
          hostCapabilities: { embeddedMcpAppsUi: boolean };
        };
      }
    ).structuredContent;
    expect(listData.hostCapabilities.embeddedMcpAppsUi).toBe(true);
    expect(listData.apps.map((app) => app.id)).not.toContain("craft-anything");
    expect(listData.apps.find((a) => a.id === "blender")?.hostSupport.mode).toBe(
      "native_launch_with_companion",
    );
    expect(listData.apps.find((a) => a.id === "figcraft")?.hostSupport.mode).toBe(
      "embedded_mcp_app",
    );

    const deniedReply = await core.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "open_app", arguments: { appId: "figcraft" } },
    });
    expect(deniedReply).toMatchObject({
      result: {
        isError: true,
        structuredContent: { status: "needs_consent", requiredScope: "read" },
      },
    });

    await core.consent.grant({ hostId: "claude-desktop", appId: "figcraft", scopes: ["read"] });
    const allowedReply = await core.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "open_app", arguments: { appId: "figcraft" } },
    });
    expect(allowedReply).not.toBeNull();
    const allowedStructured = (
      allowedReply!.result as {
        structuredContent: { status: string; resourceUri: string; renderMode: string };
      }
    ).structuredContent;
    expect(allowedStructured).toMatchObject({
      status: "ok",
      resourceUri: "ui://agent-native/app/figcraft",
      renderMode: "embedded_mcp_app",
    });

    const uiRes = await core.handleMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "ui://agent-native/app/blender" },
    });
    expect(uiRes).not.toBeNull();
    const contents = (uiRes!.result as { contents: Array<{ mimeType: string; text: string }> })
      .contents;
    expect(contents[0]?.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(contents[0]?.text).toContain("ui/initialize");
    expect(contents[0]?.text).toContain("Focus Native Blender");

    await core.consent.revoke("claude-desktop", "figcraft");
    const revokedReply = await core.handleMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "open_app", arguments: { appId: "figcraft" } },
    });
    expect(revokedReply).toMatchObject({
      result: { isError: true, structuredContent: { status: "needs_consent" } },
    });
  });

  it("serves Streamable HTTP for ChatGPT Desktop and degrades gracefully for non-UI CLI hosts", async () => {
    const dir = await makeTempDir();
    const core = createHostConnectorCore({
      hostId: "chatgpt-desktop",
      launcherRoot: NodePath.join(dir, "launcher"),
      consentFilePath: NodePath.join(dir, "consent.json"),
      blenderSupported: false,
    });
    const httpServer = await core.startHttp(0);
    try {
      // oxlint-disable-next-line effecttsgo/global-fetch -- Loopback HTTP connector test.
      const res = await fetch(httpServer.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "http-1",
          method: "tools/list",
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: { tools: Array<{ name: string; _meta?: Record<string, unknown> }> };
      };
      const openTool = body.result.tools.find((t) => t.name === "open_app");
      expect(openTool?._meta?.["openai/outputTemplate"]).toBe("ui://agent-native/app/blender");

      const manifests = buildHostConnectorManifests({
        nodePath: "/opt/homebrew/bin/node",
        cliScriptPath: "/tmp/cli.ts",
        launcherRoot: dir,
        consentFilePath: NodePath.join(dir, "consent.json"),
        httpEndpointUrl: httpServer.url,
      });
      expect(manifests.map((m) => m.hostId)).toEqual([
        "claude-desktop",
        "claude-code",
        "codex",
        "chatgpt-desktop",
      ]);
    } finally {
      await httpServer.close();
    }
  });
});

it("guides a refused Desktop open from Chat without retrying or relabeling stale editions", async () => {
  const launcherRoot = await makeTempDir();
  const core = createHostConnectorCore({
    desktop: true,
    hostId: "claude-desktop",
    launcherRoot,
    consentFilePath: NodePath.join(launcherRoot, "host-consent.json"),
  });
  const identity = { appId: "figcraft", version: "0.20.0", editionId: "stock" };
  const stale = { status: "stale_target" };
  const renderer = { ...identity, ...stale };
  const handler = vi.fn(async () => stale).mockResolvedValueOnce(renderer);
  const close = await listenDesktop(launcherRoot, handler);
  const open = (id: number, expectedEditionId: string) =>
    core.handleMessage({
      id,
      method: "tools/call",
      params: { name: "open_app", arguments: { appId: identity.appId, expectedEditionId } },
    });
  try {
    const hint = expect.stringMatching(/My Apps.*sidebar/i);
    expect(await open(1, "stock")).toMatchObject({
      result: {
        isError: true,
        structuredContent: { ...renderer, message: hint },
        content: [{ type: "text", text: hint }],
      },
    });
    expect(handler).toHaveBeenCalledOnce();
    expect((await open(2, "old-edition"))?.result).toHaveProperty("structuredContent", stale);
    expect(await core.handleMessage({ id: 3, method: "tools/list" })).toMatchObject({
      result: {
        tools: expect.arrayContaining([
          expect.objectContaining({ name: "open_app", description: hint }),
        ]),
      },
    });
  } finally {
    await close();
  }
});

it("keeps local Desktop requests off HTTP, isolated by profile and cancelled on disconnect", async () => {
  const profile = await makeTempDir();
  const make = (launcherRoot: string) =>
    createHostConnectorCore({
      desktop: true,
      hostId: "claude-desktop",
      launcherRoot,
      consentFilePath: NodePath.join(launcherRoot, "host-consent.json"),
    });
  const core = make(profile);
  await expect(core.startHttp()).rejects.toThrow("stdio");
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const close = await listenDesktop(profile, async (_, signal) => {
    signal.addEventListener("abort", () => stopped.resolve(), { once: true });
    started.resolve();
    await stopped.promise;
    return { status: "cancelled" };
  });
  const request = {
    id: 10,
    method: "tools/call",
    params: { name: "desktop_catalog", arguments: {} },
  };
  try {
    expect(await make(await makeTempDir()).handleMessage(request)).toMatchObject({
      result: { isError: true, structuredContent: { status: "desktop_unavailable" } },
    });
    expect(
      await core.handleMessage({ ...request, params: { name: "app_run_action" } }),
    ).toHaveProperty("error");
    const pending = core.handleMessage(request);
    await started.promise;
    await core.handleMessage({ method: "notifications/cancelled", params: { requestId: 10 } });
    await stopped.promise;
    expect(await pending).toBeNull();
  } finally {
    await close();
  }
});

it("recovers from a stale Unix socket after a crash without stealing a live listener or non-socket", async () => {
  const profile = await makeTempDir();
  const { directory, address } = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(await NodeFSP.realpath(profile), "external-mcp"),
    platform: "darwin",
    userId: process.getuid?.(),
    tempDir: "/tmp",
    joinPath: NodePath.join,
  });
  if (!directory) throw new Error("Expected Unix socket directory");
  const core = createHostConnectorCore({
    desktop: true,
    hostId: "claude-desktop",
    launcherRoot: profile,
    consentFilePath: NodePath.join(profile, "host-consent.json"),
  });
  const call = (id: number) =>
    core.handleMessage({
      id,
      method: "tools/call",
      params: { name: "desktop_catalog", arguments: {} },
    });

  // Keep the socket inode around when Node closes its original path.
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const deadBind = address + ".fixture";
  const deadServer = NodeNet.createServer();
  deadServer.listen(deadBind);
  await NodeEvents.EventEmitter.once(deadServer, "listening");
  try {
    await NodeFSP.chmod(deadBind, 0o600);
    await NodeFSP.link(deadBind, address);
  } finally {
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));
  }

  expect(await call(1)).toMatchObject({
    result: { isError: true, structuredContent: { status: "desktop_unavailable" } },
  });

  const start = () => listenDesktop(profile, async () => ({ status: "ok", apps: [] }));
  const attempts = await Promise.allSettled([start(), start()]);
  const listeners = attempts.filter((attempt) => attempt.status === "fulfilled");
  try {
    expect(listeners).toHaveLength(1);
    expect((await NodeFSP.lstat(address)).mode & 0o777).toBe(0o600);
    expect(await call(2)).toMatchObject({
      result: { isError: false, structuredContent: { status: "ok", apps: [] } },
    });
    await expect(start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(await call(3)).toMatchObject({
      result: { isError: false, structuredContent: { status: "ok", apps: [] } },
    });
  } finally {
    await Promise.all(listeners.map((listener) => listener.value()));
  }
  await expect(NodeFSP.lstat(address)).rejects.toMatchObject({ code: "ENOENT" });

  await NodeFSP.writeFile(address, "not-a-socket", { mode: 0o600, flag: "wx" });
  try {
    await expect(start()).rejects.toThrow("Unsafe local Desktop socket");
    expect(await NodeFSP.readFile(address, "utf8")).toBe("not-a-socket");
  } finally {
    await NodeFSP.unlink(address);
  }
});

it("refuses ambiguous or missing host and profile arguments", () => {
  for (const args of [
    ["--launcher-root", "/a", "--launcher-root", "/b"],
    ["--host", "claude-desktop", "--host", "claude-code"],
    ["--transport", "stdio", "--transport", "http"],
    ["--launcher-root", "--print-manifests"],
    ["--host"],
  ]) {
    expect(() => parseHostConnectorArgs(args)).toThrow("exactly one value");
  }
});

it("prints a stdio config that GUI hosts can spawn without the login shell PATH", async () => {
  const bin = await makeTempDir();
  await NodeFSP.symlink(process.execPath, NodePath.join(bin, NodePath.basename(process.execPath)));
  const shim = NodePath.join(bin, NodePath.basename(process.execPath));
  expect(stableNodePath(process.execPath, ["relative", bin].join(NodePath.delimiter))).toBe(shim);
  expect(stableNodePath(process.execPath, "")).toBe(process.execPath);

  const root = await makeTempDir();
  const [spec] = buildHostConnectorManifests({
    nodePath: shim,
    cliScriptPath: "/checkout/cli.ts",
    desktop: true,
    launcherRoot: root,
    consentFilePath: NodePath.join(root, "host-consent.json"),
    httpEndpointUrl: "http://127.0.0.1:1/mcp",
  });
  const server = JSON.parse(spec!.snippet).mcpServers["agent-native-apps"];
  expect(server.command).toBe(shim);
  expect(server.args).toContain("--desktop");
});

it("grants, lists and revokes exact Desktop app access from the terminal only", async () => {
  const root = await makeTempDir();
  const grants = (...argv: string[]) => manageDesktopGrants(argv, root);
  await expect(grants("--list-grants")).resolves.toEqual([]);
  await expect(grants("--print-manifests", "--revoke-all")).rejects.toThrow(
    "without --print-manifests",
  );
  await expect(grants("--grant", "figcraft", "--grant", "vectorcraft")).rejects.toThrow(
    "exactly one",
  );
  expect(await NodeFSP.readdir(root)).toEqual([]);
  await expect(grants("--grant", "figcraft", "--scopes", "launch,modify")).resolves.toEqual([
    { appId: "figcraft", scopes: ["read", "launch", "modify"], expiresAt: null },
  ]);
  await grants("--grant", "vectorcraft");
  await expect(grants("--grant", "*", "--scopes", "read")).rejects.toThrow("Unknown app id");
  await expect(grants("--grant", "blender")).rejects.toThrow("Unknown app id");
  await expect(grants("--grant", "figcraft", "--scopes", "admin")).rejects.toThrow("Scopes");
  await expect(grants("--grant", "figcraft", "--revoke", "figcraft")).rejects.toThrow(
    "exactly one",
  );
  await expect(
    manageDesktopGrants(["--list-grants"], NodePath.join(root, "missing")),
  ).rejects.toThrow();

  const core = createHostConnectorCore({
    desktop: true,
    hostId: "claude-desktop",
    launcherRoot: root,
    consentFilePath: NodePath.join(root, "host-consent.json"),
  });
  expect(await core.consent.check("claude-desktop", "figcraft", "modify")).toBe(true);
  await expect(grants("--revoke", "figcraft")).resolves.toEqual([
    { appId: "vectorcraft", scopes: ["read"], expiresAt: null },
  ]);
  expect(await core.consent.check("claude-desktop", "figcraft", "read")).toBe(false);
  await expect(grants("--revoke-all")).resolves.toEqual([]);
  expect((await NodeFSP.stat(NodePath.join(root, "host-consent.json"))).mode & 0o777).toBe(0o600);
});

it.each(["list", "read", "stale", "context"])(
  "does not reveal an edition when read access is revoked during %s",
  async (mode) => {
    const launcherRoot = await makeTempDir();
    const hostId = "claude-desktop";
    const appId = "figcraft";
    await NodeFSP.mkdir(NodePath.join(launcherRoot, appId));
    await NodeFSP.writeFile(
      NodePath.join(launcherRoot, appId, "installed.json"),
      JSON.stringify({ version: "0.20.0" }),
    );
    const core = createHostConnectorCore({
      hostId,
      launcherRoot,
      consentFilePath: NodePath.join(launcherRoot, "host-consent.json"),
      desktop: mode !== "context",
      blenderSupported: false,
    });
    const allow = () => core.consent.grant({ hostId, appId, scopes: ["read"] });
    await allow();
    const read = EditorEdition.readEditorEdition;
    using _lookup = vi
      .spyOn(EditorEdition, "readEditorEdition")
      .mockImplementationOnce(async (...args) => {
        const edition = await read(...args);
        await core.consent.revoke(hostId, appId);
        return edition;
      });
    const uri = "agent-native://editor/figcraft/edition/stock";
    const request =
      mode === "context"
        ? { method: "tools/call", params: { name: "app_get_context", arguments: { appId } } }
        : mode === "list"
          ? { method: "resources/list" }
          : {
              method: "resources/read",
              params: { uri: mode === "stale" ? uri.replace("stock", "edition-ABC123") : uri },
            };
    const reply = await core.handleMessage({ id: 1, ...request });
    if (mode === "list") expect(reply).toMatchObject({ result: { resources: [] } });
    else if (mode === "context")
      expect(reply).toMatchObject({
        result: { isError: true, structuredContent: { status: "needs_consent" } },
      });
    else expect(reply).toMatchObject({ error: { code: -32003 } });
    expect(JSON.stringify(reply)).not.toContain(uri);
    await allow();
    const resource = { uri, mimeType: mode === "context" ? "application/json" : "text/plain" };
    expect(await core.handleMessage({ id: 2, method: "resources/list" })).toMatchObject({
      result: { resources: expect.arrayContaining([expect.objectContaining(resource)]) },
    });
    expect(
      await core.handleMessage({ id: 3, method: "resources/read", params: { uri } }),
    ).toMatchObject({ result: { contents: [resource] } });
  },
);
