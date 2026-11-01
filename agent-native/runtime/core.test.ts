import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { AppRegistry, ApprovalQueue, CallerBroker } from "./core.ts";
import type { CallerContext, Result, TrustedCallerSource } from "./core.ts";
import { installRuntime } from "./lifecycle.ts";
import { ServerCallerSource } from "./adapters.ts";

const context = (workspaceId: string): CallerContext => ({
  connection: { authority: "https://example.com", workspaceId, kind: "hosted" },
  identity: {
    authority: "https://example.com",
    workspaceId,
    principalId: "same-email",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "env",
  sessionId: workspaceId,
  threadId: workspaceId,
  runId: "run",
  target: "app",
  generation: "1",
});
class Fake implements TrustedCallerSource {
  values = new Map<string, CallerContext>();
  listeners = new Set<(affected: (context: CallerContext) => boolean) => void>();
  async resolve(token: string): Promise<Result<CallerContext>> {
    const c = this.values.get(token);
    return c ? { status: "ok", value: c } : { status: "unauthenticated" };
  }
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  change(token: string, next?: CallerContext): void {
    const old = this.values.get(token);
    if (next) this.values.set(token, next);
    else this.values.delete(token);
    for (const l of this.listeners) l((c) => c.sessionId === old?.sessionId);
  }
}
const setup = () => {
  const source = new Fake();
  source.values.set("a", context("a"));
  source.values.set("b", context("b"));
  let now = 0;
  const queue = new ApprovalQueue(() => now, 10);
  const broker = new CallerBroker(
    source,
    new AppRegistry({
      read: async () => ({ status: "ok", value: [{ id: "app", uses: ["capture"] }] }),
    }),
    queue,
  );
  return {
    source,
    queue,
    broker,
    advance: () => {
      now = 10;
    },
  };
};
async function approval(broker: CallerBroker, queue: ApprovalQueue, token = "a"): Promise<string> {
  const r = await broker.request(token, "capture");
  NodeAssert.equal(r.status, "ok");
  if (r.status !== "ok") throw new Error();
  NodeAssert.equal(queue.decide(r.value.id, true).status, "ok");
  return r.value.id;
}
NodeTest.test("forgery, declaration, approval and replay fail closed", async () => {
  const { broker, queue } = setup();
  NodeAssert.equal((await broker.request("forged", "capture")).status, "unauthenticated");
  NodeAssert.equal((await broker.request("a", "other")).status, "undeclared");
  NodeAssert.equal((await broker.execute("a", "capture", "none", async () => 1)).status, "denied");
  const id = await approval(broker, queue);
  NodeAssert.equal((await broker.execute("b", "capture", id, async () => 1)).status, "denied");
  NodeAssert.deepEqual(await broker.execute("a", "capture", id, async () => 1), {
    status: "ok",
    value: 1,
  });
  NodeAssert.equal((await broker.execute("a", "capture", id, async () => 1)).status, "denied");
  broker.dispose();
});
NodeTest.test("deny, expiry and immutable snapshots", async () => {
  const { broker, queue, source, advance } = setup();
  const r = await broker.request("a", "capture");
  if (r.status !== "ok") throw new Error();
  NodeAssert.equal(Object.isFrozen(r.value.context.identity), true);
  NodeAssert.equal(queue.decide(r.value.id, false).status, "ok");
  NodeAssert.equal(
    (await broker.execute("a", "capture", r.value.id, async () => 1)).status,
    "denied",
  );
  const id = await approval(broker, queue);
  advance();
  NodeAssert.equal((await broker.execute("a", "capture", id, async () => 1)).status, "expired");
  NodeAssert.equal(source.values.get("a")?.identity.epoch, "1");
  broker.dispose();
});
NodeTest.test(
  "cancel and account change abort only affected concurrent scope and suppress delayed results",
  async () => {
    const { broker, queue, source } = setup();
    const a = await approval(broker, queue, "a");
    const b = await approval(broker, queue, "b");
    let releaseA: (n: number) => void = () => {};
    let releaseB: (n: number) => void = () => {};
    let signalA: AbortSignal | undefined;
    let signalB: AbortSignal | undefined;
    let startedA: () => void = () => {};
    let startedB: () => void = () => {};
    const readyA = new Promise<void>((r) => {
      startedA = r;
    });
    const readyB = new Promise<void>((r) => {
      startedB = r;
    });
    const pa = broker.execute("a", "capture", a, async (_, signal) => {
      signalA = signal;
      startedA();
      return new Promise<number>((r) => {
        releaseA = r;
      });
    });
    const pb = broker.execute("b", "capture", b, async (_, signal) => {
      signalB = signal;
      startedB();
      return new Promise<number>((r) => {
        releaseB = r;
      });
    });
    await Promise.all([readyA, readyB]);
    source.change("a", {
      ...context("a"),
      identity: { ...context("a").identity, epoch: "2" },
      generation: "2",
    });
    NodeAssert.equal(signalA?.aborted, true);
    NodeAssert.equal(signalB?.aborted, false);
    releaseA(1);
    releaseB(2);
    NodeAssert.equal((await pa).status, "revoked");
    NodeAssert.deepEqual(await pb, { status: "ok", value: 2 });
    const next = await approval(broker, queue);
    source.change("a");
    NodeAssert.equal(
      (await broker.execute("a", "capture", next, async () => 1)).status,
      "unauthenticated",
    );
    broker.dispose();
  },
);
NodeTest.test("stale run and wrong target cannot consume grants", async () => {
  const { broker, queue, source } = setup();
  const id = await approval(broker, queue);
  source.change("a", { ...context("a"), runId: "new", generation: "2" });
  NodeAssert.equal((await broker.execute("a", "capture", id, async () => 1)).status, "denied");
  source.change("a", { ...context("a"), target: "wrong", generation: "3" });
  NodeAssert.equal((await broker.request("a", "capture")).status, "undeclared");
  broker.dispose();
});
NodeTest.test("missing live source is unavailable and server checks run and session", async () => {
  NodeAssert.equal((await new ServerCallerSource().resolve("x")).status, "unavailable");
  const source = new ServerCallerSource({
    resolveMcpSession: async () => ({ environmentId: "env", sessionId: "a", threadId: "a" }),
    activeRun: async () => "other",
    contextFor: async () => ({ status: "ok", value: context("a") }),
    subscribe: () => () => {},
  });
  NodeAssert.equal((await source.resolve("x")).status, "unauthenticated");
});
NodeTest.test("native IPC checks top frame and quit removes handlers", async () => {
  const source = new Fake();
  source.values.set("a", context("a"));
  const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
  let quit = () => {};
  const runtime = installRuntime({
    source,
    declarations: {
      read: async () => ({ status: "ok", value: [{ id: "app", uses: ["capture"] }] }),
    },
    ipc: {
      handle: (name, fn) => {
        handlers.set(name, fn);
      },
      removeHandler: (name) => {
        handlers.delete(name);
      },
    },
    topFrame: { isTrustedTopFrame: (event) => event === "top" },
    lifecycle: {
      onQuit: (fn) => {
        quit = fn;
        return () => {};
      },
    },
  });
  const r = await runtime.broker.request("a", "capture");
  if (r.status !== "ok") throw new Error();
  const decide = handlers.get("agent-native:approvals:decide");
  if (!decide) throw new Error();
  NodeAssert.throws(() => decide("guest", { id: r.value.id, approve: true }));
  NodeAssert.deepEqual(decide("top", { id: r.value.id, approve: true }), {
    status: "ok",
    value: undefined,
  });
  quit();
  NodeAssert.equal(handlers.size, 0);
  NodeAssert.equal((await runtime.broker.request("a", "capture")).status, "unavailable");
});
NodeTest.test("host validates original manifest and trusted first-party status", async () => {
  const { ValidatingManifestVerifier } = await import("./adapters.ts");
  let used = "";
  const authority = {
    compiledFirstParty: async () => {
      used = "local";
      return { status: "ok" as const, value: [{ id: "app", manifest: { uses: ["capture"] } }] };
    },
    authenticatedW5: async () => {
      used = "hosted";
      return {
        status: "ok" as const,
        value: [{ id: "app", manifest: { uses: ["capture"], invalid: true } }],
      };
    },
    isFirstParty: () => true,
    parseOriginalNativeManifest: (raw: unknown) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        "invalid" in raw ||
        !("uses" in raw) ||
        !Array.isArray(raw.uses)
      )
        throw new Error();
      return { uses: raw.uses.filter((v: unknown): v is string => typeof v === "string") };
    },
  };
  const verifier = new ValidatingManifestVerifier(authority);
  NodeAssert.equal((await verifier.verifiedDeclarations(context("a"))).status, "invalid");
  NodeAssert.equal(used, "hosted");
  const local = {
    ...context("a"),
    connection: { ...context("a").connection, kind: "local-private" as const },
  };
  NodeAssert.equal((await verifier.verifiedDeclarations(local)).status, "ok");
  NodeAssert.equal(used, "local");
  NodeAssert.equal(
    (
      await new ValidatingManifestVerifier({
        ...authority,
        isFirstParty: () => false,
      }).verifiedDeclarations(local)
    ).status,
    "invalid",
  );
});
