// oxlint-disable effecttsgo/node-builtin-import -- A scripted loopback gateway for tests.
/** A scripted stand-in for the Builder gateway: no credentials, no network beyond loopback. */
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

export interface FakeGatewayRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: unknown;
  /** Resolves when the client hangs up before the response finished. */
  readonly clientClosed: Promise<void>;
}

export interface FakeGatewayResponse {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  /** JSONL events (objects are stringified) or raw lines, written one per line. */
  readonly events?: ReadonlyArray<unknown>;
  /** Raw body, for non-JSONL replies such as an HTML error page. */
  readonly rawBody?: string;
  /** Leaves the stream open after the last event (the gateway never sent `stop`). */
  readonly holdOpen?: boolean;
}

export interface FakeGateway {
  /** `.../agent-native/gateway/v1`, the value for the proxy's `gatewayBaseUrl`. */
  readonly baseUrl: string;
  readonly requests: FakeGatewayRequest[];
  readonly close: () => Promise<void>;
}

const GATEWAY_BASE_PATH = "/agent-native/gateway/v1";

export async function startFakeGateway(
  respond: (request: FakeGatewayRequest) => FakeGatewayResponse,
): Promise<FakeGateway> {
  const requests: FakeGatewayRequest[] = [];
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const clientClosed = new Promise<void>((resolve) => {
        response.on("close", () => {
          if (!response.writableFinished) resolve();
        });
      });
      const captured: FakeGatewayRequest = {
        method: request.method ?? "GET",
        path: request.url ?? "/",
        headers: request.headers,
        body: text.length > 0 ? JSON.parse(text) : undefined,
        clientClosed,
      };
      requests.push(captured);
      const reply = respond(captured);
      const isJsonl = reply.rawBody === undefined && reply.events !== undefined;
      response.writeHead(reply.status ?? 200, {
        "content-type": isJsonl ? "application/jsonl" : "application/json",
        ...reply.headers,
      });
      if (reply.rawBody !== undefined) {
        response.end(reply.rawBody);
        return;
      }
      for (const event of reply.events ?? []) {
        response.write(`${typeof event === "string" ? event : JSON.stringify(event)}\n`);
      }
      if (!reply.holdOpen) response.end();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}${GATEWAY_BASE_PATH}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
