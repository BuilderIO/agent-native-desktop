import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { HostBridge, STATE_KEY } from "./host.ts";
import { parseInventory, sessionValid } from "../../protocol/bridge.ts";

class FakeStorage {
  data: Record<string, unknown> = {};
  async get(key: string) {
    return { [key]: this.data[key] };
  }
  async set(values: Record<string, unknown>) {
    Object.assign(this.data, structuredClone(values));
  }
  async remove(keys: string | string[]) {
    for (const key of [keys].flat()) delete this.data[key];
  }
}
const context = {
  authority: "https://workspace.example",
  workspace: "one",
  accountEpoch: "epoch-1",
  revocation: 2,
};
const descriptor = {
  id: "clips",
  name: "Clips",
  path: "/apps/clips",
  firstParty: true,
  capabilities: ["clipboard-write"],
};
NodeTest.test(
  "fake Chrome storage: pairing, inventory, context change and revocation fail closed",
  async () => {
    const storage = new FakeStorage();
    const bridge = new HostBridge(storage);
    const now = 1000;
    let nonce = await bridge.begin(context, now);
    NodeAssert.match(nonce, /^[a-f0-9]{64}$/);
    NodeAssert.equal(
      await bridge.accept(
        { nonce: "forged", context, chatPath: "/chat", expiresAt: now + 1000 },
        context.authority,
        now,
      ),
      false,
    );
    NodeAssert.equal(
      await bridge.accept(
        { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
        context.authority,
        now,
      ),
      false,
    );
    nonce = await bridge.begin(context, now);
    NodeAssert.equal(
      await bridge.accept(
        { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
        "https://evil.example",
        now,
      ),
      false,
    );
    nonce = await bridge.begin(context, now);
    NodeAssert.equal(
      await bridge.accept(
        { nonce, context, chatPath: "/chat", expiresAt: now },
        context.authority,
        now,
      ),
      false,
    );
    nonce = await bridge.begin(context, now);
    NodeAssert.equal(
      await bridge.accept(
        { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
        context.authority,
        now,
      ),
      true,
    );
    NodeAssert.equal(
      await bridge.pushInventory({ context, apps: [descriptor] }, context, now),
      true,
    );
    const state = storage.data[STATE_KEY] as any;
    NodeAssert.equal(state.inventory.apps[0]!.url, "https://workspace.example/apps/clips");
    NodeAssert.equal(
      sessionValid(state.session, { ...context, accountEpoch: "epoch-2" }, now),
      false,
    );
    NodeAssert.equal(sessionValid(state.session, { ...context, revocation: 3 }, now), false);
    NodeAssert.equal(sessionValid(state.session, context, now + 1000), false);
    NodeAssert.equal(
      await bridge.pushInventory(
        { context, apps: [descriptor] },
        { ...context, workspace: "other" },
        now,
      ),
      false,
    );
    await bridge.revoke();
    NodeAssert.equal(storage.data[STATE_KEY], undefined);
  },
);
NodeTest.test(
  "inventory is immutable, scoped and rejects unsafe descriptors and capabilities",
  () => {
    const raw = { context, apps: [descriptor] };
    const inventory = parseInventory(raw, context)!;
    descriptor.name = "Changed";
    NodeAssert.equal(inventory.apps[0]!.name, "Clips");
    descriptor.name = "Clips";
    NodeAssert.ok(Object.isFrozen(inventory.apps[0]!.capabilities));
    for (const patch of [
      { path: "//evil.test/x" },
      { path: "/a/../b" },
      { path: "/%2e%2e/b" },
      { path: "https://evil.test" },
      { name: "" },
      { firstParty: false },
      { capabilities: ["camera"] },
    ]) {
      NodeAssert.equal(
        parseInventory({ context, apps: [{ ...descriptor, ...patch }] }, context),
        null,
      );
    }
    NodeAssert.equal(
      parseInventory(
        { context: { ...context, authority: "https://u:p@workspace.example" }, apps: [] },
        context,
      ),
      null,
    );
    NodeAssert.equal(parseInventory({ context, apps: [descriptor, descriptor] }, context), null);
  },
);

NodeTest.test(
  "popover selection handles empty, sticky, back, missing apps and workspace scope",
  async () => {
    const { selectedApp, stickyKey } = await import("./popover-state.ts");
    const apps = parseInventory({ context, apps: [descriptor] }, context)!.apps;
    NodeAssert.equal(selectedApp([], "clips"), null);
    NodeAssert.equal(selectedApp(apps, null), null);
    NodeAssert.equal(selectedApp(apps, "clips")?.name, "Clips");
    NodeAssert.equal(selectedApp(apps, "missing"), null);
    NodeAssert.notEqual(stickyKey(context), stickyKey({ ...context, workspace: "two" }));
  },
);
