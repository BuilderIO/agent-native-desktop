// @effect-diagnostics nodeBuiltinImport:off -- Pure host dispatcher with injected fakes; no Electron.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { parseBuilderCliAuthMint } from "../../../server/src/builderGateway/backgroundAuthRoute.ts";
import type { BuilderAuthLaunchClassification } from "./BuilderAuthBackground.ts";
import {
  createBuilderAuthHostRoute,
  type BrokerCloseResult,
  type BrokerOpenResult,
  type BuilderAuthTargetBroker,
} from "./BuilderAuthHostRoute.ts";

const CALLBACK = "http://127.0.0.1:43210/builder/callback/abcDEF_123-xyz";
const cliAuthUrl = () => {
  const callback = new URL(CALLBACK);
  const url = new URL("/cli-auth", "https://builder.io");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("host", "agent-native-browser");
  url.searchParams.set("client_id", "Agent-Native Browser");
  url.searchParams.set("redirect_url", callback.href);
  url.searchParams.set("preview_url", callback.origin);
  url.searchParams.set("cli", "true");
  url.searchParams.set("framework", "agent-native");
  return url.href;
};
const MINT = Object.freeze({ authUrl: cliAuthUrl(), callbackUrl: CALLBACK });

const LEASE_ID = "lease_owner_gen_0001";

const qa: BuilderAuthLaunchClassification = Object.freeze({ kind: "qa-background" });

const fakeBroker = (
  overrides: Partial<{
    open: (url: string, signal: AbortSignal) => Promise<BrokerOpenResult>;
    close: (targetId: string, signal: AbortSignal) => Promise<BrokerCloseResult>;
    settleCleanup: () => Promise<readonly string[]>;
    dispose: () => Promise<void>;
  }> = {},
) => {
  const opened: string[] = [];
  const closed: string[] = [];
  const calls = { open: 0, close: 0, settleCleanup: 0, dispose: 0 };
  const broker: BuilderAuthTargetBroker = {
    async leaseCheck(leaseId) {
      return { status: "owned", leaseId };
    },
    async open(url, signal) {
      calls.open += 1;
      opened.push(url);
      return overrides.open
        ? overrides.open(url, signal)
        : { status: "opened", targetId: "target-1" };
    },
    async close(targetId, signal) {
      calls.close += 1;
      closed.push(targetId);
      return overrides.close ? overrides.close(targetId, signal) : { status: "closed" };
    },
    ...(overrides.settleCleanup
      ? {
          settleCleanup: async () => {
            calls.settleCleanup += 1;
            return overrides.settleCleanup!();
          },
        }
      : {}),
    ...(overrides.dispose
      ? {
          dispose: async () => {
            calls.dispose += 1;
            return overrides.dispose!();
          },
        }
      : {}),
  };
  return { broker, opened, closed, calls };
};

const route = (
  broker: BuilderAuthTargetBroker | undefined,
  options: {
    classify?: () => BuilderAuthLaunchClassification;
    lease?: () => Promise<boolean>;
    signal?: AbortSignal;
  } = {},
) =>
  createBuilderAuthHostRoute({
    classify: options.classify ?? (() => qa),
    validateMint: parseBuilderCliAuthMint,
    leaseId: LEASE_ID,
    broker:
      broker === undefined
        ? undefined
        : {
            ...broker,
            async leaseCheck(leaseId, signal) {
              if (options.lease && !(await options.lease())) return { status: "refused" };
              return broker.leaseCheck(leaseId, signal);
            },
          },
  });

NodeTest.test(
  "an unverified launch is refused before the parser, lease and broker run",
  async () => {
    for (const classification of [
      { kind: "product" },
      { kind: "refused", reason: "not_isolated" },
    ] as const) {
      const { broker, calls } = fakeBroker();
      const host = route(broker, { classify: () => classification });
      NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
        status: "refused",
      });
      // Even a forged mint cannot make an unverified launch reach the broker.
      NodeAssert.deepEqual(
        await host.route(
          { authUrl: "https://example.test/", callbackUrl: CALLBACK },
          new AbortController().signal,
        ),
        { status: "refused" },
      );
      NodeAssert.deepEqual(calls, { open: 0, close: 0, settleCleanup: 0, dispose: 0 });
      NodeAssert.deepEqual(host.ownedTargets(), []);
    }
  },
);

