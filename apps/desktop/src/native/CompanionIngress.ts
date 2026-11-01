// @effect-diagnostics globalTimers:off -- Child EOF cleanup and exact-PID escalation continue after the requesting fiber is cancelled. Timers are unrefed and cleared on child exit.
// @effect-diagnostics nodeBuiltinImport:off - Only main can verify and spawn the installed signed companion over inherited descriptors.
import * as Electron from "electron";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import { createCompanionReturn } from "@agent-native/native/companion";
import type { CallerContext } from "@agent-native/runtime/core";

import { companionWarnings } from "./CompanionWarnings.ts";
const origin = "https://beta.clips.agent-native.com";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function createCompanionIngress(options: {
  resourcesPath: string;
  getWindow(): Electron.BrowserWindow | null;
  isCurrent(context: CallerContext): Promise<boolean>;
}) {
  const helper = NodePath.join(options.resourcesPath, "native/agent-native-companion-identity");
  const identity = async (args: string[]) => {
    const text = await new Promise<string>((resolve, reject) =>
      NodeChildProcess.execFile(
        helper,
        args,
        { timeout: 10000, maxBuffer: 16384, env: { PATH: "/usr/bin:/bin" } },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      ),
    );
    const value: unknown = JSON.parse(text);
    if (!object(value) || value.status !== "ok")
      throw new Error("Compatible signed companion unavailable");
    return value;
  };
  return async (context: CallerContext, signal: AbortSignal) => {
    if (
      context.connection.authority !== origin ||
      context.connection.workspaceId.startsWith("personal:")
    )
      throw new Error("Open an authenticated Clips beta workspace first");
    const located = await identity(["locate"]);
    if (
      typeof located.executable !== "string" ||
      typeof located.bundlePath !== "string" ||
      located.bundleId !== "com.clips.tray" ||
      !NodePath.isAbsolute(located.executable) ||
      !located.executable.startsWith(located.bundlePath + "/Contents/MacOS/")
    )
      throw new Error("Companion identity unavailable");
    const executable = located.executable;
    const bundlePath = located.bundlePath;
    return createCompanionReturn({
      executable,
      isCurrent: options.isCurrent,
      verifyExecutable: async (path) => {
        const fresh = await identity(["locate"]);
        return (
          fresh.executable === path &&
          fresh.bundlePath === bundlePath &&
          fresh.bundleId === "com.clips.tray"
        );
      },
      async start(path) {
        const child = NodeChildProcess.spawn(path, ["--agent-native-return-fd=3"], {
          env: { PATH: "/usr/bin:/bin" },
          stdio: ["ignore", "ignore", "pipe", "pipe"],
        });
        child.stderr?.setEncoding("utf8");
        const collectWarnings = companionWarnings.collect();
        child.stderr?.on("data", collectWarnings);
        let stopping = false;
        const stop = () => {
          if (stopping) return;
          stopping = true;
          (child.stdio[3] as NodeStream.Duplex | null)?.destroy();
          // EOF lets the owned companion finalize capture before removing its run directory.
          const terminate = setTimeout(() => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            companionWarnings.interrupted();

            child.kill("SIGTERM");
            const kill = setTimeout(() => {
              if (child.exitCode === null && child.signalCode === null) {
                companionWarnings.interrupted();
                child.kill("SIGKILL");
              }
            }, 5000);
            kill.unref();
            child.once("exit", () => clearTimeout(kill));
          }, 90000);
          terminate.unref();
          child.once("exit", () => clearTimeout(terminate));
        };
        try {
          await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
          });
          if (signal.aborted || child.pid === undefined) throw new Error("Companion cancelled");
          await identity(["verify", String(child.pid), "com.clips.tray", bundlePath]);
          const channel = child.stdio[3] as NodeStream.Duplex | null;
          if (!channel || typeof channel.write !== "function")
            throw new Error("Companion channel unavailable");
          return { channel, stop };
        } catch (error) {
          stop();
          throw error;
        }
      },
      async insert(owner, clip) {
        if (signal.aborted || !(await options.isCurrent(owner)))
          throw new Error("Companion scope revoked");
        const main = options.getWindow();
        if (!main || main.isDestroyed()) throw new Error("Desktop unavailable");
        const candidates = Electron.webContents.getAllWebContents().filter((guest) => {
          if (
            guest.isDestroyed() ||
            guest.getType() !== "webview" ||
            guest.hostWebContents !== main.webContents
          )
            return false;
          try {
            return new URL(guest.getURL()).origin === origin;
          } catch {
            return false;
          }
        });
        if (candidates.length !== 1)
          throw new Error("Open the authenticated Clips workspace first");
        if (signal.aborted || !(await options.isCurrent(owner)))
          throw new Error("Companion scope revoked");
        main.webContents.send("desktop:native-open-app", "clips");
        await candidates[0]!.loadURL(clip.url);
      },
    })(context, signal);
  };
}
