import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeNet from "node:net";
import * as NodeCrypto from "node:crypto";
import { HostBridge, STATE_KEY } from "../extension/src/host.ts";
import { acceptHost, connectBridge, type TrustedBroker, type RunContext } from "./transport.ts";

const FIXED_TIME = 1_800_000_000_000;
NodeTest.beforeEach((context) => {
  if (!("mock" in context)) throw new Error("Expected a test context");
  context.mock.method(Date, "now", () => FIXED_TIME);
});
const peer = `chrome-extension://${"a".repeat(32)}/`;
const secret = NodeCrypto.randomBytes(32);
const run: RunContext = {
  connection: { authority: "https://example.com", workspaceId: "w" },
  identity: {
    authority: "https://example.com",
    workspaceId: "w",
    principalId: "p",
    epoch: "e",
    revocation: "1",
  },
  sessionId: "s",
  runId: "r",
  target: "app",
  bridge: { authority: "https://example.com", workspace: "w", accountEpoch: "e", revocation: 1 },
};
function fixture() {
  let current = structuredClone(run);
  const listeners = new Set<() => void>();
  let state: Record<string, unknown> = {};
  const broker: TrustedBroker<string> = {
    resolve: () => ({ status: "ok", value: current }),
    isCurrent: () => true,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const bridge = new HostBridge({
    get: async (key) => ({ [key]: state[key] }),
    set: async (value) => {
      state = { ...state, ...value };
    },
    remove: async (key) => {
      for (const k of Array.isArray(key) ? key : [key]) delete state[k];
    },
  });
  return {
    broker,
    bridge,
    state: () => state,
    change: () => {
      current = { ...current, identity: { ...current.identity, principalId: "other" } };
      for (const fn of listeners) fn();
    },
  };
}
async function sockets() {
  const server = NodeNet.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const accepted = new Promise<NodeNet.Socket>((resolve) => server.once("connection", resolve));
  const client = NodeNet.connect(address.port, "127.0.0.1");
  const host = await accepted;
  return {
    server,
    client,
    host,
    close: async () => {
      client.destroy();
      host.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
NodeTest.test(
  "authenticated byte transport drives the real bridge and revokes on account change",
  async () => {
    const s = await sockets();
    const f = fixture();
    try {
      const hostPromise = acceptHost(s.host, new Map([[peer, secret]]), f.broker, "host-run");
      const clientPromise = connectBridge(s.client, peer, secret, f.bridge);
      const result = await hostPromise;
      await clientPromise;
      NodeAssert.equal(result.status, "ok");
      if (result.status !== "ok") return;
      const session = result.value;
      const nonce = await session.begin();
      NodeAssert.equal(nonce.status, "ok");
      if (nonce.status !== "ok" || typeof nonce.value !== "string")
        throw new Error("Missing nonce");
      NodeAssert.deepEqual(await session.accept("wrong", "/chat", FIXED_TIME + 10_000), {
        status: "ok",
        value: false,
      });
      const again = await session.begin();
      if (again.status !== "ok" || typeof again.value !== "string")
        throw new Error("Missing nonce");
      NodeAssert.deepEqual(await session.accept(again.value, "//evil.test/", FIXED_TIME + 10_000), {
        status: "ok",
        value: false,
      });
      const next = await session.begin();
      if (next.status !== "ok" || typeof next.value !== "string") throw new Error("Missing nonce");
      NodeAssert.deepEqual(await session.accept(next.value, "/chat", FIXED_TIME + 10_000), {
        status: "ok",
        value: true,
      });
      NodeAssert.deepEqual(
        await session.inventory([
          { id: "x", name: "X", path: "/x", firstParty: true, capabilities: [] },
        ]),
        { status: "ok", value: true },
      );
      NodeAssert.ok(f.state()[STATE_KEY]);
      f.change();
      await new Promise<void>((resolve) => s.client.once("close", () => resolve()));
      await f.bridge.revoke();
      NodeAssert.equal(f.state()[STATE_KEY], undefined);
      NodeAssert.equal((await session.begin()).status, "revoked");
    } finally {
      await s.close();
    }
  },
);
NodeTest.test("wrong secret and wrong exact extension origin fail closed", async () => {
  for (const [allowed, clientSecret] of [
    [peer, NodeCrypto.randomBytes(32)],
    [`chrome-extension://${"b".repeat(32)}/`, secret],
  ] as const) {
    const s = await sockets();
    const f = fixture();
    try {
      const host = acceptHost(s.host, new Map([[allowed, secret]]), f.broker, "run");
      const client = connectBridge(s.client, peer, clientSecret, f.bridge).catch(() => undefined);
      NodeAssert.equal((await host).status, "unauthenticated");
      await client;
      NodeAssert.equal(f.state()[STATE_KEY], undefined);
    } finally {
      await s.close();
    }
  }
});
NodeTest.test("missing broker and wrong workspace fail closed", async () => {
  for (const broker of [
    undefined,
    {
      ...fixture().broker,
      resolve: () => ({
        status: "ok" as const,
        value: { ...run, bridge: { ...run.bridge, workspace: "wrong" } },
      }),
    },
  ]) {
    const s = await sockets();
    try {
      NodeAssert.notEqual(
        (await acceptHost(s.host, new Map([[peer, secret]]), broker, "run")).status,
        "ok",
      );
    } finally {
      await s.close();
    }
  }
});
NodeTest.test("oversized input closes the socket", async () => {
  const s = await sockets();
  const f = fixture();
  try {
    const host = acceptHost(s.host, new Map([[peer, secret]]), f.broker, "run");
    const header = Buffer.alloc(4);
    header.writeUInt32BE(65537);
    s.client.write(header);
    NodeAssert.equal((await host).status, "unauthenticated");
  } finally {
    await s.close();
  }
});

NodeTest.test(
  "service closes its port and a restarted worker must authenticate again",
  async () => {
    const { startHost } = await import("./service.ts");
    const f = fixture();
    const available = await startHost({
      broker: f.broker,
      invocation: "run",
      peers: new Map([[peer, secret]]),
      onSession: () => {},
    });
    if (available.status !== "ok") throw new Error("Host unavailable");
    const connect = async () => {
      const socket = NodeNet.connect(available.value.port, "127.0.0.1");
      await connectBridge(socket, peer, secret, f.bridge);
      return socket;
    };
    const first = await connect();
    first.destroy();
    await new Promise<void>((resolve) => first.once("close", resolve));
    // The host handles the close independently; retry only after its socket has closed.
    await available.value.close();
    const restarted = await startHost({
      broker: f.broker,
      invocation: "run",
      peers: new Map([[peer, secret]]),
      onSession: () => {},
    });
    if (restarted.status !== "ok") throw new Error("Restart unavailable");
    const second = NodeNet.connect(restarted.value.port, "127.0.0.1");
    await connectBridge(second, peer, secret, f.bridge);
    await restarted.value.close();
    const probe = NodeNet.connect(restarted.value.port, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      probe.once("error", () => resolve());
      probe.once("connect", () => reject(new Error("Port still open")));
    });
  },
);

function wire(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}
function testMac(...fields: unknown[]): string {
  return NodeCrypto.createHmac("sha256", secret).update(JSON.stringify(fields)).digest("hex");
}
function nextWire(socket: NodeNet.Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    const data = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 4) return;
      const length = buffered.readUInt32BE(0);
      if (buffered.length < length + 4) return;
      cleanup();
      resolve(JSON.parse(buffered.subarray(4, length + 4).toString("utf8")) as unknown);
    };
    const error = (e: Error) => {
      cleanup();
      reject(e);
    };
    const cleanup = () => {
      socket.off("data", data);
      socket.off("error", error);
    };
    socket.on("data", data);
    socket.once("error", error);
  });
}
NodeTest.test(
  "captured hello cannot replay against a fresh challenge; expired challenge is rejected",
  async () => {
    const s = await sockets();
    const f = fixture();
    const hostPromise = acceptHost(s.host, new Map([[peer, secret]]), f.broker, "run");
    const challenge = (await nextWire(s.client)) as { type: string; nonce: string; issued: number };
    const clientNonce = NodeCrypto.randomBytes(32).toString("hex");
    const hello = {
      type: "hello",
      peer,
      clientNonce,
      proof: testMac("client", challenge.nonce, challenge.issued, peer, clientNonce),
    };
    s.client.write(wire(hello));
    NodeAssert.equal((await hostPromise).status, "ok");
    await nextWire(s.client); // welcome
    await s.close();

    const replay = await sockets();
    const second = acceptHost(replay.host, new Map([[peer, secret]]), f.broker, "run");
    await nextWire(replay.client); // Fresh challenge, deliberately ignored.
    replay.client.write(wire(hello));
    NodeAssert.equal((await second).status, "unauthenticated");
    await replay.close();

    const expired = await sockets();
    const third = acceptHost(expired.host, new Map([[peer, secret]]), f.broker, "run");
    const fresh = (await nextWire(expired.client)) as {
      type: string;
      nonce: string;
      issued: number;
    };
    const oldNow = Date.now;
    Date.now = () => fresh.issued + 30_001;
    try {
      const n = NodeCrypto.randomBytes(32).toString("hex");
      expired.client.write(
        wire({
          type: "hello",
          peer,
          clientNonce: n,
          proof: testMac("client", fresh.nonce, fresh.issued, peer, n),
        }),
      );
      NodeAssert.equal((await third).status, "unauthenticated");
    } finally {
      Date.now = oldNow;
      await expired.close();
    }
  },
);

