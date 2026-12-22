// oxlint-disable effecttsgo/global-timers -- Child EOF cleanup and exact-PID escalation continue after the requesting fiber is cancelled. Timers are unrefed and cleared on child exit.
// oxlint-disable effecttsgo/node-builtin-import -- Only main can verify and spawn the installed signed companion over inherited descriptors.
import * as Electron from "electron";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import { createCompanionReturn, type ReturnedClip } from "@agent-native/native/companion";
import { clipsAppBase, clipsUrlUnderBase, type CallerContext } from "@agent-native/runtime/core";

import { companionWarnings } from "./CompanionWarnings.ts";
import { navigateAppGuest } from "./NativeAppRoutes.ts";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
interface CompanionIngressOptions {
  resourcesPath: string;
  getWindow(): Electron.BrowserWindow | null;
  isCurrent(context: CallerContext): Promise<boolean>;
}
export function createCompanionIngress(options: CompanionIngressOptions) {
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
    const base = clipsAppBase(context.connection.authority);
    if (!base || context.connection.workspaceId.startsWith("personal:"))
      throw new Error("Open an authenticated Clips workspace first");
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
      insert: (owner, clip) => insertCompanionReturn(options, owner, clip, signal),
    })(context, signal);
  };
}

export async function insertCompanionReturn(
  options: CompanionIngressOptions,
  owner: CallerContext,
  clip: ReturnedClip,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || !(await options.isCurrent(owner)))
    throw new Error("Companion scope revoked");
  const appBase = clipsAppBase(owner.connection.authority);
  if (!appBase) throw new Error("Companion scope revoked");
  const main = options.getWindow();
  if (!main || main.isDestroyed()) throw new Error("Desktop unavailable");
  const guest = await new Promise<Electron.WebContents>((resolve, reject) => {
    const observed = new Set<Electron.WebContents>();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancelled);
      main.webContents.off("did-attach-webview", attached);
      main.webContents.off("destroyed", cancelled);
      for (const view of observed) {
        view.off("did-navigate", check);
        view.off("did-finish-load", check);
        view.off("destroyed", check);
      }
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const cancelled = () => fail("Companion scope revoked");
    const check = () => {
      if (settled) return;
      if (signal.aborted || options.getWindow() !== main || main.isDestroyed()) {
        cancelled();
        return;
      }
      const candidates = Electron.webContents.getAllWebContents().filter((view) => {
        if (
          view.isDestroyed() ||
          view.getType() !== "webview" ||
          view.hostWebContents !== main.webContents
        )
          return false;
        watch(view);
        try {
          return clipsUrlUnderBase(view.getURL(), appBase);
        } catch {
          return false;
        }
      });
      if (candidates.length > 1) fail("Ambiguous Clips workspace");
      else if (candidates.length === 1) {
        settled = true;
        cleanup();
        resolve(candidates[0]!);
      }
    };
    const watch = (view: Electron.WebContents) => {
      if (observed.has(view)) return;
      observed.add(view);
      view.on("did-navigate", check);
      view.on("did-finish-load", check);
      view.on("destroyed", check);
    };
    const attached = (_event: Electron.Event, view: Electron.WebContents) => {
      watch(view);
      check();
    };
    const timeout = setTimeout(() => fail("Clips workspace did not open"), 10000);
    timeout.unref();
    signal.addEventListener("abort", cancelled, { once: true });
    main.webContents.on("did-attach-webview", attached);
    main.webContents.once("destroyed", cancelled);
    // Settings removes the guest. Ask the shell to mount it before waiting for navigation.
    main.webContents.send("desktop:native-open-app", "clips");
    check();
  });
  const current = await options.isCurrent(owner);
  if (
    !current ||
    signal.aborted ||
    options.getWindow() !== main ||
    main.isDestroyed() ||
    guest.isDestroyed() ||
    guest.hostWebContents !== main.webContents ||
    !clipsUrlUnderBase(guest.getURL(), appBase)
  )
    throw new Error("Companion scope revoked");
  await navigateAppGuest(guest, clip.url);
}
