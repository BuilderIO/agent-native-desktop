// oxlint-disable effecttsgo/node-builtin-import -- Verifies the pinned Chrome profile through its files and listener process.
// oxlint-disable effecttsgo/global-fetch -- Loopback-only DevTools discovery at a Promise boundary.
// oxlint-disable effecttsgo/global-timers -- The loopback handshake watchdog runs outside any Effect fiber.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const TIMEOUT_MS = 3000;

// QA sets AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR so web links reach one guarded Chrome
// profile; the URL travels over loopback DevTools, never in process arguments or logs.
export const pinnedBrowserProfileDir = (): string | undefined => {
  const dir = process.env.AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR;
  return dir !== undefined && NodePath.isAbsolute(dir) ? dir : undefined;
};

const canonical = (path: string) => NodeFSP.realpath(path).catch(() => NodePath.resolve(path));

const run = (file: string, args: ReadonlyArray<string>) =>
  new Promise<string>((resolve, reject) =>
    NodeChildProcess.execFile(file, args, { timeout: TIMEOUT_MS }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    ),
  );

// Both homes matter: an isolated signed HOME differs from the macOS user's real one.
const isPersonalChromeProfile = async (dir: string) => {
  const homes = new Set([NodeOS.homedir(), NodeOS.userInfo().homedir]);
  for (const home of homes) {
    const root = await canonical(NodePath.join(home, "Library", "Application Support", "Google"));
    const relative = NodePath.relative(root, dir);
    if (!relative.startsWith("..") && !NodePath.isAbsolute(relative)) return true;
  }
  return false;
};

// Fixed-port profiles have no DevToolsActivePort: the single listener must be a Chrome
// process whose own arguments name this exact user-data-dir and debugging port.
const portIsOwnedByProfile = async (port: number, dir: string) => {
  const pids = new Set(
    (await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]))
      .split("\n")
      .filter((line) => line.startsWith("p"))
      .map((line) => line.slice(1)),
  );
  if (pids.size !== 1) return false;
  const command = await run("/bin/ps", ["-ww", "-o", "command=", "-p", [...pids][0]!]);
  const listenerDir = /(?:^| )--user-data-dir=(.+?)(?= --[A-Za-z]|\s*$)/.exec(command)?.[1];
  return (
    listenerDir !== undefined &&
    command.includes(` --remote-debugging-port=${port}`) &&
    (await canonical(listenerDir)) === dir
  );
};

export const openInPinnedBrowserProfile = async (
  url: string,
  userDataDir: string,
): Promise<boolean> => {
  try {
    const dir = await canonical(userDataDir);
    if (await isPersonalChromeProfile(dir)) return false;

    const activePort = await NodeFSP.readFile(
      NodePath.join(userDataDir, "DevToolsActivePort"),
      "utf8",
    ).catch(() => undefined);
    let port: number;
    let browserPath: string | undefined;
    if (activePort !== undefined) {
      const [portLine, pathLine] = activePort.split("\n");
      port = Number(portLine);
      browserPath = pathLine?.trim();
      if (!browserPath) return false;
    } else {
      port = Number(process.env.AGENT_NATIVE_EXTERNAL_BROWSER_DEBUG_PORT);
    }
    if (!Number.isInteger(port) || port <= 0) return false;
    if (activePort === undefined && !(await portIsOwnedByProfile(port, dir))) return false;

    const version = (await (
      await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    ).json()) as { webSocketDebuggerUrl?: string };
    const endpoint = new URL(version.webSocketDebuggerUrl ?? "");
    if (endpoint.hostname !== "127.0.0.1" || endpoint.port !== String(port)) return false;
    if (browserPath !== undefined && endpoint.pathname !== browserPath) return false;

    return await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(endpoint.href);
      const timer = setTimeout(() => finish(false), TIMEOUT_MS);
      const finish = (opened: boolean) => {
        clearTimeout(timer);
        socket.close();
        resolve(opened);
      };
      socket.addEventListener("open", () =>
        socket.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url } })),
      );
      socket.addEventListener("message", (event) => {
        const reply = JSON.parse(String(event.data)) as { id?: number; error?: unknown };
        if (reply.id === 1) finish(reply.error === undefined);
      });
      socket.addEventListener("error", () => finish(false));
    });
  } catch {
    return false;
  }
};
