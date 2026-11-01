import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  connectionKey,
  normalizeAuthority,
  workspacePartition,
  WorkspaceRegistry,
  withAuthorizedContext,
  type Broker,
  type BrokerIdentity,
  type CallerContext,
  type Storage,
} from "./index.ts";
import { localPrivateWorkspace, resolveAppDirectories, templatesWorkspace } from "./directories.ts";

function fixture() {
  let saved: string | null = null;
  const identities = new Map<string, BrokerIdentity>();
  const listeners = new Set<() => void>();
  let authorized = true;
  const broker: Broker = {
    current: (key) => identities.get(key) ?? null,
    subscribe: (f) => {
      listeners.add(f);
      return () => {
        listeners.delete(f);
      };
    },
    authorizeContext: () => authorized,
  };
  const storage: Storage = {
    load: async () => saved,
    save: async (value) => {
      saved = value;
    },
  };
  function set(identity: BrokerIdentity | null, key: string) {
    if (identity) identities.set(key, identity);
    else identities.delete(key);
    for (const listener of listeners) listener();
  }
  return {
    broker,
    storage,
    set,
    deny: () => {
      authorized = false;
      for (const listener of listeners) listener();
    },
  };
}
const identity = (authority: string, accountId = "same@example.test"): BrokerIdentity => ({
  authority,
  serverWorkspaceId: "default",
  accountId,
  accountEpoch: "1",
  revocation: "1",
});
const workspace = (authority: string) => ({
  authority,
  serverWorkspaceId: "default",
  name: "Default",
  kind: "hosted" as const,
  apps: [{ id: "crm", name: "CRM", url: `${authority}/crm` }],
  isDefault: true,
});

NodeTest.test(
  "connection identities isolate same workspace and account across authorities and persist selection",
  async () => {
    const f = fixture(),
      registry = await WorkspaceRegistry.open(f.storage, f.broker);
    const a = identity("https://ONE.example:443"),
      b = identity("https://two.example");
    const ka = connectionKey(a.authority, a.serverWorkspaceId),
      kb = connectionKey(b.authority, b.serverWorkspaceId);
    NodeAssert.notEqual(ka, kb);
    NodeAssert.notEqual(workspacePartition(ka), workspacePartition(kb));
    f.set(a, ka);
    f.set(b, kb);
    NodeAssert.equal((await registry.put(workspace(a.authority), a)).ok, true);
    NodeAssert.equal((await registry.put(workspace(b.authority), b)).ok, true);
    NodeAssert.equal((await registry.select(ka, a, "crm")).ok, true);
    const reopened = await WorkspaceRegistry.open(f.storage, f.broker);
    NodeAssert.deepEqual(reopened.selected(ka, a), {
      ok: true,
      value: { id: "crm", name: "CRM", url: "https://one.example/crm" },
    });
    NodeAssert.deepEqual(reopened.selected(kb, b), { ok: true, value: null });
    f.set({ ...a, accountEpoch: "2" }, ka);
    NodeAssert.deepEqual(reopened.selected(ka, a), { ok: false, reason: "unavailable" });
    NodeAssert.equal(reopened.selected(kb, b).ok, true);
    await reopened.setDefaultVisible(false);
    NodeAssert.equal(reopened.list().length, 0);
    await reopened.setDefaultVisible(true);
    NodeAssert.equal(reopened.list().length, 2);
  },
);

NodeTest.test("rejects unverified identities, unsafe origins and app URLs", async () => {
  const f = fixture(),
    registry = await WorkspaceRegistry.open(f.storage, f.broker),
    a = identity("https://one.example");
  NodeAssert.throws(() => normalizeAuthority("https://user:pass@example.com"));
  NodeAssert.equal((await registry.put(workspace(a.authority), a)).ok, false);
  const key = connectionKey(a.authority, a.serverWorkspaceId);
  f.set(a, key);
  NodeAssert.equal(
    (
      await registry.put(
        {
          ...workspace(a.authority),
          apps: [{ id: "x", name: "x", url: "https://user:secret@example.com" }],
        },
        a,
      )
    ).ok,
    false,
  );
  NodeAssert.equal(
    (await registry.put(localPrivateWorkspace("https://remote.example", "default", "local", []), a))
      .ok,
    false,
  );
});

NodeTest.test(
  "in-flight work is cancelled and stale results rejected on logout, account change or context revocation",
  async () => {
    for (const change of ["logout", "account", "context"] as const) {
      const f = fixture(),
        a = identity("https://one.example"),
        key = connectionKey(a.authority, a.serverWorkspaceId);
      const context: CallerContext = { ...a, sessionId: "session", runId: "run", target: "app" };
      f.set(a, key);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let signal!: AbortSignal;
      const result = withAuthorizedContext(f.broker, context, async (_context, s) => {
        signal = s;
        await pending;
        return "stale";
      });
      if (change === "logout") f.set(null, key);
      else if (change === "account") f.set({ ...a, accountEpoch: "2" }, key);
      else f.deny();
      NodeAssert.equal(signal.aborted, true);
      release();
      NodeAssert.deepEqual(await result, { ok: false, reason: "revoked" });
      NodeAssert.deepEqual(await withAuthorizedContext(f.broker, context, async () => 1), {
        ok: false,
        reason: "unavailable",
      });
    }
  },
);

NodeTest.test(
  "fixture templates directory matches only requested app names without moving source",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "workspace-fixture-"));
    try {
      await NodeFSP.mkdir(NodePath.join(root, "templates"));
      for (const name of ["crm-2", "voice-2", "meeting-notes-2", "tasks-2", "analytics-2", "old"])
        await NodeFSP.mkdir(NodePath.join(root, "templates", name));
      await NodeFSP.symlink(NodeOS.tmpdir(), NodePath.join(root, "templates", "escape-2"));
      NodeAssert.deepEqual(
        await resolveAppDirectories(root, { appsDirectory: "templates", appInclude: ["*-2"] }),
        ["analytics-2", "crm-2", "meeting-notes-2", "tasks-2", "voice-2"],
      );
      NodeAssert.equal(
        templatesWorkspace("https://example.test", "templates", "Templates", []).kind,
        "templates",
      );
      await NodeAssert.rejects(resolveAppDirectories(root, { appsDirectory: ".." }));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test("concurrent registry updates retain both workspace records", async () => {
  const f = fixture(),
    registry = await WorkspaceRegistry.open(f.storage, f.broker);
  const a = identity("https://one.example"),
    b = identity("https://two.example");
  f.set(a, connectionKey(a.authority, a.serverWorkspaceId));
  f.set(b, connectionKey(b.authority, b.serverWorkspaceId));
  NodeAssert.deepEqual(
    (
      await Promise.all([
        registry.put(workspace(a.authority), a),
        registry.put(workspace(b.authority), b),
      ])
    ).map((r) => r.ok),
    [true, true],
  );
  NodeAssert.equal((await WorkspaceRegistry.open(f.storage, f.broker)).list().length, 2);
});
