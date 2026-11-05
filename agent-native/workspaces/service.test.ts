import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  WorkspaceService,
  connectionKey,
  withTrustedRun,
  type AtomicStorage,
  type Connection,
  type Identity,
  type IdentitySource,
  type ManifestSource,
  type Result,
  type TrustedRunSource,
} from "./service.ts";
import { observeCatalog } from "../shell/workspaceCatalog.ts";
const a: Connection = { authority: "https://ONE.test", workspaceId: "default", kind: "hosted" };
const b: Connection = { authority: "https://two.test", workspaceId: "default", kind: "hosted" };
const id = (c: Connection, principalId = "same@example.test", epoch = "1"): Identity => ({
  authority: c.authority,
  workspaceId: c.workspaceId,
  principalId,
  epoch,
  revocation: "1",
});
const catalog = {
  apps: [{ id: "crm-2", path: "/crm-2", url: "https://beta.crm-2.agent-native.com" }],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture() {
  let raw: string | null = null;
  const listeners = new Set<() => void>();
  const identities = new Map<string, Result<Identity>>();
  const storage: AtomicStorage = {
    async load() {
      return raw;
    },
    async replace(value) {
      raw = value;
    },
  };
  const source: IdentitySource = {
    current(c) {
      return identities.get(connectionKey(c)) ?? { status: "unauthenticated" };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const set = (c: Connection, value: Result<Identity>) => {
    identities.set(connectionKey(c), value);
    for (const fn of listeners) fn();
  };
  return { storage, source, set, raw: () => raw };
}
const manifests: ManifestSource = {
  async read() {
    return { status: "ok", value: catalog };
  },
};
NodeTest.test(
  "isolates equal workspace IDs and principals across authorities and persists selection",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(a) });
    f.set(b, { status: "ok", value: id(b) });
    NodeAssert.notEqual(connectionKey(a), connectionKey(b));
    const s = await WorkspaceService.open(f.storage, f.source, manifests);
    await s.putMetadata({ connection: a, label: "Same email" });
    await s.putMetadata({ connection: b, label: "Same email" });
    await s.refresh(a);
    await s.refresh(b);
    NodeAssert.equal((await s.select(a, "crm-2")).status, "ok");
    NodeAssert.equal(s.snapshot(b).selected, null);
    s.dispose();
    const reopened = await WorkspaceService.open(f.storage, f.source, manifests);
    await reopened.refresh(a);
    await reopened.refresh(b);
    NodeAssert.equal(reopened.snapshot(a).selected, "crm-2");
    NodeAssert.equal(reopened.snapshot(b).selected, null);
    reopened.dispose();
  },
);
NodeTest.test(
  "account change, forged metadata and local kind cannot authorize a hosted identity",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(b) });
    const s = await WorkspaceService.open(f.storage, f.source, manifests);
    await s.putMetadata({ connection: a, label: "forged same@example.test" });
    await s.refresh(a);
    NodeAssert.equal(s.snapshot(a).status, "unauthenticated");
    NodeAssert.equal((await s.select(a, "crm-2")).status, "unauthenticated");
    f.set(a, { status: "ok", value: id(a, "one") });
    await s.refresh(a);
    await s.select(a, "crm-2");
    f.set(a, { status: "ok", value: id(a, "two") });
    await s.refresh(a);
    NodeAssert.equal(s.snapshot(a).selected, null);
    f.set(a, { status: "ok", value: id(a, "one", "2") });
    await s.refresh(a);
    NodeAssert.equal(s.snapshot(a).selected, null);
    s.dispose();
  },
);
NodeTest.test(
  "stale manifest completion, logout and source failure never repopulate catalog",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(a) });
    const pending = deferred<Result<unknown>>();
    const slow: ManifestSource = { read: () => pending.promise };
    const s = await WorkspaceService.open(f.storage, f.source, slow);
    await s.putMetadata({ connection: a, label: "A" });
    const old = s.refresh(a);
    f.set(a, { status: "unauthenticated" });
    pending.resolve({ status: "ok", value: catalog });
    await old;
    NodeAssert.equal(s.snapshot(a).status, "unauthenticated");
    NodeAssert.deepEqual(s.snapshot(a).apps, []);
    f.set(a, { status: "unavailable" });
    NodeAssert.equal(s.snapshot(a).status, "unavailable");
    s.dispose();
  },
);
NodeTest.test("manifest failure statuses and malformed W5 data remain distinct", async () => {
  const f = fixture();
  f.set(a, { status: "ok", value: id(a) });
  let response: Result<unknown> = { status: "unsupported" };
  const s = await WorkspaceService.open(f.storage, f.source, {
    async read() {
      return response;
    },
  });
  await s.putMetadata({ connection: a, label: "A" });
  await s.refresh(a);
  NodeAssert.equal(s.snapshot(a).status, "unsupported");
  response = { status: "ok", value: { apps: [{ id: "x", path: "/x", url: "javascript:evil" }] } };
  await s.refresh(a);
  NodeAssert.equal(s.snapshot(a).status, "unreadable");
  response = { status: "revoked" };
  await s.refresh(a);
  NodeAssert.equal(s.snapshot(a).status, "revoked");
  s.dispose();
});
NodeTest.test(
  "trusted run source binds caller and suppresses a result after revocation",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(a) });
    const wait = deferred<string>();
    const invocation = {};
    const source: TrustedRunSource<object> = {
      resolve(value) {
        return value === invocation
          ? {
              status: "ok",
              value: {
                connection: a,
                identity: id(a),
                sessionId: "session",
                runId: "run",
                target: "crm-2",
              },
            }
          : { status: "unauthenticated" };
      },
      isCurrent(value) {
        return value === invocation;
      },
      subscribe() {
        return () => {};
      },
    };
    NodeAssert.equal(
      (await withTrustedRun(source, f.source, {}, async () => "bad")).status,
      "unauthenticated",
    );
    const result = withTrustedRun(source, f.source, invocation, async () => wait.promise);
    f.set(a, { status: "revoked" });
    wait.resolve("secret");
    NodeAssert.equal((await result).status, "revoked");
  },
);
NodeTest.test("shell drops delayed pre-logout reads", async () => {
  const f = fixture();
  const s = await WorkspaceService.open(f.storage, f.source, manifests);
  const old = deferred<readonly { connection: Connection; label: string }[]>();
  let calls = 0;
  let notify = () => {};
  let published = -1;
  const stop = observeCatalog(
    {
      list: () => (++calls === 1 ? old.promise : Promise.resolve([])),
      async snapshot() {
        return { status: "unauthenticated", apps: [], selected: null };
      },
      async select() {
        return { status: "unauthenticated" };
      },
      subscribe(fn) {
        notify = fn;
        return () => {};
      },
    },
    (rows) => {
      published = rows.status === "ok" ? rows.rows.length : -2;
    },
  );
  notify();
  await Promise.resolve();
  await Promise.resolve();
  old.resolve([{ connection: a, label: "stale" }]);
  await Promise.resolve();
  await Promise.resolve();
  NodeAssert.equal(published, 0);
  stop();
  s.dispose();
});
NodeTest.test("hosted failure never falls back to the explicit local principal", async () => {
  const local: Connection = {
    authority: "http://localhost:8080",
    workspaceId: "local",
    kind: "local-private",
  };
  const f = fixture();
  f.set(local, { status: "ok", value: id(local, "local-principal") });
  f.set(a, { status: "unavailable" });
  const s = await WorkspaceService.open(f.storage, f.source, manifests);
  await s.putMetadata({ connection: local, label: "Local" });
  await s.putMetadata({ connection: a, label: "Hosted" });
  await s.refresh(local);
  await s.refresh(a);
  NodeAssert.equal(s.snapshot(local).status, "ok");
  NodeAssert.equal(s.snapshot(a).status, "unavailable");
  NodeAssert.equal(
    (await s.select({ ...a, kind: "local-private" }, "crm-2")).status,
    "unavailable",
  );
  await NodeAssert.rejects(
    s.putMetadata({ connection: { ...a, kind: "local-private" }, label: "forged" }),
  );
  s.dispose();
});
NodeTest.test("identity source exceptions are unavailable", async () => {
  const f = fixture();
  const source: IdentitySource = {
    current() {
      throw new Error("offline");
    },
    subscribe() {
      return () => {};
    },
  };
  const s = await WorkspaceService.open(f.storage, source, manifests);
  await s.putMetadata({ connection: a, label: "A" });
  await s.refresh(a);
  NodeAssert.equal(s.snapshot(a).status, "unavailable");
  s.dispose();
});

