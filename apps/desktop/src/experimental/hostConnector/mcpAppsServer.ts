// @effect-diagnostics nodeBuiltinImport:off -- Experimental MCP Apps connector serves stdio and loopback Streamable HTTP.
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { createBlenderApp } from "../../electron/BlenderApp.ts";
import { createGitDesktopApp, isGitDesktopAction } from "../../electron/GitDesktopApp.ts";
import { discoverInstalledApps, type RoutableApp } from "./appRegistry.ts";
import { createConsentStore, type ConsentScope, type HostId } from "./consentStore.ts";
import { createFigcraftMcpApp } from "./figcraftMcpApp.ts";
import { callDesktop } from "./desktopSocket.ts";
import { isEditionEditor, parseEditionResourceUri, readEditorEdition } from "./editorEdition.ts";

export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_EXTENSION_ID = "io.modelcontextprotocol/ui";
const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface HostConnectorOptions {
  readonly hostId: HostId;
  readonly launcherRoot: string;
  readonly consentFilePath: string;
  readonly blenderSupported?: boolean;
  readonly desktop?: boolean;
  readonly figcraftView?: boolean;
  readonly onHandshake?: (info: {
    readonly clientInfo?: Record<string, unknown> | undefined;
    readonly protocolVersion?: string | undefined;
    readonly supportsMcpAppsUi: boolean;
  }) => void;
}

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMcpAppHtml(app: RoutableApp, hostId: HostId): string {
  const isBlender = app.id === "blender";
  const badge = isBlender ? "Native macOS App + Live MCP Companion" : "Embedded MCP App (Web/WASM)";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(app.name)} - Agent Native</title>
<style>
  :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
  body { margin: 0; padding: 16px; background: Canvas; color: CanvasText; }
  .card { border: 1px solid color-mix(in srgb, CanvasText 16%, transparent); border-radius: 12px; padding: 14px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
  .badge { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: color-mix(in srgb, CanvasText 10%, transparent); }
  button { padding: 6px 12px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); background: transparent; color: inherit; cursor: pointer; font-size: 12px; }
  button.primary { background: #2563eb; color: #fff; border-color: #2563eb; }
  img.preview { width: 100%; border-radius: 8px; margin-top: 10px; display: none; }
  pre { font-size: 11px; overflow: auto; padding: 8px; border-radius: 8px; background: color-mix(in srgb, CanvasText 6%, transparent); }
</style>
</head>
<body>
<div class="card">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
    <strong>${escapeHtml(app.name)}</strong>
    <span class="badge">${escapeHtml(badge)}</span>
  </div>
  <p style="font-size:12px;opacity:.78;margin:8px 0 0;">${escapeHtml(app.hostSupport.note)}</p>
  <p style="font-size:11px;opacity:.65;margin:6px 0 0;">Connected via unified single connector for host: <code>${escapeHtml(hostId)}</code></p>
  ${
    isBlender
      ? `<div class="row">
          <button class="primary" onclick="callTool('app_run_action',{appId:'blender',action:'apply_studio_showcase'})">Apply Studio Showcase</button>
          <button onclick="callTool('app_run_action',{appId:'blender',action:'add_comment',params:{agent:'@claude',text:'Pinned from MCP App companion'}})">Pin @claude Comment</button>
          <button onclick="callTool('app_revert',{appId:'blender'})">Revert Changes</button>
          <button onclick="callTool('open_app',{appId:'blender',launchNative:true})">Focus Native Blender</button>
        </div>
        <img id="preview" class="preview" alt="Live Blender viewport render" />`
      : `<div class="row">
          <button class="primary" onclick="callTool('app_get_context',{appId:'${escapeHtml(app.id)}'})">Refresh App Context</button>
        </div>`
  }
  <pre id="status">Initializing MCP App bridge (io.modelcontextprotocol/ui)...</pre>
</div>
<script>
  let rpcId = 1;
  const statusEl = document.getElementById("status");
  const previewEl = document.getElementById("preview");
  function post(msg) { window.parent.postMessage(msg, "*"); }
  function callTool(name, args) {
    post({ jsonrpc: "2.0", id: "app-" + (rpcId++), method: "tools/call", params: { name, arguments: args } });
  }
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.method === "ui/notifications/tool-result" || msg.result) {
      const payload = msg.params || msg.result;
      statusEl.textContent = JSON.stringify(payload, null, 2);
      const dataUrl = payload?.structuredContent?.previewDataUrl || payload?.structuredContent?.dataUrl;
      if (previewEl && typeof dataUrl === "string") {
        previewEl.src = dataUrl;
        previewEl.style.display = "block";
      }
    }
  });
  post({
    jsonrpc: "2.0",
    id: "init-1",
    method: "ui/initialize",
    params: {
      protocolVersion: "2026-01-26",
      appInfo: { name: "agent-native-${escapeHtml(app.id)}", version: "0.1.0" },
      appCapabilities: {}
    }
  });
