import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeNet from "node:net";
import { bootChromeHost } from "./lifecycle.ts";

NodeTest.test("host exposes its loopback endpoint and closes the owned listener", async () => {
  const result = await bootChromeHost({
    broker: {
      resolve: async () => ({ status: "unavailable" }),
      isCurrent: () => false,
      subscribe: () => () => {},
    },
    invocation: {},
    peers: new Map(),
    onSession: () => {},
  });
  NodeAssert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  try {
    NodeAssert.equal(typeof result.value.port, "number");
    NodeAssert.ok(result.value.port > 0);
  } finally {
    await result.value.close();
  }
  const socket = NodeNet.connect(result.value.port, "127.0.0.1");
  await NodeAssert.rejects(
    new Promise<void>((resolve, reject) => {
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    }),
  );
});