NodeTest.test("no inherited broker means unavailable, never another opener", async () => {
  const host = route(undefined);
  NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
    status: "unavailable",
  });
});

NodeTest.test("a forged or drifted mint is invalid and never opens", async () => {
  const forged: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["foreign origin", "https://builder.example.test/cli-auth", CALLBACK],
    ["foreign path", cliAuthUrl().replace("/cli-auth", "/cli-auth/x"), CALLBACK],
    ["extra field", `${cliAuthUrl()}&extra=1`, CALLBACK],
    ["another run's callback", cliAuthUrl(), "http://127.0.0.1:43211/builder/callback/other"],
    ["fragment", `${cliAuthUrl()}#x`, CALLBACK],
    ["non-string", 7, CALLBACK],
  ];
  for (const [name, authUrl, callbackUrl] of forged) {
    const { broker, calls } = fakeBroker();
    const host = route(broker);
    NodeAssert.deepEqual(
      await host.route({ authUrl, callbackUrl }, new AbortController().signal),
      {
        status: "invalid",
      },
      name,
    );
    NodeAssert.equal(calls.open, 0, name);
    NodeAssert.deepEqual(host.ownedTargets(), [], name);
  }
});

NodeTest.test("a lease the process does not own refuses before any target opens", async () => {
  const { broker, calls } = fakeBroker();
  for (const lease of [
    async () => false,
    async () => {
      throw new Error("moved");
    },
  ]) {
    const host = route(broker, { lease });
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "refused",
    });
  }
  NodeAssert.equal(calls.open, 0);
});

NodeTest.test(
  "a lease that moves after the open closes the exact target and keeps it owned on failure",
  async () => {
    // Clean close: refused, nothing left owned.
    {
      const { broker, closed } = fakeBroker();
      let checks = 0;
      const host = route(broker, { lease: async () => (checks += 1) === 1 });
      NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
        status: "refused",
      });
      NodeAssert.deepEqual(closed, ["target-1"]);
      NodeAssert.deepEqual(host.ownedTargets(), []);
    }
    // Failed close: explicit cleanup failure, still owned so dispose can retry.
    {
      const { broker, closed } = fakeBroker({ close: async () => ({ status: "unavailable" }) });
      let checks = 0;
      const host = route(broker, { lease: async () => (checks += 1) === 1 });
      NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
        status: "cleanup-failed",
        targetId: "target-1",
      });
      NodeAssert.deepEqual(closed, ["target-1"]);
      NodeAssert.deepEqual(host.ownedTargets(), ["target-1"]);
    }
  },
);

NodeTest.test(
  "only an exact opened target id is accepted; anything else owns nothing",
  async () => {
    const answers: ReadonlyArray<readonly [string, BrokerOpenResult]> = [
      ["refused", { status: "refused" }],
      ["unavailable", { status: "unavailable" }],
      ["invalid", { status: "invalid" }],
      ["no id", { status: "opened" } as BrokerOpenResult],
      ["a path id", { status: "opened", targetId: "a/b" } as BrokerOpenResult],
    ];
    for (const [name, answer] of answers) {
      const { broker, calls } = fakeBroker({ open: async () => answer });
      const host = route(broker);
      const ack = await host.route(MINT, new AbortController().signal);
      NodeAssert.equal(ack.status === "opened", false, name);
      NodeAssert.equal(calls.close, 0, name);
      NodeAssert.deepEqual(host.ownedTargets(), [], name);
    }
  },
);