NodeTest.test(
  "disconnect while bridge operation is pending settles caller and revokes session",
  async () => {
    const s = await sockets();
    const f = fixture();
    let release!: (value: string) => void;
    let began!: () => void;
    const entered = new Promise<void>((resolve) => {
      began = resolve;
    });
    const bridge = {
      begin: async () => {
        began();
        return await new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      accept: async () => false,
      pushInventory: async () => false,
      revoke: async () => {},
    };
    try {
      const hostPromise = acceptHost(s.host, new Map([[peer, secret]]), f.broker, "run");
      await connectBridge(s.client, peer, secret, bridge);
      const result = await hostPromise;
      if (result.status !== "ok") throw new Error("Expected authenticated session");
      const pending = result.value.begin();
      await entered;
      s.client.destroy();
      NodeAssert.equal((await pending).status, "revoked");
      release?.("late result");
    } finally {
      await s.close();
    }
  },
);

NodeTest.test("session expiry rejects further operations", async () => {
  const s = await sockets();
  const f = fixture();
  try {
    const hostPromise = acceptHost(s.host, new Map([[peer, secret]]), f.broker, "run");
    const client = connectBridge(s.client, peer, secret, f.bridge);
    const result = await hostPromise;
    await client;
    if (result.status !== "ok") throw new Error("Expected authenticated session");
    const oldNow = Date.now;
    Date.now = () => FIXED_TIME + 120_001;
    try {
      NodeAssert.equal((await result.value.begin()).status, "revoked");
    } finally {
      Date.now = oldNow;
    }
  } finally {
    await s.close();
  }
});
