import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeStream from "node:stream";
import { createNativeRelay } from "./relay.ts";
import { NativeMessageReader, writeNativeMessage } from "./stdio.ts";
import { connectNativeRelay } from "../extension/src/native-relay.ts";
import { HostBridge } from "../extension/src/host.ts";
const FIXED_TIME = 1_800_000_000_000;
NodeTest.beforeEach((context) => context.mock.timers.enable({ apis: ["Date"], now: FIXED_TIME }));
import { INSTALL_KEY } from "../protocol/native-auth.ts";

function area() {
  const data: Record<string, unknown> = {};
  return {
    data,
    async get(key: string) {
      return { [key]: data[key] };
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(keys: string | string[]) {
      for (const key of [keys].flat()) delete data[key];
    },
  };
}
async function fixture(control?: Parameters<typeof connectNativeRelay>[4]) {
  const input = new NodeStream.PassThrough(),
    output = new NodeStream.PassThrough();
  const messages = new Set<(v: unknown) => void>(),
    disconnects = new Set<() => void>();
  const local = area(),
    session = area(),
    bridge = new HostBridge(session);
  const port = {
    postMessage: (value: unknown) => {
      void writeNativeMessage(input, value);
    },
    disconnect: () => {
      input.end();
      for (const fn of disconnects) fn();
    },
    onMessage: { addListener: (fn: (v: unknown) => void) => messages.add(fn) },
    onDisconnect: { addListener: (fn: () => void) => disconnects.add(fn) },
  };
  const worker = connectNativeRelay(
    { connectNative: () => port },
    bridge,
    local,
    () => {},
    control,
  );
  const reader = new NativeMessageReader(output);
  const pump = (async () => {
    try {
      for (;;) {
        const next = await reader.read();
        if (next.kind === "eof") break;
        for (const fn of messages) fn(next.value);
      }
    } catch {
      /* disposed */
    }
  })();
  const relay = await createNativeRelay(input, output, { id: "a".repeat(64), key: "b".repeat(64) });
  return {
    relay,
    local,
    session,
    bridge,
    port,
    messages,
    async close() {
      relay.close();
      worker.close();
      reader.dispose();
      await pump;
    },
  };
}
NodeTest.test(
  "mutually authenticated real worker dispatcher pairs, pushes inventory and revokes on disconnect",
  async () => {
    const f = await fixture();
    try {
      const context = {
        authority: "https://workspace.example",
        workspace: "w",
        accountEpoch: "e",
        revocation: 1,
      };
      const nonce = await f.relay.bridge.begin(context);
      NodeAssert.equal(
        await f.relay.bridge.accept(
          { nonce, context, chatPath: "/chat", expiresAt: FIXED_TIME + 60_000 },
          context.authority,
        ),
        true,
      );
      NodeAssert.equal(await f.relay.bridge.pushInventory({ context, apps: [] }, context), true);
      NodeAssert.ok(f.session.data.workspaceState);
      NodeAssert.ok(f.local.data[INSTALL_KEY]);
      f.port.disconnect();
      await f.bridge.revoke();
      NodeAssert.equal(f.session.data.workspaceState, undefined);
      await NodeAssert.rejects(f.relay.bridge.begin(context));
    } finally {
      await f.close();
    }
  },
);
NodeTest.test("forged host command closes worker without publishing state", async () => {
  const f = await fixture();
  try {
    for (const fn of f.messages) fn({ id: 1, op: "begin", payload: {}, proof: "0".repeat(64) });

    NodeAssert.equal(f.session.data.workspaceState, undefined);
    await NodeAssert.rejects(
      f.relay.bridge.begin({
        authority: "https://workspace.example",
        workspace: "w",
        accountEpoch: "e",
        revocation: 1,
      }),
    );
  } finally {
    await f.close();
  }
});

NodeTest.test(
  "control is dispatched only over the authenticated relay and revoked on disconnect",
  async () => {
    const calls: unknown[] = [];
    let revoked = 0;
    const f = await fixture({
      dispatch: async (payload, context) => {
        calls.push({ payload, context });
        return "done";
      },
      revoke: async () => {
        revoked++;
      },
    });
    const context = {
      authority: "https://workspace.example",
      workspace: "w",
      accountEpoch: "e",
      revocation: 1,
    };
    try {
      NodeAssert.equal(await f.relay.bridge.control({ type: "stop" }, context), "done");
      NodeAssert.deepEqual(calls, [{ payload: { type: "stop" }, context }]);
      f.port.disconnect();
      NodeAssert.equal(revoked, 1);
    } finally {
      await f.close();
    }
  },
);
