import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createRpcEndpoint } from "./duplex.ts";

NodeTest.test(
  "private stream preserves split frames and aborts its owned invocation on cancellation",
  async () => {
    let cancelled!: () => void;
    const observed = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    const peer = createRpcEndpoint({
      write: (line) => {
        const n = Math.floor(line.length / 2);
        client.receive(line.slice(0, n));
        client.receive(line.slice(n));
      },
      handle: async (method, args, signal) => {
        if (method === "read") return args;
        return new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled();
              resolve(null);
            },
            { once: true },
          );
        });
      },
    });
    const client = createRpcEndpoint({ write: (line) => peer.receive(line) });
    try {
      NodeAssert.deepEqual(await client.call("read", { target: "host-owned" }), {
        target: "host-owned",
      });
      const abort = new AbortController();
      const pending = client.call("pending", null, abort.signal);
      abort.abort();
      await NodeAssert.rejects(pending);
      await observed;
    } finally {
      client.close();
      peer.close();
    }
  },
);

NodeTest.test(
  "malformed private frames close pending work without reflecting payload",
  async () => {
    const endpoint = createRpcEndpoint({ write() {} });
    const pending = endpoint.call("read", null);
    endpoint.receive("null\n");
    await NodeAssert.rejects(pending, /closed/);
  },
);
