// @effect-diagnostics nodeBuiltinImport:off -- Electron owns the lifetime of its bundled macOS helper.
// @effect-diagnostics globalTimers:off -- Bound the startup handshake with the native process.
import * as NodeChildProcess from "node:child_process";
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
  const source = NodePath.join(root, "agent-native/mods/ghostty/mods/toggle-tabs/ToggleTabs.swift");
  await NodeFSP.access(source);
  return { file: "/usr/bin/swift", args: [source] };
}

export function createGhosttyToggleTabs(resolve = resolveHelper) {
  let active: { pid: number; child: NodeChildProcess.ChildProcess } | undefined;

  function stop() {
    active?.child.kill();
    active = undefined;
  }

  async function start(pid: number, appPath: string) {
    if (active?.pid === pid) return;
    const { file, args } = await resolve(false);
    stop();
    const child = NodeChildProcess.spawn(file, [...args, String(pid), appPath], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    active = { pid, child };
    await new Promise<void>((ready, reject) => {
      function failed() {
        clearTimeout(timeout);
        if (active?.child === child) active = undefined;
        reject(
          new Error("Could not start Toggle tabs. Check Accessibility access and reopen Ghostty."),
        );
      }
      const timeout = setTimeout(() => {
        child.kill();
        failed();
      }, 10_000);
      child.once("error", failed);
      child.once("exit", failed);
      child.stdout.once("data", (data: Buffer) => {
        if (data.toString().trim() !== "ready") {
          child.kill();
          failed();
          return;
        }
        clearTimeout(timeout);
        ready();
      });
    });
  }

  return { prepare: () => resolve(true), start, stop };
}
