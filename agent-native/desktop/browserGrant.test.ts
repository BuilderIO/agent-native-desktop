import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { completeBrowserGrant } from "./browserGrant.ts";
import { CallerBroker, AppRegistry, ApprovalQueue } from "../runtime/core.ts";
const context = {
  connection: { authority: "https://workspace.example", workspaceId: "w", kind: "hosted" as const },
  identity: {
    authority: "https://workspace.example",
    workspaceId: "w",
    principalId: "p",
    epoch: "e",
    revocation: "r",
  },
  environmentId: "env",
  sessionId: "s",
  threadId: "t",
  runId: "run",
  target: "browser",
  generation: "g",
};
NodeTest.test(
  "a final broker revalidation failure rolls back an already delivered browser grant",
  async () => {
    let current = context;
    const source = {
      resolve: async () => ({ status: "ok" as const, value: current }),
      subscribe: () => () => {},
    };
    const approvals = new ApprovalQueue();
    const broker = new CallerBroker(
      source,
      new AppRegistry({
        read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.control"] }] }),
      }),
      approvals,
    );
    try {
      const pending = await broker.request("fixture", "chrome.control");
      NodeAssert.equal(pending.status, "ok");
      if (pending.status !== "ok") return;
      approvals.decide(pending.value.id, true);
      let active = false;
      const result = await completeBrowserGrant({
        broker,
        credential: "fixture",
        approvalId: pending.value.id,
        taskId: "task",
        current: () => true,
        grant: async () => {
          active = true;
          current = { ...context, generation: "new" };
        },
        rollback: () => {
          active = false;
        },
      });
      NodeAssert.equal(result.status, "revoked");
      NodeAssert.equal(active, false);
    } finally {
      broker.dispose();
    }
  },
);
NodeTest.test("off/on generation change cannot revive an in-flight grant", async () => {
  let generation = 0;
  let active = false;
  const broker = {
    execute: async (_credential: string, _capability: string, _approval: string, work: any) => ({
      status: "ok" as const,
      value: await work(context, new AbortController().signal),
    }),
  } as Pick<CallerBroker, "execute">;
  await NodeAssert.rejects(
    completeBrowserGrant({
      broker,
      credential: "fixture",
      approvalId: "approval",
      taskId: "task",
      current: () => generation === 0,
      grant: async () => {
        active = true;
        generation += 2;
      },
      rollback: () => {
        active = false;
      },
    }),
  );
  NodeAssert.equal(active, false);
});