NodeTest.test("invalid authority and manifest paths are rejected and kind is checked", async () => {
  const f = fixture();
  f.set(a, { status: "ok", value: id(a) });
  let path = "/ok";
  const s = await WorkspaceService.open(f.storage, f.source, {
    async read() {
      return { status: "ok", value: { apps: [{ id: "x", path, url: "https://example.test" }] } };
    },
  });
  await NodeAssert.rejects(
    s.putMetadata({ connection: { ...a, authority: "http://example.test" }, label: "bad" }),
  );
  await NodeAssert.rejects(
    s.putMetadata({ connection: { ...a, kind: "local-private" }, label: "bad" }),
  );
  await s.putMetadata({ connection: a, label: "A" });
  for (path of ["/../x", "/%2e%2e/x", "/a\\b", "//evil"]) {
    await s.refresh(a);
    NodeAssert.equal(s.snapshot(a).status, "unreadable");
  }
  NodeAssert.equal(s.snapshot({ ...a, kind: "local-private" }).status, "unavailable");
  s.dispose();
});
NodeTest.test(
  "storage failure leaves state unchanged and dispose suppresses late completion",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(a) });
    const pending = deferred<Result<unknown>>();
    const s = await WorkspaceService.open(f.storage, f.source, { read: () => pending.promise });
    await s.putMetadata({ connection: a, label: "A" });
    let notifications = 0;
    s.subscribe(() => notifications++);
    const read = s.refresh(a);
    s.dispose();
    const before = notifications;
    pending.resolve({ status: "ok", value: catalog });
    await read;
    NodeAssert.equal(notifications, before);
    NodeAssert.equal(s.snapshot(a).status, "unavailable");
    const broken = await WorkspaceService.open(
      {
        load: async () => null,
        replace: async () => {
          throw new Error("disk");
        },
      },
      f.source,
      manifests,
    );
    await NodeAssert.rejects(broken.putMetadata({ connection: a, label: "A" }));
    NodeAssert.deepEqual(broken.list(), []);
    broken.dispose();
  },
);

