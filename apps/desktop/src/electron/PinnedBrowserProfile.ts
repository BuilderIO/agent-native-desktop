// @effect-diagnostics nodeBuiltinImport:off -- Reads the pinned Chrome profile's DevToolsActivePort file.
// @effect-diagnostics globalFetch:off -- Loopback-only DevTools discovery at a Promise boundary.
// @effect-diagnostics globalTimers:off -- The loopback handshake watchdog runs outside any Effect fiber.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const TIMEOUT_MS = 3000;

// QA sets AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR so web links reach one guarded Chrome
// profile. Its DevToolsActivePort must match the browser id served on loopback; the URL
// travels over that socket, never in process arguments or logs.
export const pinnedBrowserProfileDir = (): string | undefined => {
  const dir = process.env.AGENT_NATIVE_EXTERNAL_BROWSER_USER_DATA_DIR;
  return dir !== undefined && NodePath.isAbsolute(dir) ? dir : undefined;
};

export const openInPinnedBrowserProfile = async (
  url: string,
  userDataDir: string,
): Promise<boolean> => {
  try {
    const chromeRoot = NodePath.join(NodeOS.homedir(), "Library", "Application Support", "Google");
    const relativeToChrome = NodePath.relative(chromeRoot, NodePath.resolve(userDataDir));
    if (!relativeToChrome.startsWith("..") && !NodePath.isAbsolute(relativeToChrome)) return false;

    const [portLine, browserPath] = (
      await NodeFSP.readFile(NodePath.join(userDataDir, "DevToolsActivePort"), "utf8")
    ).split("\n");
    const port = Number(portLine);
    if (!Number.isInteger(port) || port <= 0 || !browserPath) return false;

    const version = (await (
      await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    ).json()) as { webSocketDebuggerUrl?: string };
    const endpoint = new URL(version.webSocketDebuggerUrl ?? "");
    if (endpoint.hostname !== "127.0.0.1" || endpoint.pathname !== browserPath.trim()) return false;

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
