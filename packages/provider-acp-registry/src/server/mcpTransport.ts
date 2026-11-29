import type { AcpRegistrySettings } from "../settings.ts";

// AcpRegistrySupport.validateLocalExecutable refuses .cmd/.bat on Windows, so only native
// executables are launchable.
const COMMAND_CODE_EXECUTABLES = /^(?:cmdc|command-code|commandcode)(?:\.exe)?$/iu;
const HERMES_EXECUTABLES = /^hermes(?:\.exe)?$/iu;
const COMMAND_CODE_ENTRY_POINTS = [
  /(?:^|[\\/])node_modules[\\/]command-code[\\/]/iu,
  /(?:^|[\\/])command-code[\\/]dist[\\/](?:index|cli)\.mjs$/iu,
];

const isHermesAcp = (settings: AcpRegistrySettings): boolean =>
  settings.source === "local" &&
  HERMES_EXECUTABLES.test(settings.commandPath.split(/[\\/]/u).pop() ?? "") &&
  settings.commandArgs.includes("acp");

/**
 * Command Code cannot start the stdio bridge on Windows (cmd.exe splits the T3 path at the space).
 * Hermes gives each editor MCP server five seconds to start, which a stdio bridge misses on a busy
 * machine, so the turn runs without T3's tools and without an error.
 */
export function prefersHttpMcpTransport(settings: AcpRegistrySettings): boolean {
  if (settings.source !== "local") {
    return false;
  }
  const executable = settings.commandPath.split(/[\\/]/u).pop() ?? "";
  return (
    COMMAND_CODE_EXECUTABLES.test(executable) ||
    isHermesAcp(settings) ||
    settings.commandArgs.some((argument) =>
      COMMAND_CODE_ENTRY_POINTS.some((pattern) => pattern.test(argument)),
    )
  );
}

/** Hermes takes HTTP MCP servers but its initialize reply never lists mcpCapabilities, so it is not asked. */
export function acceptsHttpMcpWithoutAdvertising(settings: AcpRegistrySettings): boolean {
  return isHermesAcp(settings);
}
