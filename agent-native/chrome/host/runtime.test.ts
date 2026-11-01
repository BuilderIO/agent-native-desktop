import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import type { CallerContext, TrustedCallerSource } from "../../runtime/core.ts";
import { createRuntimeHostTrust } from "./runtime.ts";
const context: CallerContext = {
  connection: { authority: "https://example.com", workspaceId: "w", kind: "hosted" },
  identity: {
    authority: "https://example.com",
    workspaceId: "w",
    principalId: "p",
    epoch: "e",
    revocation: "r",
  },
  environmentId: "env",
  sessionId: "s",
  threadId: "t",
  runId: "r",
  target: "app",
  generation: "g",
};
NodeTest.test(
  "async runtime snapshot changes revoke old invocation and reject replay",
  async () => {
    for (const field of ["runId", "target", "generation"] as const) {
      let current = context;
      const source: TrustedCallerSource = {
        resolve: async () => ({ status: "ok", value: current }),
        subscribe: () => () => {},
      };
      const trust = createRuntimeHostTrust({
        source,
        credential: "host-private",
        expected: context,
      })!;
      NodeAssert.equal((await trust.broker.resolve(trust.invocation)).status, "ok");
      NodeAssert.equal((await trust.broker.resolve({})).status, "revoked");
      current = { ...context, [field]: "changed" };
      NodeAssert.equal((await trust.broker.resolve(trust.invocation)).status, "revoked");
      current = context;
      NodeAssert.equal((await trust.broker.resolve(trust.invocation)).status, "revoked");
      trust.close();
    }
  },
);
NodeTest.test("account scope event aborts pending work and clears pinned context", async () => {
  let changed!: (affected: (c: CallerContext) => boolean) => void;
  const source: TrustedCallerSource = {
    resolve: async () => ({ status: "ok", value: context }),
    subscribe: (listener) => {
      changed = listener;
      return () => {};
    },
  };
  const trust = createRuntimeHostTrust({ source, credential: "private", expected: context })!;
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((r) => {
    entered = r;
  });
  const operation = trust.withVerified(async () => {
    NodeAssert.ok(trust.currentContext());
    entered();
    await new Promise<void>((r) => {
      release = r;
    });
    return true;
  });
  await ready;
  NodeAssert.equal(trust.currentContext(), undefined);
  changed((c) => c.identity.principalId === "p");
  NodeAssert.equal(trust.currentContext(), undefined);
  release();
  NodeAssert.equal((await operation).status, "revoked");
  trust.close();
});
NodeTest.test("unverified source is unavailable", async () => {
  const trust = createRuntimeHostTrust({ credential: "private", expected: context })!;
  NodeAssert.equal((await trust.broker.resolve(trust.invocation)).status, "unavailable");
  trust.close();
});

NodeTest.test(
  "scope change while async validation is pending cannot pin stale context",
  async () => {
    let changed!: (affected: (c: CallerContext) => boolean) => void;
    let release!: (value: { status: "ok"; value: CallerContext }) => void;
    const source: TrustedCallerSource = {
      resolve: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      subscribe: (listener) => {
        changed = listener;
        return () => {};
      },
    };
    const trust = createRuntimeHostTrust({ source, credential: "private", expected: context })!;
    const pending = trust.broker.resolve(trust.invocation);
    changed(() => true);
    release({ status: "ok", value: context });
    NodeAssert.equal((await pending).status, "revoked");
    NodeAssert.equal(trust.currentContext(), undefined);
    trust.close();
  },
);

NodeTest.test("async account identity, authority, and workspace mismatches deny", async () => {
  for (const value of [
    { ...context, identity: { ...context.identity, principalId: "other" } },
    { ...context, connection: { ...context.connection, authority: "https://other.example" } },
    { ...context, connection: { ...context.connection, workspaceId: "other" } },
  ]) {
    const source: TrustedCallerSource = {
      resolve: async () => ({ status: "ok", value }),
      subscribe: () => () => {},
    };
    const trust = createRuntimeHostTrust({ source, credential: "private", expected: context })!;
    NodeAssert.notEqual((await trust.broker.resolve(trust.invocation)).status, "ok");
    trust.close();
  }
});

NodeTest.test("invalidation settles hung operation without waiting for its result", async () => {
  let changed!: (affected: (c: CallerContext) => boolean) => void;
  const source: TrustedCallerSource = {
    resolve: async () => ({ status: "ok", value: context }),
    subscribe: (listener) => {
      changed = listener;
      return () => {};
    },
  };
  const trust = createRuntimeHostTrust({ source, credential: "private", expected: context })!;
  trust.broker.subscribe(() => {
    throw new Error("Broken subscriber");
  });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pending = trust.withVerified(() => {
    entered();
    return new Promise<boolean>(() => {});
  });
  await ready;
  changed(() => true);
  NodeAssert.equal((await pending).status, "revoked");
  trust.close();
});

NodeTest.test("closing between caller validation and invocation never starts work", async () => {
  for (let delay = 0; delay < 12; delay++) {
    let trust: ReturnType<typeof createRuntimeHostTrust>;
    let closed = false;
    let enteredAfterClose = false;
    let reads = 0;
    const source: TrustedCallerSource = {
      subscribe: () => () => {},
      resolve: () => {
        if (++reads === 1) {
          let left = delay;
          const close = () => {
            if (left-- > 0) queueMicrotask(close);
            else {
              closed = true;
              trust?.close();
            }
          };
          queueMicrotask(close);
        }
        return Promise.resolve({ status: "ok", value: context });
      },
    };
    trust = createRuntimeHostTrust({ source, credential: "synthetic", expected: context });
    if (!trust) throw new Error("Expected valid host trust");
    await trust.withVerified(async () => {
      enteredAfterClose = closed;
      return true;
    });
    NodeAssert.equal(enteredAfterClose, false, `Started work after close at boundary ${delay}`);
    trust.close();
  }
});

NodeTest.test("closing during final validation cannot report completed work", async () => {
  // Later microtasks can revoke an already settled result; these precede the validation continuation.
  for (let delay = 0; delay < 3; delay++) {
    let trust: ReturnType<typeof createRuntimeHostTrust>;
    let closed = false;
    let reads = 0;
    const source: TrustedCallerSource = {
      subscribe: () => () => {},
      resolve: () => {
        if (++reads === 2) {
          let left = delay;
          const close = () => {
            if (left-- > 0) queueMicrotask(close);
            else {
              closed = true;
              trust?.close();
            }
          };
          queueMicrotask(close);
        }
        return Promise.resolve({ status: "ok", value: context });
      },
    };
    trust = createRuntimeHostTrust({ source, credential: "synthetic", expected: context });
    if (!trust) throw new Error("Expected valid host trust");
    const result = await trust.withVerified(async () => "done");
    if (closed)
      NodeAssert.notEqual(
        result.status,
        "ok",
        `Reported completion after close at boundary ${delay}`,
      );
    trust.close();
  }
});
