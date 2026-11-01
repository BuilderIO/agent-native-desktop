import * as NodeHttp from "node:http";
import * as NodeFSP from "node:fs/promises";
import * as NodeEvents from "node:events";
import { RunLeaseBroker, type RunContext } from "./broker.ts";

/** Resolve T3's existing provider-session authorization to the host's active turn. */
export interface GatewayHost {
  resolve(authorization: string): Promise<RunContext | null>;
  forward(context: RunContext, body: Uint8Array, signal: AbortSignal): Promise<Response>;
}

export async function startGateway(locatorPath: string, broker: RunLeaseBroker, host: GatewayHost) {
  const server = NodeHttp.createServer((request, response) => {
    void handle(request, response);
  });
  async function handle(request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) {
    if (request.method !== "POST" || request.url !== "/messages") {
      response.writeHead(404).end();
      return;
    }
    const authorization = request.headers.authorization;
    if (!authorization) {
      response.writeHead(401).end();
      return;
    }
    let handle: string | undefined;
    const disconnected = new AbortController();
    request.on("aborted", () => disconnected.abort());
    response.on("close", () => {
      if (!response.writableFinished) disconnected.abort();
    });
    try {
      const context = await host.resolve(authorization);
      const lease = broker.issue(context);
      if (!lease.ok) {
        response
          .writeHead(503, { "content-type": "application/json" })
          .end(JSON.stringify({ error: lease.reason }));
        return;
      }
      handle = lease.value;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > 8 * 1024 * 1024) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(bytes);
      }
      const result = await broker.execute(handle, async (scope, signal) => {
        const combined = AbortSignal.any([signal, disconnected.signal]);
        const upstream = await host.forward(scope, Buffer.concat(chunks), combined);
        if (combined.aborted) return;
        response.writeHead(upstream.status, {
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
          "cache-control": "no-store",
        });
        if (upstream.body) {
          for await (const chunk of upstream.body) {
            if (combined.aborted) break;
            if (!response.write(chunk))
              await Promise.race([
                NodeEvents.once(response, "drain"),
                NodeEvents.once(combined, "abort"),
              ]);
          }
        }
        if (!combined.aborted) response.end();
      });
      if (!result.ok && !response.headersSent)
        response
          .writeHead(503, { "content-type": "application/json" })
          .end(JSON.stringify({ error: result.reason }));
      else if (!result.ok && !response.writableEnded) response.destroy();
    } catch {
      if (!response.headersSent)
        response
          .writeHead(502, { "content-type": "application/json" })
          .end('{"error":"gateway_failed"}');
      else response.destroy();
    } finally {
      if (handle) broker.release(handle);
    }
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing gateway address");
  const locator = JSON.stringify({ version: 1, origin: `http://127.0.0.1:${address.port}` });
  try {
    const file = await NodeFSP.open(locatorPath, "wx", 0o600);
    try {
      await file.writeFile(locator);
    } finally {
      await file.close();
    }
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
  let closed = false;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    async close() {
      if (closed) return;
      closed = true;
      broker.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      // Do not remove a locator that another host has replaced.
      try {
        if ((await NodeFSP.readFile(locatorPath, "utf8")) === locator)
          await NodeFSP.unlink(locatorPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}