NodeTest.test("a broker that throws is unavailable and owns nothing", async () => {
  const { broker } = fakeBroker({
    open: async () => {
      throw new Error("EPIPE");
    },
  });
  const host = route(broker);
  NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
    status: "unavailable",
  });
  NodeAssert.deepEqual(host.ownedTargets(), []);
});

NodeTest.test(
  "exactly one target per successful route call; a concurrent call refuses",
  async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { broker, calls } = fakeBroker({
      open: async () => {
        await gate;
        return { status: "opened", targetId: "target-1" };
      },
    });
    const host = route(broker);
    const first = host.route(MINT, new AbortController().signal);
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "refused",
    });
    release?.();
    NodeAssert.deepEqual(await first, { status: "opened", targetId: "target-1" });
    NodeAssert.equal(calls.open, 1);
    NodeAssert.deepEqual(host.ownedTargets(), ["target-1"]);
    // A later, non-concurrent call opens the next target normally.
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "opened",
      targetId: "target-1",
    });
  },
);

NodeTest.test("an aborted signal never opens", async () => {
  const { broker, calls } = fakeBroker();
  const host = route(broker);
  const controller = new AbortController();
  controller.abort();
  NodeAssert.deepEqual(await host.route(MINT, controller.signal), { status: "unavailable" });
  NodeAssert.equal(calls.open, 0);
});

NodeTest.test(
  "release closes exactly the owned target, is idempotent and refuses foreign ids",
  async () => {
    const { broker, closed } = fakeBroker();
    const host = route(broker);
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "opened",
      targetId: "target-1",
    });
    NodeAssert.deepEqual(await host.release("target-1", new AbortController().signal), {
      status: "closed",
    });
    // Idempotent for a target this route closed; not a claim about anyone else's target.
    NodeAssert.deepEqual(await host.release("target-1", new AbortController().signal), {
      status: "closed",
    });
    NodeAssert.deepEqual(await host.release("target-2", new AbortController().signal), {
      status: "invalid",
    });
    NodeAssert.deepEqual(closed, ["target-1"]);
    NodeAssert.deepEqual(host.ownedTargets(), []);
  },
);

NodeTest.test("a failed release stays an explicit failure and keeps the target owned", async () => {
  const { broker, closed } = fakeBroker({ close: async () => ({ status: "cleanup-failed" }) });
  const host = route(broker);
  await host.route(MINT, new AbortController().signal);
  NodeAssert.deepEqual(await host.release("target-1", new AbortController().signal), {
    status: "cleanup-failed",
    targetId: "target-1",
  });
  NodeAssert.deepEqual(host.ownedTargets(), ["target-1"]);
  // A malformed registration is not "closed" either.
  NodeAssert.deepEqual(await host.release("not/a/target", new AbortController().signal), {
    status: "invalid",
  });
  NodeAssert.deepEqual(closed, ["target-1"]);
});

NodeTest.test("dispose closes every owned target, reports failures and is idempotent", async () => {
  let next = 0;
  const { broker, closed, calls } = fakeBroker({
    open: async () => {
      next += 1;
      return { status: "opened", targetId: next === 1 ? "target-a" : "target-b" };
    },
    close: async (targetId) =>
      targetId === "target-b" ? { status: "unavailable" } : { status: "closed" },
    settleCleanup: async () => ["orphan-1"],
    dispose: async () => undefined,
  });
  const host = route(broker);
  // Two sequential route calls own two targets; the fake launcher issues a distinct id for each.
  NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
    status: "opened",
    targetId: "target-a",
  });
  NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
    status: "opened",
    targetId: "target-b",
  });
  const disposal = await host.dispose();
  NodeAssert.deepEqual(disposal.failed, ["target-b", "orphan-1"]);
  NodeAssert.deepEqual(closed, ["target-a", "target-b"]);
  NodeAssert.equal(calls.settleCleanup, 1);
  NodeAssert.equal(calls.dispose, 1);
  NodeAssert.deepEqual(host.ownedTargets(), ["target-b"]);
  // Repeated disposal preserves unacknowledged failures without re-closing.
  NodeAssert.deepEqual(await host.dispose(), { failed: ["target-b", "orphan-1"] });
  host.consumeCleanupFailures(["target-b", "orphan-1"]);
  NodeAssert.deepEqual(await host.dispose(), { failed: [] });
  NodeAssert.equal(closed.length, 2);
});

