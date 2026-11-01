import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeNet from "node:net";
import { startHost } from "../host/service.ts";
import { connectBridge, type HostSession, type RunContext } from "../host/transport.ts";

NodeTest.test(
  "coalesced authenticated welcome and first command survive listener handoff",
  { timeout: 2000 },
  async (context) => {
    const peer = "chrome-extension://" + "a".repeat(32) + "/";
    const secret = Buffer.alloc(32, 1);
    const run: RunContext = {
      connection: { authority: "https://workspace.example", workspaceId: "qa" },
      identity: {
        authority: "https://workspace.example",
        workspaceId: "qa",
        principalId: "qa",
        epoch: "e",
        revocation: "r",
      },
      sessionId: "s",
      runId: "r",
      target: "qa",
      bridge: {
        authority: "https://workspace.example",
        workspace: "qa",
        accountEpoch: "e",
        revocation: 1,
      },
    };
    let session: HostSession<string> | undefined;
    let pending: ReturnType<HostSession<string>["begin"]> | undefined;
    const host = await startHost({
      broker: {
        resolve: async () => ({ status: "ok", value: run }),
        isCurrent: () => true,
        subscribe: () => () => {},
      },
      invocation: "trusted",
      peers: new Map([[peer, secret]]),
      onSession: (value) => {
        session = value;
        pending = value.begin();
      },
    });
    if (host.status !== "ok") throw new Error("Host unavailable");
    const sockets = new Set<NodeNet.Socket>();
    const proxy = NodeNet.createServer((downstream) => {
      const upstream = NodeNet.connect(host.value.port, "127.0.0.1");
      sockets.add(upstream);
      sockets.add(downstream);
      upstream.on("error", () => downstream.destroy());
      downstream.on("error", () => upstream.destroy());
      downstream.on("data", (chunk) => upstream.write(chunk));
      let buffer = Buffer.alloc(0);
      const held: Buffer[] = [];
      upstream.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
          const size = buffer.readUInt32BE(0),
            frame = buffer.subarray(0, 4 + size);
          buffer = buffer.subarray(4 + size);
          const value = JSON.parse(frame.subarray(4).toString("utf8"));
          if (value.type === "welcome") held.push(frame);
          else if (value.type === "request" && held.length) {
            held.push(frame);
            downstream.write(Buffer.concat(held));
            held.length = 0;
          } else downstream.write(frame);
        }
      });
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("No proxy");
    const client = NodeNet.connect(address.port, "127.0.0.1");
    sockets.add(client);
    let received!: () => void;
    const firstCommand = new Promise<void>((resolve) => {
      received = resolve;
    });
    const cancelled = new Promise<never>((_, reject) =>
      context.signal.addEventListener("abort", () => reject(new Error("First command was lost")), {
        once: true,
      }),
    );
    try {
      await connectBridge(client, peer, secret, {
        begin: async () => {
          received();
          return "nonce";
        },
        accept: async () => true,
        pushInventory: async () => true,
        revoke: async () => {},
      });
      await Promise.race([firstCommand, cancelled]);
      NodeAssert.deepEqual(await pending, { status: "ok", value: "nonce" });
    } finally {
      session?.close();
      for (const socket of sockets) socket.destroy();
      await host.value.close();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  },
);
