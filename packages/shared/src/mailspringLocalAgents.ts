/**
 * Consent lives in Desktop's `state.json`, never Mailspring's config, which Mailspring rewrites.
 * The bearer token goes only to a listener that descends from the Mailspring process Desktop started.
 */

export const MAILSPRING_READ_TOOLS = [
  "list_accounts",
  "list_folders",
  "search_mail",
  "list_threads",
  "get_thread",
  "get_message",
] as const;

export type MailspringReadTool = (typeof MAILSPRING_READ_TOOLS)[number];

export type MailspringLinkRefusal =
  | "off"
  | "not_installed"
  | "closed"
  | "restart_needed"
  | "access_changed"
  | "unverified";

export type MailspringAgentLink =
  | { readonly ok: true; readonly port: number; readonly token: string }
  | { readonly ok: false; readonly code: MailspringLinkRefusal; readonly message: string };

export interface MailspringProbe {
  readonly readText: (path: string) => Promise<string | undefined>;
  readonly exists: (path: string) => Promise<boolean>;
  /** Runs a read-only system tool and returns its stdout, or undefined when it fails. */
  readonly run: (file: string, args: readonly string[]) => Promise<string | undefined>;
  readonly join: (...parts: string[]) => string;
}

const MESSAGES: Record<MailspringLinkRefusal, string> = {
  off: "Local agents is off for Mailspring. The user can turn it on in the Mailspring page of the Store.",
  not_installed: "Mailspring is not installed from the Store on this Mac.",
  closed: "Mailspring is closed. Ask the user to open it from the Store; agent access follows.",
  restart_needed:
    "Mailspring was opened before Local agents was turned on. Ask the user to close and reopen it.",
  access_changed:
    "Mailspring's local MCP access level is not read-only, so Agent Native will not use it. Ask the user to set it back to read-only.",
  unverified:
    "Mailspring's local MCP server is not reachable or is not the Mailspring Agent Native opened.",
};

const refuse = (code: MailspringLinkRefusal): MailspringAgentLink => ({
  ok: false,
  code,
  message: MESSAGES[code],
});

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function readJson(probe: MailspringProbe, path: string) {
  const text = await probe.readText(path);
  if (text === undefined) return undefined;
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function parsePid(text: string | undefined) {
  const pid = Number(text?.trim());
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

async function descendsFrom(probe: MailspringProbe, pid: number, root: number) {
  let current = pid;
  for (let hop = 0; hop < 8; hop += 1) {
    if (current === root) return true;
    const parent = parsePid(await probe.run("/bin/ps", ["-o", "ppid=", "-p", String(current)]));
    if (parent === undefined || parent <= 1) return false;
    current = parent;
  }
  return false;
}

/** Process ids listening on this loopback port, or undefined when anything else listens on it. */
function loopbackListeners(output: string, port: number): readonly number[] | undefined {
  const pids: number[] = [];
  let owner: number | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      owner = parsePid(line.slice(1));
      if (owner === undefined) return undefined;
      pids.push(owner);
    } else if (line.startsWith("n")) {
      if (line.slice(1) !== `127.0.0.1:${port}`) return undefined;
    }
  }
  return pids;
}

/**
 * The link is live only when Local agents is on, the running Mailspring was started with it, its
 * access level is still read-only and the listener on its port belongs to that process.
 */
