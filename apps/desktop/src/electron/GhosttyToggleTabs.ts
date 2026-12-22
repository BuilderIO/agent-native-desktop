// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the lifetime of its bundled macOS helper.
import { createNativeModHelper } from "./NativeModHelper.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

async function resolveHelper(prompt: boolean) {
  const { app, systemPreferences } = await import("electron");
  if (!systemPreferences.isTrustedAccessibilityClient(prompt)) {
    throw new Error(
      "Allow Agent Native in System Settings → Privacy & Security → Accessibility, then try again.",
    );
  }
  if (app.isPackaged) {
    const file = NodePath.join(process.resourcesPath, "native", "agent-native-ghostty-tabs");
    await NodeFSP.access(file, NodeFSP.constants.X_OK);
    return { file, args: [] };
  }
  const root = NodePath.resolve(
    import.meta.dirname,
    NodePath.basename(import.meta.dirname) === "dist-electron" ? "../../.." : "../../../..",
  );
  const source = NodePath.join(
    root,
    "agent-native/upstream/mods/ghostty/mods/toggle-tabs/ToggleTabs.swift",
  );
  await NodeFSP.access(source);
  return { file: "/usr/bin/swift", args: [source] };
}

export function createGhosttyToggleTabs(resolve = resolveHelper) {
  return {
    prepare: () => resolve(true),
    ...createNativeModHelper(async (pid, appPath) => {
      const { file, args } = await resolve(false);
      return { file, args: [...args, String(pid), appPath] };
    }, "Could not start Toggle tabs. Check Accessibility access and reopen Ghostty."),
  };
}
