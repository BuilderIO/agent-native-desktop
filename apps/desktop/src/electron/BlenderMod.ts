// @effect-diagnostics nodeBuiltinImport:off -- Containment removes any previously installed Blender startup scripts under the desktop launcher profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const BLENDER_MOD = {
  id: "agent-native-studio",
  name: "Agent Native Bridge & Scene Comments",
  version: "0.0.0-disabled",
  summary: "Temporarily paused while safe scene isolation and bytecode containment are verified.",
} as const;

function activeModScriptsRoot(blenderRoot: string) {
  return NodePath.join(blenderRoot, "mods", "active", "scripts");
}

export function activeModScriptPath(blenderRoot: string) {
  return NodePath.join(activeModScriptsRoot(blenderRoot), "startup", "agent_native_bridge.py");
}

export async function purgeBlenderModFiles(blenderRoot: string) {
  await NodeFSP.rm(NodePath.join(blenderRoot, "mods"), { recursive: true, force: true }).catch(
    () => {},
  );
  return { installed: false, path: null as string | null };
}

export async function hasActiveBlenderMod(blenderRoot: string) {
  const info = await NodeFSP.lstat(activeModScriptPath(blenderRoot)).catch(() => undefined);
  return Boolean(info?.isFile());
}
