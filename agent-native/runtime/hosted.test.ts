import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createHostedExecution, type HostedTarget } from "./hosted.ts";
import type { CallerContext } from "./core.ts";
type Reply = {
  status: string;
  value: { id: string; invocationId: string; context: CallerContext };
};
import { createRpcEndpoint } from "./duplex.ts";

const scope = { environmentId: "env", sessionId: "session", threadId: "thread", runId: "run" };
const capability = "computer.control@1";
const target: HostedTarget = {
  authority: "https://example.test",
  workspaceId: "workspace",
  principalId: "person",
  epoch: "1",
  generation: "1",
  target: "desktop",
};
const signal = () => new AbortController().signal;
function fixture() {
  let identity: HostedTarget | null = target;
  let calls = 0;
  const waiting = new Map<string, { signal: AbortSignal; release(): void }>();
  const entered = new Map<string, () => void>();
  const whenWaiting = (name: string) =>
    waiting.has(name)
      ? Promise.resolve()
      : new Promise<void>((resolve) => entered.set(name, resolve));
  const host = createHostedExecution({
    target: async () =>
      identity ? { status: "ok", value: identity } : { status: "unauthenticated" },
    handlers: {
      [capability]: async (_context, s, input) => {
        calls++;
        if (typeof input !== "string") return "done";
        return new Promise((resolve) => {
          waiting.set(input, { signal: s, release: () => resolve("done") });
          entered.get(input)?.();
        });
      },
    },
  });
  const handle = (connection: string, method: string, input: unknown, s = signal()) =>
    host.handle(connection, method, input, s) as Promise<Reply>;
  const resolve = async (connection: string, input = scope) => {
    const result = await handle(connection, "resolve", input);
    NodeAssert.equal(result.status, "ok");
    return result.value;
  };
  const approve = async (connection: string, invocationId: string) => {
    const request = await handle(connection, "request", { invocationId, capability });
    NodeAssert.equal(request.status, "ok");
    NodeAssert.equal((await host.decide(request.value.id, true)).status, "ok");
    return request.value.id as string;
  };
  return {
    host,
    handle,
    resolve,
    approve,
    whenWaiting,
    waiting,
    setIdentity: (v: HostedTarget | null) => {
      identity = v;
    },
    calls: () => calls,
  };
}
NodeTest.test("host owns identity and target, and approvals are bound and one-use", async () => {
  const f = fixture();
  try {
    for (const extra of [{ target: "evil" }, { account: "evil" }, { origin: "https://evil.test" }])
      NodeAssert.equal((await f.handle("a", "resolve", { ...scope, ...extra })).status, "invalid");
    const resolved = await f.resolve("a");
    NodeAssert.equal(resolved.context.target, target.target);
    NodeAssert.equal(resolved.context.identity.principalId, target.principalId);
    NodeAssert.equal(resolved.context.connection.authority, target.authority);
    NodeAssert.equal(
      (await f.handle("b", "request", { invocationId: resolved.invocationId, capability })).status,
      "unauthenticated",
    );
    NodeAssert.equal(
      (
        await f.handle("a", "execute", {
          invocationId: resolved.invocationId,
          capability,
          approvalId: "forged",
        })
      ).status,
      "denied",
    );
    const request = await f.handle("a", "request", {
      invocationId: resolved.invocationId,
      capability,
    });
    NodeAssert.equal(
      (
        await f.handle("a", "execute", {
          invocationId: resolved.invocationId,
          capability,
          approvalId: request.value.id,
        })
      ).status,
      "denied",
    );
    NodeAssert.equal((await f.host.decide(request.value.id, true)).status, "ok");
    NodeAssert.deepEqual(
      await f.handle("a", "execute", {
        invocationId: resolved.invocationId,
        capability,
        approvalId: request.value.id,
      }),
      { status: "ok", value: "done" },
    );
    NodeAssert.equal(
      (
        await f.handle("a", "execute", {
          invocationId: resolved.invocationId,
          capability,
          approvalId: request.value.id,
        })
      ).status,
      "denied",
    );
    NodeAssert.equal(f.calls(), 1);
  } finally {
    f.host.close();
  }
});
NodeTest.test("missing login and changed identity revoke queued approvals", async () => {
  const f = fixture();
  try {
    f.setIdentity(null);
    NodeAssert.equal((await f.handle("a", "resolve", scope)).status, "unauthenticated");
    for (const change of [{ epoch: "2" }, { principalId: "other" }, { generation: "2" }]) {
      f.setIdentity(target);
      const { invocationId } = await f.resolve("a");
      const id = await f.approve("a", invocationId);
      f.setIdentity({ ...target, ...change });
      NodeAssert.equal(
        (await f.handle("a", "execute", { invocationId, capability, approvalId: id })).status,
        "revoked",
      );
      NodeAssert.equal(
        f.host.list().some((a) => a.id === id),
        false,
      );
    }
    NodeAssert.equal(f.calls(), 0);
  } finally {
    f.host.close();
  }
});
NodeTest.test("revocation and disconnect abort only the affected live scope", async () => {
  const f = fixture();
  try {
    const a = await f.resolve("a");
    const b = await f.resolve("b", { ...scope, sessionId: "other", threadId: "other" });
    const ai = await f.approve("a", a.invocationId);
    const bi = await f.approve("b", b.invocationId);
    const pa = f.handle("a", "execute", {
      invocationId: a.invocationId,
      capability,
      approvalId: ai,
      input: "a",
    });
    const pb = f.handle("b", "execute", {
      invocationId: b.invocationId,
      capability,
      approvalId: bi,
      input: "b",
    });
    await Promise.all([f.whenWaiting("a"), f.whenWaiting("b")]);
    await f.handle("a", "revoke", { threadId: scope.threadId });
    NodeAssert.equal(f.waiting.get("a")!.signal.aborted, true);
    NodeAssert.equal(f.waiting.get("b")!.signal.aborted, false);
    await f.handle("a", "disconnect", {});
    NodeAssert.equal(f.waiting.get("b")!.signal.aborted, false);
    await f.handle("b", "revoke", { sessionId: "other" });
    NodeAssert.equal(f.waiting.get("b")!.signal.aborted, true);
    f.waiting.get("a")!.release();
    f.waiting.get("b")!.release();
    NodeAssert.equal((await pa).status, "revoked");
    NodeAssert.equal((await pb).status, "revoked");
  } finally {
    f.host.close();
  }
});
NodeTest.test("private-channel cancellation aborts the pending handler", async () => {
  const f = fixture();
  const peer = createRpcEndpoint({
    write: (line) => client.receive(line),
    handle: (method, args, s) => f.host.handle("private", method, args, s),
  });
  const client = createRpcEndpoint({ write: (line) => peer.receive(line) });
  try {
    const resolved = (await client.call("resolve", scope)) as Reply;
    const invocationId = resolved.value.invocationId;
    const request = (await client.call("request", { invocationId, capability })) as Reply;
    NodeAssert.equal((await f.host.decide(request.value.id, true)).status, "ok");
    const controller = new AbortController();
    const pending = client.call(
      "execute",
      { invocationId, capability, approvalId: request.value.id, input: "pending" },
      controller.signal,
    );
    await f.whenWaiting("pending");
    controller.abort();
    await NodeAssert.rejects(pending);
    NodeAssert.equal(f.waiting.get("pending")!.signal.aborted, true);
    f.waiting.get("pending")!.release();
  } finally {
    client.close();
    peer.close();
    f.host.close();
  }
});
NodeTest.test(
  "disconnect does not revoke an identical scope on another private connection",
  async () => {
    const f = fixture();
    try {
      const a = await f.resolve("a");
      const b = await f.resolve("b");
      const approval = await f.approve("b", b.invocationId);
      await f.handle("a", "disconnect", {});
      NodeAssert.deepEqual(
        await f.handle("b", "execute", {
          invocationId: b.invocationId,
          capability,
          approvalId: approval,
        }),
        { status: "ok", value: "done" },
      );
      NodeAssert.equal(
        (await f.handle("a", "request", { invocationId: a.invocationId, capability })).status,
        "unauthenticated",
      );
    } finally {
      f.host.close();
    }
  },
);

