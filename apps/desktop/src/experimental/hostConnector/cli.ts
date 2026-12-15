// @effect-diagnostics nodeBuiltinImport:off -- Experimental CLI entrypoint for per-host MCP connector prototype.
// @effect-diagnostics globalDate:off -- Experimental CLI entrypoint timestamps handshake traces.
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { createConsentStore, type ConsentScope, type HostId } from "./consentStore.ts";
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

// Prefer the PATH entry (e.g. /opt/homebrew/bin/node) over a versioned Cellar path that upgrades remove.
export function stableNodePath(execPath = process.execPath, path = process.env.PATH ?? "") {
  const real = NodeFS.realpathSync(execPath);
  for (const dir of path.split(NodePath.delimiter)) {
    if (!NodePath.isAbsolute(dir)) continue;
    const candidate = NodePath.join(dir, NodePath.basename(execPath));
    try {
      if (NodeFS.realpathSync(candidate) === real) return candidate;
    } catch {
      // Not on this PATH entry.
    }
  }
  return execPath;
}

const grantFlags = ["--grant", "--revoke", "--revoke-all", "--list-grants"];
const grantScopes: readonly ConsentScope[] = ["read", "launch", "modify", "embed"];

// Terminal-only consent management for the Desktop profile. Not reachable over MCP.
export async function manageDesktopGrants(argv: readonly string[], launcherRoot: string) {
  if (!(await NodeFSP.stat(launcherRoot)).isDirectory())
    throw new Error("The launcher root must be an existing launcher-packages directory.");
  const store = createConsentStore(NodePath.join(launcherRoot, "host-consent.json"));
  const grant = argValue(argv, "--grant");
  const revoke = argValue(argv, "--revoke");
  const appId = grant ?? revoke;
  if (grantFlags.filter((flag) => argv.includes(flag)).length !== 1)
    throw new Error("Use exactly one of " + grantFlags.join(", ") + ".");
  if (
    (argv.includes("--grant") || argv.includes("--revoke")) &&
    !artcraftCatalog.some((entry) => entry.web && entry.id === appId)
  )
    throw new Error("Unknown app id. Use an exact id from desktop_catalog.");
  if (grant !== undefined) {
    const requested = (argValue(argv, "--scopes") ?? "read").split(",");
    const scopes = grantScopes.filter((scope) => scope === "read" || requested.includes(scope));
    if (requested.some((scope) => !grantScopes.includes(scope as ConsentScope)))
      throw new Error("Scopes must be read, launch, modify or embed.");
    await store.grant({ hostId: "claude-desktop", appId: grant, scopes });
  } else if (revoke !== undefined) await store.revoke("claude-desktop", revoke);
  else if (argv.includes("--revoke-all")) await store.revoke("claude-desktop");
  return (await store.list("claude-desktop")).map(({ appId, scopes, expiresAt }) => ({
    appId,
    scopes,
    expiresAt,
  }));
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
  if (grantFlags.some((flag) => process.argv.includes(flag))) {
    if (!parsed.desktop) throw new Error("Grant management requires --desktop.");
    const grants = await manageDesktopGrants(process.argv, parsed.launcherRoot);
    process.stdout.write(`${JSON.stringify({ grants }, null, 2)}\n`);
    return;
  }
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
      nodePath: stableNodePath(),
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
  await main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