NodeTest.test("private file storage replaces data with private permissions", async () => {
  const NodeFs = await import("node:fs/promises");
  const NodeOs = await import("node:os");
  const NodePath = await import("node:path");
  const { privateFileStorage } = await import("./host.ts");
  const dir = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "workspace-storage-"));
  const file = NodePath.join(dir, "metadata.json");
  const storage = privateFileStorage(file);
  NodeAssert.equal(await storage.load(), null);
  await storage.replace("one");
  await storage.replace("two");
  NodeAssert.equal(await storage.load(), "two");
  NodeAssert.equal((await NodeFs.stat(file)).mode & 0o777, 0o600);
});

NodeTest.test("a delayed selection cannot restore a removed manifest app", async () => {
  const f = fixture();
  f.set(a, { status: "ok", value: id(a) });
  const started = deferred<void>();
  const release = deferred<void>();
  let block = false;
  let apps = catalog.apps;
  const storage: AtomicStorage = {
    load: () => f.storage.load(),
    async replace(value) {
      if (block) {
        started.resolve(undefined);
        await release.promise;
      }
      await f.storage.replace(value);
    },
  };
  const service = await WorkspaceService.open(storage, f.source, {
    read: async () => ({ status: "ok", value: { apps } }),
  });
  await service.putMetadata({ connection: a, label: "A" });
  await service.refresh(a);
  block = true;
  const selection = service.select(a, "crm-2");
  await started.promise;
  apps = [];
  await service.refresh(a);
  release.resolve(undefined);
  NodeAssert.equal((await selection).status, "unavailable");
  NodeAssert.deepEqual(service.snapshot(a).apps, []);
  NodeAssert.equal(service.snapshot(a).selected, null);
  service.dispose();
});