</script>
</body>
</html>`;
}

const appId = {
  type: "string",
  description:
    "Exact package id from desktop_catalog, or notes for active workspace tool discovery and calls.",
};
const expectedEditionId = { type: "string", description: "Reject a different editor edition." };
function desktopTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  readOnlyHint = true,
) {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint: false },
  };
}
const desktopTools = [
  desktopTool(
    "desktop_catalog",
    "List the pinned web packages available from this local Desktop launcher.",
    {},
    [],
  ),
  desktopTool(
    "list_installed_apps",
    "List installed packages with explicit read access for this host.",
    {},
    [],
  ),
  desktopTool(
    "desktop_app",
    "Check package and source mod status. Download an absent package or update an unmounted package with local approval.",
    { appId, operation: { type: "string", enum: ["status", "download", "update"] } },
    ["appId", "operation"],
    false,
  ),
  desktopTool(
    "open_app",
    "Open an installed package after local approval. From Chat, first select My Apps in the Desktop sidebar.",
    { appId, expectedEditionId },
    ["appId"],
    false,
  ),
  desktopTool(
    "app_get_context",
    "Read package status and the verified saved edition summary. Inspect verified before acting.",
    { appId, expectedEditionId },
    ["appId"],
  ),
  desktopTool(
    "app_list_tools",
    "Discover tools for the active editor or use appId notes for the visible connected Notes app.",
    { appId },
    ["appId"],
  ),
  desktopTool(
    "app_call_tool",
    "Call a listed tool. For active Notes, list-notes takes no arguments and get-note takes an id. Use the target from app_list_tools. Read get_launcher_theme for the current editor target. Pass its target for a change or undo. Changing Match launcher theme requires local approval.",
    {
      appId,
      tool: { type: "string" },
      target: { type: "string" },
      arguments: {
        type: "object",
        properties: { enabled: { type: "boolean" }, id: { type: "string" } },
        additionalProperties: false,
      },
    },
    ["appId", "tool"],
    false,
  ),
];

export function createHostConnectorCore(options: HostConnectorOptions) {
  if (
    options.desktop &&
    (options.hostId !== "claude-desktop" ||
      options.consentFilePath !== NodePath.join(options.launcherRoot, "host-consent.json"))
  )
    throw new Error("Invalid Desktop authority.");
  if (options.figcraftView && !options.desktop)
    throw new Error("The experimental view requires Desktop mode.");
  const figcraft = options.figcraftView ? createFigcraftMcpApp(options) : undefined;
  // Anthropic's resource helper accepts text/* documents but rejects application/json.
  // Keep the same JSON text and preserve the existing MIME type for other hosts.
  const editionMimeType = options.desktop ? "text/plain" : "application/json";
  const active = new Map<string | number, AbortController>();
  let notesBinding: { appId: string; target: string } | undefined;
  const consent = createConsentStore(options.consentFilePath);
  const blender = createBlenderApp(
    NodePath.join(options.launcherRoot, "blender"),
    options.blenderSupported ?? true,
  );
  const gitDesktop = createGitDesktopApp(NodePath.join(options.launcherRoot, "agent-native-git"));
  let clientSupportsUi = false;

  async function figcraftResource(signal: AbortSignal, uri?: string) {
    if (
      !figcraft ||
      !clientSupportsUi ||
      !(await consent.check(options.hostId, "figcraft", "embed", { exactApp: true }))
    )
      return;
    const context = await callDesktop(
      options.launcherRoot,
      { name: "app_get_context", appId: "figcraft" },
      signal,
      () => {},
    );
    const editionId = context.editionId;
    if (
      context.status !== "ok" ||
      !context.version ||
      context.verified !== true ||
      typeof editionId !== "string" ||
      !/^edition-[a-zA-Z0-9]{6}$/.test(editionId)
    )
      return;
    const resource = figcraft.resource(editionId);
    if (
      uri &&
      uri !== resource.uri &&
      !uri.startsWith("agent-native://figcraft-wasm/" + editionId + "/")
    )
      return;
    const result = await figcraft.readResource(uri ?? resource.uri, signal);
    if (result) return { resource, result, editionId };
  }

  const tools = [
    {
      name: "list_installed_apps",
      description:
        "List installed apps available through this single Agent Native connector, distinguishing embedded MCP Apps support from native OS desktop launch and reporting scoped consent state.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    {
      name: "open_app",
      description:
        "Route to an installed app through Agent Native. Requires scoped consent (read/launch). Returns an embedded ui:// MCP App resource for supporting hosts and optionally launches native desktop binaries like Blender.",
      inputSchema: {
        type: "object",
        properties: {
          appId: {
            type: "string",
            description: "App id such as blender, figcraft, or photocraft.",
          },
          launchNative: {
            type: "boolean",
            description:
              "When true for a native desktop app like Blender, launch/focus Blender.app natively.",
          },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: "ui://agent-native/app/blender" },
        "openai/outputTemplate": "ui://agent-native/app/blender",
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: "app_get_context",
      description:
        "Read context from an installed app. Blender: live selection, objects and @agent 3D comments. Source-editable editors such as FigCraft and PhotoCraft: the saved edition only (id, version, changed files); live selection and actions are not available. Requires an app-specific read grant for editors.",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          expectedEditionId: {
            type: "string",
            description:
              "Editors only. Refuse with stale_target when the saved edition is no longer this id.",
          },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    {
      name: "app_run_action",
      description:
        "Run a reversible native mod action inside a connected app (for Blender: apply_studio_showcase, add_comment, render_preview, select_object). Requires scoped modify consent.",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          action: { type: "string" },
          params: { type: "object" },
        },
        required: ["appId", "action"],
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: "ui://agent-native/app/blender" },
        "openai/outputTemplate": "ui://agent-native/app/blender",
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: "app_revert",
      description:
        "Safely revert Agent Native mod changes in a connected app (such as Blender). Requires scoped modify consent.",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
  ];

  async function requireConsent(appId: string, scope: ConsentScope) {
    // Editors that expose their saved edition need their own grant; a wildcard grant is not enough.
    const allowed = await consent.check(options.hostId, appId, scope, {
      exactApp: isEditionEditor(appId),
    });
    if (allowed) return null;
    const payload = {
      status: "needs_consent",
      hostId: options.hostId,
      appId,
      requiredScope: scope,
      message: `Scoped consent required: host "${options.hostId}" does not have "${scope}" permission for app "${appId}". Grant consent explicitly before retrying.`,
    };
    return {
      isError: true,
      structuredContent: payload,
      content: [{ type: "text", text: JSON.stringify(payload) }],
    };
  }

  function unsupportedLiveControl(app: RoutableApp, tool: string) {
    const payload = {
      status: "unsupported_capability",
      appId: app.id,
      tool,
      capability: "liveControl",
      message: `${app.name} has no live bridge to this connector, so it cannot read the selection, run named actions or undo. Only the saved edition can be read.`,
    };
    return {
      isError: true,
      structuredContent: payload,
      content: [{ type: "text", text: JSON.stringify(payload) }],
    };
  }

  async function handleToolCall(name: string, args: Record<string, unknown>) {
    const discovered = await discoverInstalledApps(options.launcherRoot, {
      blenderSupported: options.blenderSupported,
    });

    if (name === "list_installed_apps") {
      const grants = await consent.list(options.hostId);
      const apps = discovered.apps.map((app) => {
        const grant = grants.find(
          (g) => g.appId === app.id || (g.appId === "*" && !isEditionEditor(app.id)),
        );
        return {
          ...app,
          consentedScopes: grant ? grant.scopes : [],
        };
      });
      const structured = {
        hostId: options.hostId,
        hostCapabilities: {
          embeddedMcpAppsUi: clientSupportsUi,
          nativeDesktopLaunch: true,
        },
        apps,
      };
      return {
        structuredContent: structured,
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
      };
    }

    const appId = typeof args.appId === "string" ? args.appId : "";
    const app = discovered.apps.find((item) => item.id === appId);
    if (!app) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown or uninstalled app: ${appId}` }],
      };
    }

    if (name === "open_app") {
      const launchNative = args.launchNative === true;
      const denied = await requireConsent(appId, launchNative ? "launch" : "read");
      if (denied) return denied;

      let launched = false;
      let status: unknown = null;
      if (appId === "blender") {
        status = launchNative
          ? await blender.launch({ modEnabled: false })
          : await blender.status();
        launched = launchNative;
      } else if (appId === "agent-native-git") {
        status = launchNative ? await gitDesktop.launch() : await gitDesktop.status();
        launched = launchNative;
      }
      const structured = {
        status: "ok",
        appId: app.id,
        hostId: options.hostId,
        renderMode: clientSupportsUi ? app.hostSupport.mode : "native_launch_fallback",
        embeddedUiSupportedByHost: clientSupportsUi,
        resourceUri: app.resourceUri,
        launchedNative: launched,
        appStatus: status,
      };
      return {
        structuredContent: structured,
        _meta: {
          ui: { resourceUri: app.resourceUri },
          "openai/outputTemplate": app.resourceUri,
        },
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
      };
    }

    if (name === "app_get_context") {
      const denied = await requireConsent(appId, "read");
      if (denied) return denied;
      if (appId === "agent-native-git") {
        const structured = { status: "ok", appId, git: await gitDesktop.status() };
        return {
          structuredContent: structured,
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        };
      }
      if (appId === "blender") {
        const st = await blender.status();
        const structured = { status: "ok", appId, blender: st };
        return {
          structuredContent: structured,
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
        };
      }
      if (app.capabilities.readEdition) {
        const edition = await readEditorEdition(options.launcherRoot, appId);
        const revoked = await requireConsent(appId, "read");
        if (revoked) return revoked;
        const expected = args.expectedEditionId;
        if (typeof expected === "string" && expected !== edition.editionId) {
          const stale = {
            status: "stale_target",
            appId,
            expectedEditionId: expected,
            currentEditionId: edition.editionId,
            message: `The saved ${app.name} edition changed. Read the context again before acting on it.`,
          };
          return {
            isError: true,
            structuredContent: stale,
            content: [{ type: "text", text: JSON.stringify(stale) }],
          };
        }
        const structuredEdition = {
          status: "ok",
          appId,
          edition,
          capabilities: app.capabilities,
          unavailable: ["selection", "named_actions", "undo"],
        };
        return {
          structuredContent: structuredEdition,
          content: [{ type: "text", text: JSON.stringify(structuredEdition, null, 2) }],
        };
      }
      const structured = { status: "ok", appId, app };
      return {
        structuredContent: structured,
        content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
      };
    }

    if (name === "app_run_action") {
      const action = typeof args.action === "string" ? args.action : "";
      if (!app.capabilities.liveControl) return unsupportedLiveControl(app, name);
      const scope: ConsentScope =
        action === "get_context" || action === "render_preview" || action === "list_findings"
          ? "read"
          : "modify";
      const denied = await requireConsent(appId, scope);
      if (denied) return denied;
      if (appId === "agent-native-git" && !isGitDesktopAction(action)) {
        return unsupportedLiveControl(app, name);
      }
      const result = await (appId === "agent-native-git" ? gitDesktop : blender).action(
        action,
        typeof args.params === "object" && args.params !== null
          ? (args.params as Record<string, unknown>)
          : undefined,
      );
      return {
        structuredContent: result,
        _meta: {
          ui: { resourceUri: app.resourceUri },
          "openai/outputTemplate": app.resourceUri,
        },
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    if (name === "app_revert") {
      if (!app.capabilities.liveControl || appId !== "blender")
        return unsupportedLiveControl(app, name);
      const denied = await requireConsent(appId, "modify");
      if (denied) return denied;
      const result = await blender.action("revert_changes");
      return {
        structuredContent: result,
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  }

  async function handleMessage(
    message: JsonRpcRequest,
    notify?: (message: unknown) => void,
  ): Promise<Record<string, unknown> | null> {
    const { id, method, params } = message;
    if (!method) return null;
    if (method === "notifications/cancelled") {
      const target = params?.requestId;
      if (typeof target === "number" || typeof target === "string") active.get(target)?.abort();
      return null;
    }
    if (method === "notifications/initialized" || method.startsWith("notifications/")) {
      return null;
    }

    if (!options.desktop) return dispatch(message, new AbortController().signal, notify);
    if (typeof id !== "number" && typeof id !== "string") return null;
    if (active.has(id))
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Duplicate request id" } };
    const controller = new AbortController();
    active.set(id, controller);
    try {
      const reply = await dispatch(message, controller.signal, notify);
      return controller.signal.aborted ? null : reply;
    } catch {
      if (controller.signal.aborted) return null;
      return { jsonrpc: "2.0", id, error: { code: -32603, message: "Desktop request failed" } };
    } finally {
      active.delete(id);
    }
  }

  async function dispatch(
    { id, method, params }: JsonRpcRequest,
    signal: AbortSignal,
    notify?: (message: unknown) => void,
  ): Promise<Record<string, unknown> | null> {
    if (method === "initialize") {
      const caps = (params?.capabilities ?? {}) as Record<string, unknown>;
      const extensions = (caps.extensions ?? {}) as Record<string, unknown>;
      const ui = extensions[MCP_APP_EXTENSION_ID] as
        | { mimeTypes?: unknown; serverResources?: unknown }
        | undefined;
      clientSupportsUi = options.desktop
        ? !!figcraft &&
          Array.isArray(ui?.mimeTypes) &&
          ui.mimeTypes.includes(MCP_APP_MIME_TYPE) &&
          ui.serverResources !== false
        : Boolean(ui);
      options.onHandshake?.({
        clientInfo: params?.clientInfo as Record<string, unknown> | undefined,
        protocolVersion:
          typeof params?.protocolVersion === "string" ? params.protocolVersion : undefined,
        supportsMcpAppsUi: clientSupportsUi,
      });
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion:
            typeof params?.protocolVersion === "string"
              ? params.protocolVersion
              : MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            extensions:
              options.desktop && !clientSupportsUi
                ? {}
                : {
                    [MCP_APP_EXTENSION_ID]: {
                      mimeTypes: [MCP_APP_MIME_TYPE],
                    },
                  },
          },
          serverInfo: {
            name: "agent-native-apps",
            version: "0.1.0",
          },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      const view = await figcraftResource(signal);
      const listed = view
        ? [
            ...desktopTools,
            {
              ...desktopTool(
                "open_figcraft_view",
                "Open the saved FigCraft edition in a separate, temporary document. Requires an isolated MCP Apps host with server resources and WASM. No sync to Desktop.",
                {
                  expectedEditionId: { type: "string", enum: [view.editionId] },
                },
                ["expectedEditionId"],
              ),
              _meta: { ui: { resourceUri: view.resource.uri } },
            },
          ]
        : options.desktop
          ? desktopTools
          : tools;
      return { jsonrpc: "2.0", id, result: { tools: listed } };
    }

    if (method === "resources/list") {
      const { apps } = await discoverInstalledApps(options.launcherRoot, {
        blenderSupported: options.blenderSupported,
      });
      // Edition resources carry app data, so only apps this host was granted read access to appear.
      const editions = [];
      const view = await figcraftResource(signal);

      for (const app of apps) {
        if (!app.capabilities.readEdition) continue;
        if (!(await consent.check(options.hostId, app.id, "read", { exactApp: true }))) continue;
        const edition = await readEditorEdition(options.launcherRoot, app.id);
        editions.push({
          appId: app.id,
          resource: {
            uri: edition.resourceUri,
            name: `${app.name} saved edition`,
            description: "Read-only summary of the Kept edition: id, version and changed files.",
            mimeType: editionMimeType,
          },
        });
      }
      // A later lookup can outlive an earlier app's grant. Filter the whole reply together.
      const grants = await consent.list(options.hostId);
      const allowed = (appId: string, embed = false) =>
        grants.some(
          (grant) =>
            grant.appId === appId &&
            grant.scopes.includes("read") &&
            (!embed || grant.scopes.includes("embed")),
        );
      return {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            ...(options.desktop ? [] : apps).map((app) => ({
              uri: app.resourceUri,
              name: `${app.name} (${app.hostSupport.mode})`,
              description: app.hostSupport.note,
              mimeType: MCP_APP_MIME_TYPE,
            })),
            ...(view && allowed("figcraft", true) ? [view.resource] : []),
            ...editions.filter(({ appId }) => allowed(appId)).map(({ resource }) => resource),
          ],
        },
      };
    }

    if (method === "resources/read") {
      const uri = typeof params?.uri === "string" ? params.uri : "";
      if (
        uri.startsWith("ui://agent-native/figcraft/") ||
        uri.startsWith("agent-native://figcraft-wasm/")
      ) {
        const view = await figcraftResource(signal, uri);
        return view
          ? { jsonrpc: "2.0", id, result: view.result }
          : {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32002,
                message: "FigCraft view unavailable for this host, grant or edition.",
              },
            };
      }
      const { apps } = await discoverInstalledApps(options.launcherRoot, {
        blenderSupported: options.blenderSupported,
      });
      const target = parseEditionResourceUri(uri);
      if (target) {
        const editorApp = apps.find((item) => item.id === target.appId);
        if (!editorApp?.capabilities.readEdition) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32002, message: `Unknown resource: ${uri}` },
          };
        }
        const canRead = () =>
          consent.check(options.hostId, target.appId, "read", { exactApp: true });
        const denied = {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32003,
            message: `Scoped consent required: host "${options.hostId}" has no "read" grant for app "${target.appId}".`,
            data: { status: "needs_consent", appId: target.appId, requiredScope: "read" },
          },
        };
        if (!(await canRead())) return denied;
        const edition = await readEditorEdition(options.launcherRoot, target.appId);
        if (!(await canRead())) return denied;
        if (edition.editionId !== target.editionId) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32002,
              message: `Stale resource: the saved ${editorApp.name} edition is now ${edition.editionId}.`,
              data: { status: "stale_target", currentUri: edition.resourceUri },
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [{ uri, mimeType: editionMimeType, text: JSON.stringify(edition, null, 2) }],
          },
        };
      }
      const app = options.desktop ? undefined : apps.find((item) => item.resourceUri === uri);
      if (!app) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32002, message: `Unknown UI resource: ${uri}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: app.resourceUri,
              mimeType: MCP_APP_MIME_TYPE,
              text: renderMcpAppHtml(app, options.hostId),
            },
          ],
        },
      };
    }

    if (method === "tools/call") {
      const name = typeof params?.name === "string" ? params.name : "";
      const args =
        typeof params?.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (options.desktop) {
        if (name === "open_figcraft_view") {
          const view = await figcraftResource(signal);
          const ok =
            !!view && Object.keys(args).length === 1 && args.expectedEditionId === view.editionId;
          const structuredContent = ok
            ? { appId: "figcraft", editionId: view.editionId }
            : {
                status: view ? "stale_target" : "unsupported_capability",
                message:
                  "Requires the current saved FigCraft edition, explicit read and embed access, and an isolated MCP Apps host supporting resource reads and WASM.",
              };
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: !ok,
              structuredContent,
              content: [{ type: "text", text: JSON.stringify(structuredContent) }],
            },
          };
        }
        if (
          Array.isArray(args) ||
          Object.hasOwn(args, "name") ||
          !desktopTools.some((tool) => tool.name === name)
        )
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Invalid Desktop request" },
          };
        const token = (params?._meta as { progressToken?: unknown } | undefined)?.progressToken;
        let progress = 0;
        const notes =
          typeof args.appId === "string" && /^(?:notes|ws-[0-9a-f]{16}:notes)$/.test(args.appId);
        const bound =
          notes &&
          name === "app_call_tool" &&
          (args.tool === "list-notes" || args.tool === "get-note") &&
          notesBinding &&
          (args.appId === notesBinding.appId || args.appId === "notes")
            ? notesBinding.target
            : undefined;
        const reply = await callDesktop(
          options.launcherRoot,
          { ...(bound ? { target: bound } : {}), ...args, name },
          signal,
          (message) => {
            if (!signal.aborted && (typeof token === "string" || typeof token === "number"))
              notify?.({
                jsonrpc: "2.0",
                method: "notifications/progress",
                params: { progressToken: token, progress: ++progress, message },
              });
          },
        );
        // Only the renderer returns the package identity. An edition mismatch returns a bare stale_target.
        const structuredContent =
          name === "open_app" &&
          reply.status === "stale_target" &&
          typeof reply.editionId === "string"
            ? {
                ...reply,
                message:
                  "If Desktop is showing Chat, select My Apps in the sidebar. Check app_get_context and retry only if the requested edition is still current.",
              }
            : reply;
        if (
          notes &&
          name === "app_list_tools" &&
          structuredContent.status === "ok" &&
          typeof structuredContent.appId === "string" &&
          typeof structuredContent.target === "string" &&
          !signal.aborted
        )
          notesBinding = { appId: structuredContent.appId, target: structuredContent.target };
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: !["ok", "opened", "already_installed", "up_to_date"].includes(
              structuredContent.status,
            ),
            structuredContent,
            content: [{ type: "text", text: JSON.stringify(structuredContent) }],
          },
        };
      }
      try {
        const result = await handleToolCall(name, args);
        return { jsonrpc: "2.0", id, result };
      } catch (error) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: error instanceof Error ? error.message : "Tool call failed.",
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return {
    consent,
    handleMessage,
    serveStdio(input: NodeJS.ReadableStream, output: { write(chunk: string): unknown }) {
      const rl = NodeReadline.createInterface({ input, crlfDelay: Infinity });
      rl.on("close", () => {
        for (const controller of active.values()) controller.abort();
      });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        void (async () => {
          try {
            const parsed = JSON.parse(trimmed) as JsonRpcRequest;
            const reply = await handleMessage(parsed, (notification) =>
              output.write(JSON.stringify(notification) + "\n"),
            );
            if (reply) output.write(`${JSON.stringify(reply)}\n`);
          } catch {
            output.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32700, message: "Parse error" },
              })}\n`,
            );
          }
        })();
      });
      return rl;
    },
    async startHttp(port = 0) {
      if (options.desktop) throw new Error("Desktop commands require stdio.");
      const server = NodeHttp.createServer((req, res) => {
        if (req.url !== "/mcp") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Not found" }));
          return;
        }
        if (req.method === "DELETE") {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method !== "POST") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }
        let raw = "";
        req.on("data", (chunk) => {
          raw += String(chunk);
        });
        req.on("end", () => {
          void (async () => {
            try {
              const parsed = JSON.parse(raw) as JsonRpcRequest;
              const reply = await handleMessage(parsed);
              if (!reply) {
                res.writeHead(202);
                res.end();
                return;
              }
              res.writeHead(200, {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              });
              res.end(JSON.stringify(reply));
            } catch {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32700, message: "Parse error" },
                }),
              );
            }
          })();
        });
      });
      await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Expected TCP server address");
      return {
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/mcp`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
      };
    },
  };
}
