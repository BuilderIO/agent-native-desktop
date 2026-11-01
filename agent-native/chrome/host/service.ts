import * as NodeNet from "node:net";
import { acceptHost, type HostSession, type Result, type TrustedBroker } from "./transport.ts";

// One listener is owned by one host run. The caller receives sessions, never remote invocations.
export async function startHost<I>(options: {
  broker?: TrustedBroker<I>;
  invocation: I;
  peers: ReadonlyMap<string, Buffer>;
  onSession: (session: HostSession<I>) => void;
}): Promise<Result<{ port: number; close: () => Promise<void> }>> {
  if (!options.broker) return { status: "unavailable" };
  const broker = options.broker;
  const sockets = new Set<NodeNet.Socket>();
  const sessions = new Set<HostSession<I>>();
  let closed = false;
  let claimed = false;
  const server = NodeNet.createServer((socket) => {
    if (
      closed ||
      claimed ||
      (socket.remoteAddress !== "127.0.0.1" && socket.remoteAddress !== "::ffff:127.0.0.1")
    ) {
      socket.destroy();
      return;
    }
    claimed = true;
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      claimed = false;
    });
    void acceptHost(socket, options.peers, broker, options.invocation)
      .then((result) => {
        if (result.status !== "ok") return;
        if (closed) {
          result.value.close();
          return;
        }
        sessions.add(result.value);
        socket.once("close", () => sessions.delete(result.value));
        try {
          options.onSession(result.value);
        } catch {
          result.value.close();
        }
      })
      .catch(() => socket.destroy());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch {
    server.close();
    return { status: "unavailable" };
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    return { status: "unavailable" };
  }
  return {
    status: "ok",
    value: {
      port: address.port,
      close: async () => {
        if (closed) return;
        closed = true;
        for (const session of sessions) session.close();
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    },
  };
}
