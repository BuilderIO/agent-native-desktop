export interface HostConnectorSpec {
  readonly hostId: "claude-desktop" | "claude-code" | "chatgpt-desktop" | "codex";
  readonly displayName: string;
  readonly transport: "stdio" | "streamable-http";
  readonly mcpAppsSupport: "embedded-iframe" | "tool-only-fallback";
  readonly nativeLaunchSupport: boolean;
  readonly configPathHint: string;
  readonly snippet: string;
  readonly proofNotes: string;
}

export function buildHostConnectorManifests(options: {
  // Absolute, because GUI hosts on macOS start servers without the login shell PATH.
  readonly nodePath: string;
  readonly cliScriptPath: string;
  readonly desktop?: boolean;
  readonly figcraftView?: boolean;
  readonly launcherRoot: string;
  readonly consentFilePath: string;
  readonly httpEndpointUrl: string;
}): readonly HostConnectorSpec[] {
  const baseArgs = [
    options.cliScriptPath,
    "--launcher-root",
    options.launcherRoot,
    "--consent-file",
    options.consentFilePath,
  ];
  if (options.desktop)
    return [
      {
        hostId: "claude-desktop",
        displayName: "Claude Desktop (experimental local Desktop commands)",
        transport: "stdio",
        mcpAppsSupport: options.figcraftView ? "embedded-iframe" : "tool-only-fallback",
        nativeLaunchSupport: true,
        configPathHint: "~/Library/Application Support/Claude/claude_desktop_config.json",
        snippet: JSON.stringify(
          {
            mcpServers: {
              "agent-native-apps": {
                command: options.nodePath,
                args: [
                  ...baseArgs,
                  "--desktop",
                  ...(options.figcraftView ? ["--experimental-figcraft-view"] : []),
                  "--host",
                  "claude-desktop",
                  "--transport",
                  "stdio",
                ],
              },
            },
          },
          null,
          2,
        ),
        proofNotes:
          "Requires the macOS launcher and AGENT_NATIVE_DESKTOP_MCP=claude-desktop on the running Desktop process. Use its launcher-packages directory. Grant, list and revoke exact app access with --grant, --list-grants and --revoke. Printing writes no grants or host settings.",
      },
    ];
  return [
    {
      hostId: "claude-desktop",
      displayName: "Claude Desktop (19.9903.1)",
      transport: "stdio",
      mcpAppsSupport: "embedded-iframe",
      nativeLaunchSupport: true,
      configPathHint: "~/Library/Application Support/Claude/claude_desktop_config.json",
      snippet: JSON.stringify(
        {
          mcpServers: {
            "agent-native-apps": {
              command: options.nodePath,
              args: [...baseArgs, "--host", "claude-desktop", "--transport", "stdio"],
            },
          },
        },
        null,
        2,
      ),
      proofNotes:
        "Claude.app 19.9903.1 bundles io.modelcontextprotocol/ui, text/html;profile=mcp-app, and ui:// support for embedded companion panels while launching native Blender.app via the single connector.",
    },
    {
      hostId: "claude-code",
      displayName: "Claude Code CLI (2.1.346)",
      transport: "stdio",
      mcpAppsSupport: "tool-only-fallback",
      nativeLaunchSupport: true,
      configPathHint: "claude mcp add --transport stdio agent-native-apps -- node ...",
      snippet: [
        "claude mcp add --transport stdio agent-native-apps --",
        options.nodePath,
        ...baseArgs,
        "--host",
        "claude-code",
        "--transport",
        "stdio",
      ].join(" "),
      proofNotes:
        "Claude Code CLI connects over stdio MCP and invokes all unified app tools + native OS launch, gracefully degrading ui:// resources to structured JSON/text in terminal.",
    },
    {
      hostId: "codex",
      displayName: "Codex CLI (0.177.4)",
      transport: "stdio",
      mcpAppsSupport: "tool-only-fallback",
      nativeLaunchSupport: true,
      configPathHint: "~/.codex/config.toml",
      snippet: [
        "[mcp_servers.agent_native_apps]",
        `command = ${JSON.stringify(options.nodePath)}`,
        `args = ${JSON.stringify([...baseArgs, "--host", "codex", "--transport", "stdio"])}`,
      ].join("\n"),
      proofNotes:
        "Codex CLI 0.177.4 parses ui:// and openai/outputTemplate metadata and executes unified app tools + native Blender launch; terminal surface has no embedded HTML iframe.",
    },
    {
      hostId: "chatgpt-desktop",
      displayName: "ChatGPT Desktop (26.1209.22210)",
      transport: "streamable-http",
      mcpAppsSupport: "embedded-iframe",
      nativeLaunchSupport: true,
      configPathHint:
        "ChatGPT Desktop -> Settings -> Connectors -> Custom MCP Server (Streamable HTTP)",
      snippet: JSON.stringify(
        {
          name: "Agent Native Apps",
          transport: "streamable-http",
          url: options.httpEndpointUrl,
          protocolExtensions: ["io.modelcontextprotocol/ui", "openai/outputTemplate"],
        },
        null,
        2,
      ),
      proofNotes:
        "ChatGPT.app 26.1209.22210 bundles io.modelcontextprotocol/ui, text/html;profile=mcp-app, ui://, and openai/outputTemplate in app.asar/webview.asar; connects to Streamable HTTP MCP endpoints.",
    },
  ];
}