export async function resolveMailspringAgentLink(
  base: string,
  probe: MailspringProbe,
): Promise<MailspringAgentLink> {
  const state = await readJson(probe, probe.join(base, "state.json"));
  if (state === undefined || state.agentsEnabled !== true) return refuse("off");
  const sourceDir = probe.join(base, "source");
  const electron = probe.join(
    sourceDir,
    "node_modules",
    "electron",
    "dist",
    "Electron.app",
    "Contents",
    "MacOS",
    "Electron",
  );
  if (!(await probe.exists(probe.join(sourceDir, "app", "mailsync")))) {
    return refuse("not_installed");
  }
  const pid = typeof state.pid === "number" ? state.pid : undefined;
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return refuse("closed");
  const command = (await probe.run("/bin/ps", ["-o", "command=", "-p", String(pid)]))?.trim();
  if (!command?.startsWith(electron)) return refuse("closed");
  if (asObject(state.launchedWith).agents !== true) return refuse("restart_needed");

  const config = await readJson(probe, probe.join(base, "profile", "config.json"));
  const mcp = asObject(asObject(asObject(config?.["*"]).core).mcp);
  if (mcp.enabled !== true) return refuse("off");
  if (mcp.accessLevel !== "read-only") return refuse("access_changed");
  const port = mcp.port;
  const token = mcp.token;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    typeof token !== "string" ||
    token.length === 0
  ) {
    return refuse("unverified");
  }

  let listening: string | undefined;
  for (const lsof of ["/usr/sbin/lsof", "/usr/bin/lsof"]) {
    listening = await probe.run(lsof, ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"]);
    if (listening !== undefined) break;
  }
  const listeners = listening === undefined ? undefined : loopbackListeners(listening, port);
  if (listeners === undefined || listeners.length === 0) return refuse("unverified");
  for (const listener of listeners) {
    if (!(await descendsFrom(probe, listener, pid))) return refuse("unverified");
  }
  return { ok: true, port, token };
}

export interface MailspringToolResult {
  readonly isError: boolean;
  readonly text: string;
}

const MAX_RESULT_CHARS = 200_000;
const REQUEST_TIMEOUT_MS = 30_000;

function isReadTool(name: string): name is MailspringReadTool {
  return (MAILSPRING_READ_TOOLS as readonly string[]).includes(name);
}

async function rpc(
  fetchImpl: typeof fetch,
  link: { readonly port: number; readonly token: string },
  session: string | undefined,
  body: Record<string, unknown>,
) {
  const response = await fetchImpl(`http://127.0.0.1:${link.port}/mcp`, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${link.token}`,
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Mailspring answered ${response.status}.`);
  const sessionId = response.headers.get("mcp-session-id") ?? undefined;
  if (body.id === undefined) return { sessionId, message: undefined };
  const payloads = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
    : [text];
  for (const payload of payloads) {
    try {
      const message = asObject(JSON.parse(payload));
      if (message.id === body.id) return { sessionId, message };
    } catch {
      continue;
    }
  }
  throw new Error("Mailspring sent no usable answer.");
}

/** Calls one allowlisted read tool. Anything else is refused here, whatever Mailspring would allow. */
export async function callMailspringReadTool(
  link: { readonly port: number; readonly token: string },
  tool: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<MailspringToolResult> {
  if (!isReadTool(tool)) {
    return { isError: true, text: `Mailspring tool "${tool}" is not available to agents here.` };
  }
  let session: string | undefined;
  try {
    const init = await rpc(fetchImpl, link, undefined, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "agent-native", version: "1" },
      },
    });
    session = init.sessionId;
    const server = asObject(asObject(asObject(init.message).result).serverInfo);
    if (server.name !== "mailspring" || !session) {
      return { isError: true, text: MESSAGES.unverified };
    }
    await rpc(fetchImpl, link, session, { jsonrpc: "2.0", method: "notifications/initialized" });
    const call = await rpc(fetchImpl, link, session, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    const result = asObject(asObject(call.message).result);
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .map((part) => asObject(part))
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n");
    const error = asObject(call.message).error;
    return {
      isError: result.isError === true || error !== undefined,
      text:
        (
          text || (error === undefined ? "" : String(asObject(error).message ?? "Mailspring error"))
        ).slice(0, MAX_RESULT_CHARS) || "Mailspring returned no text.",
    };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "unknown error";
    return {
      isError: true,
      text: `Could not reach Mailspring: ${reason.split(link.token).join("[redacted]")}`,
    };
  } finally {
    if (session) {
      void fetchImpl(`http://127.0.0.1:${link.port}/mcp`, {
        method: "DELETE",
        redirect: "error",
        headers: { authorization: `Bearer ${link.token}`, "mcp-session-id": session },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {});
    }
  }
}
