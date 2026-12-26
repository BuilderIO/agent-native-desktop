// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the bundled helper and its binary pipes.
import {
  cutoutLimits,
  validCutoutRequest,
  type CutoutReply,
} from "@agent-native/shell/photoCutout";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const bundledHelpers = { cutout: "agent-native-cutout" } as const;
const deadlineMs = 20_000;

export function photoCutoutExecutable(
  environment: { platform: NodeJS.Platform; isPackaged: boolean; resourcesPath: string },
  kernelRelease: string,
) {
  const major = Number(kernelRelease.split(".")[0]);
  if (
    !environment.isPackaged ||
    environment.platform !== "darwin" ||
    !Number.isInteger(major) ||
    major < 23 ||
    !NodePath.isAbsolute(environment.resourcesPath)
  )
    return undefined;
  const path = NodePath.join(environment.resourcesPath, "native", bundledHelpers.cutout);
  try {
    if (!NodeFS.lstatSync(path).isFile()) return undefined;
    NodeFS.accessSync(path, NodeFS.constants.X_OK);
    return path;
  } catch {
    return undefined;
  }
}

function launch(path: string, width: number, height: number) {
  return NodeChildProcess.spawn(path, [String(width), String(height)], {
    shell: false,
    env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    stdio: ["pipe", "pipe", "ignore"],
  });
}

type Owner = Pick<Electron.WebContents, "id" | "on" | "once" | "removeListener" | "isDestroyed">;

export function createPhotoCutout(executable: string | undefined, start = launch) {
  let current: { id: string; owner: Owner; cancel: () => void } | undefined;

  async function handle(input: unknown, owner: Owner): Promise<CutoutReply> {
    if (!validCutoutRequest(input)) return { error: "invalid_image" };
    if (input.action === "status") return { available: !!executable, ...cutoutLimits };
    if (input.action === "cancel") {
      if (current?.owner === owner && current.id === input.id) current.cancel();
      return { error: "cancelled" };
    }
    if (input.action !== "run" || !executable) return { error: "unavailable" };
    if (current) return { error: "busy" };
    if (owner.isDestroyed()) return { error: "cancelled" };
    const { id, width, height, rgba } = input;
    const mask = new Uint8Array(width * height);
    let child: ReturnType<typeof launch>;
    try {
      child = start(executable, width, height);
    } catch {
      return { error: "failed" };
    }
    return new Promise<CutoutReply>((resolve) => {
      let received = 0;
      let stopped = false;
      function release() {
        clearTimeout(timer);
        owner.removeListener("destroyed", cancel);
        owner.removeListener("render-process-gone", cancel);
        owner.removeListener("did-start-navigation", navigate);
        if (current?.cancel === cancel) current = undefined;
      }
      function navigate(details: Electron.WebContentsDidStartNavigationEventParams) {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      }
      function stop(error: "cancelled" | "failed" | "timeout") {
        if (stopped) return;
        stopped = true;
        release();
        child.stdout.destroy();
        child.stdin.destroy();
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        resolve({ error });
      }
      const cancel = () => stop("cancelled");
      const fail = () => stop("failed");
      // oxlint-disable-next-line effecttsgo/global-timers -- This deadline follows the child process until its close event.
      const timer = setTimeout(() => stop("timeout"), deadlineMs);
      current = { id, owner, cancel };
      owner.once("destroyed", cancel);
      owner.once("render-process-gone", cancel);
      owner.on("did-start-navigation", navigate);
      child.once("error", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      child.stdout.on("data", (chunk: Uint8Array) => {
        if (stopped) return;
        if (chunk.byteLength > mask.byteLength - received) return fail();
        mask.set(chunk, received);
        received += chunk.byteLength;
      });
      child.once("close", (code) => {
        if (stopped) return;
        release();
        stopped = true;
        if (code !== 0 || received !== mask.length) resolve({ error: "failed" });
        else resolve({ mask: mask.buffer });
      });
      child.stdin.end(new Uint8Array(rgba));
    });
  }

  return { handle, close: () => current?.cancel() };
}
