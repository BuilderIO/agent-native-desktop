import { test } from "node:test";
import assert from "node:assert/strict";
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
test("fake Chrome storage: pairing, inventory, context change and revocation fail closed", async () => {
  const storage = new FakeStorage();
  const bridge = new HostBridge(storage);
  const now = 1000;
  let nonce = await bridge.begin(context, now);
  assert.match(nonce, /^[a-f0-9]{64}$/);
  assert.equal(
    await bridge.accept(
      { nonce: "forged", context, chatPath: "/chat", expiresAt: now + 1000 },
      context.authority,
      now,
    ),
    false,
  );
  assert.equal(
    await bridge.accept(
      { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
      context.authority,
      now,
    ),
    false,
  );
  nonce = await bridge.begin(context, now);
  assert.equal(
    await bridge.accept(
      { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
      "https://evil.example",
      now,
    ),
    false,
  );
  nonce = await bridge.begin(context, now);
  assert.equal(
    await bridge.accept(
      { nonce, context, chatPath: "/chat", expiresAt: now },
      context.authority,
      now,
    ),
    false,
  );
  nonce = await bridge.begin(context, now);
  assert.equal(
    await bridge.accept(
      { nonce, context, chatPath: "/chat", expiresAt: now + 1000 },
      context.authority,
      now,
    ),
    true,
  );
  assert.equal(await bridge.pushInventory({ context, apps: [descriptor] }, context, now), true);
  const state = storage.data[STATE_KEY] as any;
  assert.equal(state.inventory.apps[0].url, "https://workspace.example/apps/clips");
  assert.equal(sessionValid(state.session, { ...context, accountEpoch: "epoch-2" }, now), false);
  assert.equal(sessionValid(state.session, { ...context, revocation: 3 }, now), false);
  assert.equal(sessionValid(state.session, context, now + 1000), false);
  assert.equal(
    await bridge.pushInventory(
      { context, apps: [descriptor] },
      { ...context, workspace: "other" },
      now,
    ),
    false,
  );
  await bridge.revoke();
  assert.equal(storage.data[STATE_KEY], undefined);
});
test("inventory is immutable, scoped and rejects unsafe descriptors and capabilities", () => {
  const raw = { context, apps: [descriptor] };
  const inventory = parseInventory(raw, context)!;
  descriptor.name = "Changed";
  assert.equal(inventory.apps[0].name, "Clips");
  descriptor.name = "Clips";
  assert.ok(Object.isFrozen(inventory.apps[0].capabilities));
  for (const patch of [
    { path: "//evil.test/x" },
    { path: "/a/../b" },
    { path: "/%2e%2e/b" },
    { path: "https://evil.test" },
    { name: "" },
    { firstParty: false },
    { capabilities: ["camera"] },
  ]) {
    assert.equal(parseInventory({ context, apps: [{ ...descriptor, ...patch }] }, context), null);
  }
  assert.equal(
    parseInventory(
      { context: { ...context, authority: "https://u:p@workspace.example" }, apps: [] },
      context,
    ),
    null,
  );
  assert.equal(parseInventory({ context, apps: [descriptor, descriptor] }, context), null);
});

test("popover selection handles empty, sticky, back, missing apps and workspace scope", async () => {
  const { selectedApp, stickyKey } = await import("./popover-state.ts");
  const apps = parseInventory({ context, apps: [descriptor] }, context)!.apps;
  assert.equal(selectedApp([], "clips"), null);
  assert.equal(selectedApp(apps, null), null);
  assert.equal(selectedApp(apps, "clips")?.name, "Clips");
  assert.equal(selectedApp(apps, "missing"), null);
  assert.notEqual(stickyKey(context), stickyKey({ ...context, workspace: "two" }));
});
