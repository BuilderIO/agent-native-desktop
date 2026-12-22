// oxlint-disable effecttsgo/node-builtin-import -- A loopback listener, a per-run secret and a discovery file.
// Lets Claude and Codex use PostHog's MCP server with the sign-in Desktop already holds. The
// providers get a loopback URL and nothing else: this process adds the bearer, refreshes it on a
// 401, and never writes a token anywhere. Signed out, `/status` says so and the backend keeps the
// providers' own PostHog sign-in untouched.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import type { PosthogAuth, PosthogRegion } from "./PosthogAuth.ts";

export const POSTHOG_MCP_DISCOVERY_FILE = "posthog-mcp.json";

const UPSTREAM: Record<PosthogRegion, string> = {
  us: "https://mcp.posthog.com/mcp",
  eu: "https://mcp-eu.posthog.com/mcp",
};
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const REQUEST_HEADERS = [
  "accept",
  "content-type",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "user-agent",
  "x-posthog-mcp-consumer",
];
const RESPONSE_HEADERS_DROPPED = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

export interface PosthogMcpProxy {
  /** `http://127.0.0.1:<port>/<secret>`; the MCP endpoint is `<url>/mcp`. */
  readonly url: string;
  close(): Promise<void>;
}

interface PosthogMcpProxyDeps {
  readonly auth: Pick<PosthogAuth, "status" | "bearer">;
  /** Where the backend finds the proxy, next to its own state. */
  readonly discoveryFile: string;
  readonly fetch?: typeof fetch;
  readonly upstream?: Partial<Record<PosthogRegion, string>>;
}

function secretMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
}

async function readBody(request: NodeHttp.IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function startPosthogMcpProxy(deps: PosthogMcpProxyDeps): Promise<PosthogMcpProxy> {
  const doFetch = deps.fetch ?? fetch;
  const secret = NodeCrypto.randomBytes(24).toString("base64url");
  const upstreams = { ...UPSTREAM, ...deps.upstream };
  let port = 0;

  const reply = (
    response: NodeHttp.ServerResponse,
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ) => {
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
    response.end(body);
  };

  const server = NodeHttp.createServer(async (request, response) => {
    try {
      // A browser page cannot reach a path it does not know, and DNS rebinding needs another Host.
      if (request.headers.host !== `127.0.0.1:${port}`) return reply(response, 403, "Forbidden");
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
      const [, supplied = "", route = ""] = url.pathname.split("/");
      if (!secretMatches(supplied, secret)) return reply(response, 403, "Forbidden");

      const status = await deps.auth.status();
      if (route === "status") {
        return reply(response, 200, JSON.stringify({ signedIn: status.signedIn !== null }), {
          "content-type": "application/json",
        });
      }
      if (route !== "mcp") return reply(response, 404, "Not found");
      if (!status.signedIn) return reply(response, 401, "Sign in to PostHog in Agent-Native.");

      const body =
        request.method === "GET" || request.method === "HEAD" ? undefined : await readBody(request);
      if (body === null) return reply(response, 413, "Request too large");

      const headers: Record<string, string> = {};
      for (const name of REQUEST_HEADERS) {
        const value = request.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      const abort = new AbortController();
      response.on("close", () => abort.abort());

      const send = async (force: boolean) => {
        const bearer = await deps.auth.bearer(force ? { force: true } : undefined);
        if (!bearer) return null;
        return doFetch(upstreams[bearer.region], {
          method: request.method ?? "POST",
          headers: { ...headers, authorization: `Bearer ${bearer.token}` },
          ...(body === undefined || body.length === 0 ? {} : { body: new Uint8Array(body) }),
          redirect: "manual",
          signal: abort.signal,
        });
      };

      let upstream = await send(false);
      if (upstream?.status === 401) {
        await upstream.body?.cancel().catch(() => undefined);
        upstream = await send(true);
      }
      if (!upstream) return reply(response, 401, "Sign in to PostHog in Agent-Native.");

      const out: Record<string, string> = {};
      upstream.headers.forEach((value, name) => {
        if (!RESPONSE_HEADERS_DROPPED.has(name)) out[name] = value;
      });
      response.writeHead(upstream.status, out);
      if (!upstream.body) return response.end();
      NodeStream.Readable.fromWeb(upstream.body as never).pipe(response);
    } catch {
      if (!response.headersSent) reply(response, 502, "PostHog is not reachable right now.");
      else response.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = (server.address() as NodeNet.AddressInfo).port;
  const url = `http://127.0.0.1:${port}/${secret}`;

  await NodeFSP.mkdir(NodePath.dirname(deps.discoveryFile), { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(deps.discoveryFile, JSON.stringify({ url }), { mode: 0o600 });

  return {
    url,
    async close() {
      await NodeFSP.rm(deps.discoveryFile, { force: true }).catch(() => undefined);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
