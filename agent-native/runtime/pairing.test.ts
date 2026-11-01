import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { ApprovalQueue, AppRegistry, CallerBroker } from "./core.ts";
import type { ApprovalView, CallerContext, Result } from "./core.ts";
import { createPairingOwner } from "./pairing.ts";

const caller: CallerContext = {
  connection: { authority: "https://workspace.example", workspaceId: "workspace", kind: "hosted" },
  identity: {
    authority: "https://workspace.example",
    workspaceId: "workspace",
    principalId: "person",
    epoch: "epoch-1",
    revocation: "revocation-1",
  },
  environmentId: "environment",
  sessionId: "session",
  threadId: "thread",
  runId: "run",
  target: "browser",
  generation: "generation-1",
};

function setup(now: () => number = () => 100) {
  const queue = new ApprovalQueue(now, 50);
  const broker = new CallerBroker(
    {
      resolve: async (credential) =>
        credential === "trusted" ? { status: "ok", value: caller } : { status: "unauthenticated" },
      subscribe: () => () => {},
    },
    new AppRegistry({
      read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
    }),
    queue,
  );
  const approvals = {
    list: () => queue.list(),
    decide: (id: string, approve: boolean) => queue.decide(id, approve),
  };
  return { queue, broker, approvals };
}

function pendingFor(approval: ApprovalView, installs: string[]) {
  return Object.freeze({
    approval,
    extensionId: "abcdefghijklmnopabcdefghijklmnop",
    profileRoot: "/private/chrome-profile",
    async install() {
      installs.push(approval.id);
      return { status: "ok" as const, value: { installed: true } };
    },
  });
}

NodeTest.test(
  "pairing approval metadata comes from the exact retained pending object",
  async () => {
    const { broker, approvals } = setup();
    const requested = await broker.request("trusted", "chrome.pair");
    NodeAssert.equal(requested.status, "ok");
    if (requested.status !== "ok") return;
    const installs: string[] = [];
    const pending = pendingFor(requested.value, installs);
    const owner = createPairingOwner({
      approvals,
      prepare: async () => ({ status: "ok", value: pending }),
    });

    NodeAssert.deepEqual(await owner.prepare(), { status: "ok", value: pending.approval });
    const listed = owner.list();
    NodeAssert.equal(listed.length, 1);
    NodeAssert.equal(listed[0]?.extensionId, pending.extensionId);
    NodeAssert.equal(listed[0]?.profileRoot, pending.profileRoot);
    NodeAssert.equal(Object.isFrozen(listed[0]), true);
    NodeAssert.equal(await owner.decide(requested.value.id, true), "installed");
    NodeAssert.deepEqual(installs, [requested.value.id]);
    NodeAssert.equal(await owner.decide(requested.value.id, true), "missing");
    NodeAssert.deepEqual(installs, [requested.value.id]);
    owner.close();
    broker.dispose();
  },
);

NodeTest.test("denial, expiration, and unknown approval never install", async () => {
  let now = 100;
  const { broker, approvals } = setup(() => now);
  const installs: string[] = [];
  const requests: ApprovalView[] = [];
  const owner = createPairingOwner({
    approvals,
    prepare: async () => {
      const requested = await broker.request("trusted", "chrome.pair");
      if (requested.status !== "ok") return requested;
      requests.push(requested.value);
      return { status: "ok", value: pendingFor(requested.value, installs) };
    },
  });

  NodeAssert.equal((await owner.prepare()).status, "ok");
  NodeAssert.equal(await owner.decide(requests[0]!.id, false), "denied");
  NodeAssert.equal((await owner.prepare()).status, "ok");
  now = 150;
  NodeAssert.equal(await owner.decide(requests[1]!.id, true), "expired");
  NodeAssert.equal(await owner.decide("unknown", true), "missing");
  NodeAssert.deepEqual(installs, []);
  owner.close();
  broker.dispose();
});

NodeTest.test("missing trusted host adapter is unavailable and does not prepare", async () => {
  const { approvals, broker } = setup();
  const owner = createPairingOwner({ approvals });
  NodeAssert.deepEqual(await owner.prepare(), { status: "unavailable" });
  NodeAssert.equal(owner.list().length, 0);
  owner.close();
  broker.dispose();
});

NodeTest.test("revoked approval and substituted approval ID never install", async () => {
  const { broker, approvals, queue } = setup();
  const requested = await broker.request("trusted", "chrome.pair");
  NodeAssert.equal(requested.status, "ok");
  if (requested.status !== "ok") return;
  const installs: string[] = [];
  const owner = createPairingOwner({
    approvals,
    prepare: async () => ({
      status: "ok",
      value: pendingFor(requested.value, installs),
    }),
  });
  await owner.prepare();
  NodeAssert.equal(await owner.decide("substituted-approval", true), "missing");
  queue.invalidate(() => true);
  NodeAssert.equal(owner.list().length, 0);
  NodeAssert.equal(await owner.decide(requested.value.id, true), "missing");
  NodeAssert.deepEqual(installs, []);
  owner.close();
  broker.dispose();
});

NodeTest.test(
  "close prevents a delayed prepare result from being retained or installed",
  async () => {
    const { broker, approvals } = setup();
    const requested = await broker.request("trusted", "chrome.pair");
    NodeAssert.equal(requested.status, "ok");
    if (requested.status !== "ok") return;
    const installs: string[] = [];
    let release!: (value: Result<ReturnType<typeof pendingFor>>) => void;
    const delayed = new Promise<Result<ReturnType<typeof pendingFor>>>((resolve) => {
      release = resolve;
    });
    const owner = createPairingOwner({ approvals, prepare: () => delayed });
    const preparing = owner.prepare();
    owner.close();
    release({ status: "ok", value: pendingFor(requested.value, installs) });
    NodeAssert.deepEqual(await preparing, { status: "unavailable" });
    NodeAssert.equal(owner.list().length, 0);
    NodeAssert.deepEqual(installs, []);
    NodeAssert.equal(
      approvals.list().some((item) => item.id === requested.value.id),
      false,
    );
    broker.dispose();
  },
);