NodeTest.test("route after dispose is unavailable", async () => {
  const { broker, calls } = fakeBroker();
  const host = route(broker);
  await host.dispose();
  NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
    status: "unavailable",
  });
  NodeAssert.equal(calls.open, 0);
});

NodeTest.test(
  "dispose survives a throwing broker cleanup report and still reports what it owns",
  async () => {
    const { broker } = fakeBroker({
      settleCleanup: async () => {
        throw new Error("descriptor gone");
      },
    });
    const host = route(broker);
    await host.route(MINT, new AbortController().signal);
    const disposal = await host.dispose();
    NodeAssert.deepEqual(disposal.failed, ["unconfirmed-broker-cleanup"]);
    // The owned target closed, but an unreadable broker report leaves an unknown obligation.
    NodeAssert.deepEqual(host.ownedTargets(), []);
  },
);

NodeTest.test("no route or release acknowledgement carries the URL or callback", async () => {
  const { broker } = fakeBroker();
  const host = route(broker);
  const opened = await host.route(MINT, new AbortController().signal);
  const released = await host.release("target-1", new AbortController().signal);
  for (const ack of [opened, released]) {
    const text = JSON.stringify(ack);
    NodeAssert.equal(text.includes("builder.io"), false);
    NodeAssert.equal(text.includes("127.0.0.1"), false);
    NodeAssert.equal(text.includes("callback"), false);
  }
});

NodeTest.test(
  "abort after opening revokes the result and independently closes its exact target",
  async () => {
    const controller = new AbortController();
    const f = fakeBroker({
      open: async () => {
        controller.abort();
        return { status: "opened", targetId: "cancelled-target" };
      },
    });
    const host = route(f.broker);
    const ack = await host.route(MINT, controller.signal);
    NodeAssert.notEqual(ack.status, "opened");
    NodeAssert.deepEqual(f.closed, ["cancelled-target"]);
    NodeAssert.deepEqual(host.ownedTargets(), []);
  },
);
NodeTest.test(
  "dispose waits for an in-flight open and closes a late target before finishing",
  async () => {
    let release!: (value: BrokerOpenResult) => void;
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const f = fakeBroker({
      open: async () => {
        entered();
        return await new Promise<BrokerOpenResult>((resolve) => {
          release = resolve;
        });
      },
    });
    const host = route(f.broker);
    const pending = host.route(MINT, new AbortController().signal);
    await ready;
    const disposal = host.dispose();
    release({ status: "opened", targetId: "late-target" });
    NodeAssert.notEqual((await pending).status, "opened");
    NodeAssert.deepEqual((await disposal).failed, []);
    NodeAssert.deepEqual(f.closed, ["late-target"]);
    NodeAssert.deepEqual(host.ownedTargets(), []);
  },
);

NodeTest.test("a missing or mismatched immutable lease is refused before opening", async () => {
  for (const leaseId of [undefined, "lease_owner_gen_9999"]) {
    const { broker, calls } = fakeBroker();
    const host = createBuilderAuthHostRoute({
      classify: () => qa,
      validateMint: parseBuilderCliAuthMint,
      leaseId,
      broker: {
        ...broker,
        async leaseCheck() {
          return { status: "owned", leaseId: LEASE_ID };
        },
      },
    });
    NodeAssert.deepEqual(await host.route(MINT, new AbortController().signal), {
      status: "refused",
    });
    NodeAssert.equal(calls.open, 0);
    NodeAssert.deepEqual(host.ownedTargets(), []);
  }
});