NodeTest.test(
  "same-identity refresh retains the ready catalog and selection until its result",
  async () => {
    const f = fixture();
    f.set(a, { status: "ok", value: id(a) });
    let response: Promise<Result<unknown>> = Promise.resolve({ status: "ok", value: catalog });
    const s = await WorkspaceService.open(f.storage, f.source, { read: () => response });
    await s.putMetadata({ connection: a, label: "A" });
    await s.refresh(a);
    await s.select(a, "crm-2");
    const ready = s.snapshot(a);
    NodeAssert.equal(ready.selected, "crm-2");
    const first = deferred<Result<unknown>>();
    response = first.promise;
    const stale = s.refresh(a);
    NodeAssert.deepEqual(s.snapshot(a), { ...ready, status: "loading" });
    const second = deferred<Result<unknown>>();
    response = second.promise;
    const latest = s.refresh(a);
    NodeAssert.equal((await s.select(a, "crm-2")).status, "unavailable");
    NodeAssert.deepEqual(s.snapshot(a), { ...ready, status: "loading" });
    first.resolve({ status: "ok", value: { apps: [] } });
    await stale;
    NodeAssert.deepEqual(s.snapshot(a), { ...ready, status: "loading" });
    second.resolve({ status: "ok", value: catalog });
    await latest;
    NodeAssert.deepEqual(s.snapshot(a), ready);
    response = Promise.resolve({ status: "ok", value: { apps: [] } });
    await s.refresh(a);
    NodeAssert.deepEqual(s.snapshot(a).apps, []);
    s.dispose();
  },
);

NodeTest.test(
  "loading never retains apps across identity changes, final failures or removal",
  async () => {
    for (const change of ["principal", "epoch", "revocation", "failure", "remove"] as const) {
      const f = fixture();
      const original = id(a);
      f.set(a, { status: "ok", value: original });
      let response: Promise<Result<unknown>> = Promise.resolve({ status: "ok", value: catalog });
      const s = await WorkspaceService.open(f.storage, f.source, { read: () => response });
      await s.putMetadata({ connection: a, label: "A" });
      await s.refresh(a);
      const pending = deferred<Result<unknown>>();
      response = pending.promise;
      if (change === "remove") {
        await s.remove(a);
        await s.putMetadata({ connection: a, label: "New connection" });
      } else if (change === "failure") {
        response = Promise.resolve({ status: "unavailable" });
        await s.refresh(a);
        response = pending.promise;
      } else {
        f.set(a, {
          status: "ok",
          value: {
            ...original,
            ...(change === "principal" ? { principalId: "new-user" } : {}),
            ...(change === "epoch" ? { epoch: "new-epoch" } : {}),
            ...(change === "revocation" ? { revocation: "new-revocation" } : {}),
          },
        });
      }
      const refreshing = s.refresh(a);
      NodeAssert.deepEqual(s.snapshot(a).apps, [], change);
      NodeAssert.equal(s.snapshot(a).selected, null, change);
      pending.resolve({ status: "revoked" });
      await refreshing;
      NodeAssert.deepEqual(s.snapshot(a).apps, [], change);
      s.dispose();
    }
  },
);

NodeTest.test(
  "retained loading apps clear on terminal results and an identity change during read",
  async () => {
    for (const ending of [
      "unavailable",
      "revoked",
      "unauthenticated",
      "unsupported",
      "unreadable",
      "invalid-manifest",
      "identity-change",
    ] as const) {
      const f = fixture();
      f.set(a, { status: "ok", value: id(a) });
      let response: Promise<Result<unknown>> = Promise.resolve({ status: "ok", value: catalog });
      const s = await WorkspaceService.open(f.storage, f.source, { read: () => response });
      await s.putMetadata({ connection: a, label: "A" });
      await s.refresh(a);
      const ready = s.snapshot(a);
      NodeAssert.equal(ready.apps.length, 1);
      const pending = deferred<Result<unknown>>();
      response = pending.promise;
      const refreshing = s.refresh(a);
      NodeAssert.deepEqual(s.snapshot(a), { ...ready, status: "loading" });
      if (ending === "identity-change") f.set(a, { status: "unauthenticated" });
      pending.resolve(
        ending === "invalid-manifest"
          ? { status: "ok", value: { apps: [{ id: "bad", path: "/bad", url: "javascript:bad" }] } }
          : ending === "identity-change"
            ? { status: "ok", value: catalog }
            : { status: ending },
      );
      await refreshing;
      NodeAssert.deepEqual(s.snapshot(a).apps, [], ending);
      NodeAssert.equal(s.snapshot(a).selected, null, ending);
      NodeAssert.equal(
        s.snapshot(a).status,
        ending === "invalid-manifest"
          ? "unreadable"
          : ending === "identity-change"
            ? "unauthenticated"
            : ending,
      );
      s.dispose();
    }
  },
);
