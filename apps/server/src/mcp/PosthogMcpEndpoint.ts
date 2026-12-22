// oxlint-disable effecttsgo/node-builtin-import -- Reads one file Desktop writes into the state directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const POSTHOG_MCP_SERVER = "posthog";
/** `posthog`, or a plugin's server of that name such as `plugin:posthog:posthog`. */
export const isPosthogMcpServer = (name: string) =>
  name === POSTHOG_MCP_SERVER || /^plugin:posthog:/.test(name);

const DISCOVERY_FILE = "posthog-mcp.json";
const PROBE_TIMEOUT_MS = 500;

/**
 * The loopback MCP endpoint Desktop opens for PostHog, only while the person is signed in to
 * PostHog in Desktop. Nothing is returned otherwise, so a provider's own PostHog sign-in is left
 * alone. The URL holds a per-run secret and no token: Desktop adds the bearer.
 */
export async function readPosthogMcpEndpoint(
  stateDir: string,
  doFetch: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const raw = await NodeFSP.readFile(NodePath.join(stateDir, DISCOVERY_FILE), "utf8");
    const url: unknown = JSON.parse(raw)?.url;
    if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/.test(url)) {
      return undefined;
    }
    const status = await doFetch(`${url}/status`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!status.ok) return undefined;
    const body: unknown = await status.json();
    const signedIn =
      typeof body === "object" && body !== null && Reflect.get(body, "signedIn") === true;
    return signedIn ? `${url}/mcp` : undefined;
  } catch {
    return undefined;
  }
}
