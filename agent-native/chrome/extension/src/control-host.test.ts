import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createControlHost } from "./control-host.ts";

const now = 1_800_000_000_000;
const context = {
  authority: "https://example.com",
  workspace: "w",
  accountEpoch: "e",
  revocation: 1,
};
const grant = {
  type: "grant",
  taskId: "task",
  tabId: 3,
  url: "https://example.com/",
  origins: ["https://example.com"],
  expiresAt: now + 1000,
};
const command = {
  type: "command",
  request: { id: "1", taskId: "task", command: { type: "observe" } },
};
function setup() {
  let authorized = true;
  let busy = false;
  let selected = { id: 3, url: "https://example.com/", title: "Selected" };
  const active = new Set<string>();
  let execute: () => Promise<unknown> = async () => "ok";
  const control = createControlHost({
    bridge: { authorized: async (c) => authorized && c.revocation === context.revocation },
    captureBusy: () => busy,
    selectedTab: async () => selected,
    control: {
      grant: (id) => {
        active.add(id);
      },
      execute: () => execute(),
      revoke: async (id) => {
        active.delete(id);
      },
      emergencyStopAll: async () => {
        active.clear();
      },
    },
  });
  return {
    control,
    active,
    setAuthorized: (v: boolean) => {
      authorized = v;
    },
    setSelected: (v: typeof selected) => {
      selected = v;
    },
    setBusy: (v: boolean) => {
      busy = v;
    },
    setExecute: (v: () => Promise<unknown>) => {
      execute = v;
    },
  };
}
NodeTest.beforeEach((t) =>
  (t as NodeTest.TestContext).mock.timers.enable({ apis: ["Date", "setTimeout"], now }),
);
NodeTest.test("only paired context may grant, and commands require a live grant", async (t) => {
  const f = setup();
  await NodeAssert.rejects(f.control.dispatch(grant, { ...context, revocation: 2 }));
  await NodeAssert.rejects(f.control.dispatch(command, context));
  f.setBusy(true);
  await NodeAssert.rejects(f.control.dispatch(grant, context));
  f.setBusy(false);
  await f.control.dispatch(grant, context);
  NodeAssert.equal(await f.control.dispatch(command, context), "ok");
  await NodeAssert.rejects(
    f.control.dispatch(
      {
        ...command,
        request: { ...command.request, command: { type: "evaluate", expression: "alert(1)" } },
      },
      context,
    ),
  );
  t.mock.timers.tick(1000);
  await NodeAssert.rejects(f.control.dispatch(command, context));
  NodeAssert.equal(f.active.size, 0);
  await f.control.dispatch({ ...grant, expiresAt: now + 2000 }, context);
  await f.control.dispatch({ type: "revoke", taskId: "task" }, context);
  await NodeAssert.rejects(f.control.dispatch(command, context));
});
NodeTest.test("disconnect or context loss during a command revokes all grants", async () => {
  const f = setup();
  await f.control.dispatch(grant, context);
  let finish!: () => void;
  f.setExecute(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("ok");
      }),
  );
  const pending = f.control.dispatch(command, context);
  await Promise.resolve();
  await Promise.resolve();
  await f.control.revoke();
  finish();
  await NodeAssert.rejects(pending);
  NodeAssert.equal(f.active.size, 0);
  await f.control.dispatch(grant, context);
  f.setAuthorized(false);
  await NodeAssert.rejects(f.control.dispatch(command, context));
  await f.control.revoke();
});

NodeTest.test(
  "selected tab is authenticated, authority bound, and rechecked at grant",
  async () => {
    const f = setup();
    NodeAssert.deepEqual(await f.control.dispatch({ type: "selected" }, context), {
      tabId: 3,
      url: "https://example.com/",
      title: "Selected",
    });
    await NodeAssert.rejects(f.control.dispatch({ type: "selected", tabId: 99 }, context));
    f.setSelected({ id: 3, url: "https://other.example/", title: "Other" });
    await NodeAssert.rejects(f.control.dispatch({ type: "selected" }, context));
    await NodeAssert.rejects(f.control.dispatch(grant, context));
    f.setSelected({ id: 4, url: "https://example.com/", title: "Changed" });
    await NodeAssert.rejects(f.control.dispatch(grant, context));
    f.setAuthorized(false);
    await NodeAssert.rejects(f.control.dispatch({ type: "selected" }, context));
  },
);
