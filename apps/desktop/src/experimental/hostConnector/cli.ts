// @effect-diagnostics nodeBuiltinImport:off -- Experimental CLI entrypoint for per-host MCP connector prototype.
// @effect-diagnostics globalDate:off -- Experimental CLI entrypoint timestamps handshake traces.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { type HostId } from "./consentStore.ts";
import { buildHostConnectorManifests } from "./hostManifests.ts";
import { createHostConnectorCore } from "./mcpAppsServer.ts";

function argValue(argv: readonly string[], flag: string, fallback?: string) {
  const index = argv.indexOf(flag);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : fallback;
}

export function parseHostConnectorArgs(argv: readonly string[]) {
  const launcherRoot =
    argValue(
      argv,
      "--launcher-root",
      NodePath.join(NodeOS.homedir(), ".agent-native-experimental", "launcher"),
    ) ?? NodePath.join(NodeOS.homedir(), ".agent-native-experimental", "launcher");
  return {
    hostId: (argValue(argv, "--host", "claude-desktop") ?? "claude-desktop") as HostId,
    desktop: argv.includes("--desktop"),
    figcraftView: argv.includes("--experimental-figcraft-view"),
    transport: argValue(argv, "--transport", "stdio") ?? "stdio",
    launcherRoot,
    consentFilePath:
      argValue(argv, "--consent-file", NodePath.join(launcherRoot, "host-consent.json")) ??
      NodePath.join(launcherRoot, "host-consent.json"),
    traceFile: argValue(argv, "--trace-file"),
    printManifests: argv.includes("--print-manifests"),
    port: Number(argValue(argv, "--port", "0")),
  };
}

async function main() {
  const parsed = parseHostConnectorArgs(process.argv);
  if (
    parsed.desktop &&
    (parsed.transport !== "stdio" ||
      parsed.hostId !== "claude-desktop" ||
      !argValue(process.argv, "--launcher-root") ||
      !NodePath.isAbsolute(parsed.launcherRoot) ||
      parsed.traceFile !== undefined ||
      parsed.consentFilePath !== NodePath.join(parsed.launcherRoot, "host-consent.json"))
  )
    throw new Error(
      "Desktop mode requires Claude Desktop, stdio and an explicit launcher root with its own consent file.",
    );
  const core = createHostConnectorCore({
    desktop: parsed.desktop,
    figcraftView: parsed.figcraftView,
    hostId: parsed.hostId,
    launcherRoot: parsed.launcherRoot,
    consentFilePath: parsed.consentFilePath,
    onHandshake: (info) => {
      if (!parsed.traceFile) return;
      void NodeFSP.mkdir(NodePath.dirname(parsed.traceFile), { recursive: true })
        .then(() =>
          NodeFSP.writeFile(
            parsed.traceFile!,
            JSON.stringify({ hostId: parsed.hostId, timestamp: Date.now(), ...info }, null, 2),
          ),
        )
        .catch(() => {});
    },
  });

  if (parsed.printManifests) {
    const specs = buildHostConnectorManifests({
      cliScriptPath: NodePath.resolve(process.argv[1] ?? "cli.ts"),
      desktop: parsed.desktop,
      figcraftView: parsed.figcraftView,
      launcherRoot: parsed.launcherRoot,
      consentFilePath: parsed.consentFilePath,
      httpEndpointUrl: "http://127.0.0.1:41937/mcp",
    });
    process.stdout.write(`${JSON.stringify(specs, null, 2)}\n`);
  } else if (parsed.transport === "http") {
    const started = await core.startHttp(Number.isFinite(parsed.port) ? parsed.port : 0);
    process.stdout.write(`${JSON.stringify({ url: started.url, hostId: parsed.hostId })}\n`);
  } else {
    core.serveStdio(process.stdin, process.stdout);
  }
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  await main();
}