NodeTest.test(
  "scoped Chrome uses the hosted broker and rejects forged connection and lease",
  async () => {
    let commands = 0;
    const approvedTarget = {
      tabId: 7,
      url: "https://example.test/",
      origins: ["https://example.test"],
      title: "Owned",
    };
    const host = createHostedExecution({
      target: async () => ({ status: "ok", value: target }),
      handlers: {},
      scopedChrome: {
        request: (credential) => host.runtime.broker.request(credential, "chrome.control"),
        grant: (credential, approvalId) =>
          host.runtime.broker.execute(
            credential,
            "chrome.control",
            approvalId,
            async () => "lease",
          ),
        command: async (_credential, input) => {
          commands++;
          return { status: "ok", value: input };
        },
        approvalTarget: () => approvedTarget,
      },
    });
    const call = (connection: string, method: string, payload: unknown) =>
      host.handle(connection, method, payload, signal()) as Promise<Reply>;
    try {
      const invocation = (await call("a", "resolve", scope)).value.invocationId;
      const request = await call("a", "request", {
        invocationId: invocation,
        capability: "chrome.control",
      });
      NodeAssert.equal(request.status, "ok");
      NodeAssert.deepEqual(host.list()[0]?.browserTarget, approvedTarget);
      NodeAssert.equal(
        (
          await call("b", "execute", {
            invocationId: invocation,
            capability: "chrome.control",
            approvalId: request.value.id,
            input: {},
          })
        ).status,
        "unauthenticated",
      );
      NodeAssert.equal(
        (
          await call("a", "execute", {
            invocationId: invocation,
            capability: "chrome.control",
            approvalId: request.value.id,
            input: {},
          })
        ).status,
        "denied",
      );
      NodeAssert.equal((await host.decide(request.value.id, true)).status, "ok");
      NodeAssert.equal(
        (
          await call("a", "execute", {
            invocationId: invocation,
            capability: "chrome.control",
            approvalId: request.value.id,
            input: {},
          })
        ).status,
        "ok",
      );
      NodeAssert.equal(
        (
          await call("a", "execute", {
            invocationId: invocation,
            capability: "chrome.command@1",
            approvalId: "other",
            input: { taskId: "lease" },
          })
        ).status,
        "invalid",
      );
      NodeAssert.equal(commands, 0);
      NodeAssert.equal(
        (
          await call("a", "execute", {
            invocationId: invocation,
            capability: "chrome.command@1",
            approvalId: "lease",
            input: { taskId: "lease" },
          })
        ).status,
        "ok",
      );
      NodeAssert.equal(commands, 1);
    } finally {
      host.close();
    }
  },
);

NodeTest.test("grants the Clips companion only to a Clips app authority", async () => {
  const f = fixture();
  try {
    const resolved = await f.resolve("a");
    const context = resolved.context;
    const read = async (authority: string) => {
      const value = await f.host.runtime.declarations({
        ...context,
        connection: { ...context.connection, authority },
        identity: { ...context.identity, authority },
      });
      NodeAssert.equal(value.status, "ok");
      return JSON.stringify(value.value);
    };
    NodeAssert.match(await read("https://beta.clips.agent-native.com"), /clips\.record@1/);
    NodeAssert.match(await read("https://labs.agent-native.com"), /clips\.record@1/);
    NodeAssert.doesNotMatch(await read("https://clips.agent-native.com"), /clips\.record@1/);
  } finally {
    f.host.close();
  }
});
