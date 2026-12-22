// oxlint-disable effecttsgo/node-builtin-import -- Resolves trusted OS paths at the Electron boundary.
import * as NodePath from "node:path";

/** Inputs are collected by the desktop main process, never by a caller or renderer. */
export function chromeProfileRoot(input: {
  platform: NodeJS.Platform;
  appData: string;
  stateDir: string;
  argv: readonly string[];
}): string | undefined {
  if (
    input.argv.some((arg) => arg.startsWith("--agent-native-proof-profile=")) ||
    input.argv.includes("--agent-native-verify")
  ) {
    return NodePath.join(input.stateDir, "chrome-profile");
  }
  if (input.platform !== "darwin" || !NodePath.isAbsolute(input.appData)) return undefined;
  return NodePath.join(input.appData, "Google", "Chrome");
}
