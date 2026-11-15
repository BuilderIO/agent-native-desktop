import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import type { CallerContext, Candidate } from "./adapter.ts";
import { rankTask, executeRecommendation } from "./adapter.ts";
import type { HostPorts, TrustedContextSource } from "./host.ts";
import { ContextNotCurrent, contextKey, createHostBoundaries, rankForCredential } from "./host.ts";
import { snapshot } from "../runtime/core.ts";

// A real O24 context produced by the host runtime's own validator.
function runtimeContext(
  overrides: Partial<{ generation: string; epoch: string }> = {},
): CallerContext {
  return snapshot({
    connection: { authority: "https://example.com", workspaceId: "w", kind: "hosted" },
    identity: {
      authority: "https://example.com",
      workspaceId: "w",
      principalId: "principal-1",
      epoch: overrides.epoch ?? "1",
      revocation: "1",
    },
    environmentId: "env",
    sessionId: "session",
    threadId: "thread",
    runId: "run",
    target: "app",
    generation: overrides.generation ?? "1",
  });
}

const candidate = (id: string, kind: Candidate["kind"] = "tool"): Candidate => ({
  id,
  kind,
  name: id,
  description: id,
  use: { type: "tools/call" },
  callable: true,
  reason: "relevant",
});

class FakeSource implements TrustedContextSource {
  value: CallerContext | undefined;
  constructor(value: CallerContext | undefined) {
    this.value = value;
  }
  set(next: CallerContext | undefined) {
    this.value = next;
  }
  async resolve(): Promise<{ status: "ok"; value: CallerContext } | { status: string }> {
    return this.value ? { status: "ok", value: this.value } : { status: "unauthenticated" };
  }
  subscribe(): () => void {
    return () => {};
  }
}

function ports(): { ports: HostPorts; ranked: string[][]; granted: string[][] } {
  const ranked: string[][] = [];
  const granted: string[][] = [];
  return {
    ranked,
    granted,
    ports: {
      grantedIds: async (_context, candidates) => {
        granted.push(candidates.map((item) => item.id));
        return ["allowed"];
      },
      rank: async (_context, _task, candidates) => {
        ranked.push(candidates.map((item) => item.id));
        return { status: "selected", ids: ["allowed"] };
      },
      bm25: () => ["allowed"],
    },
  };
}

const allowed = candidate("allowed");
const denied = candidate("denied", "app");

NodeTest.test(
  "rankForCredential resolves the bearer then ranks against the full O24 context",
  async () => {
    const source = new FakeSource(runtimeContext());
    const { ports: hostPorts, ranked } = ports();
    const result = await rankForCredential({
      source,
      credential: "bearer",
      task: "find the app",
      candidates: [allowed, denied],
      ports: hostPorts,
    });
    NodeAssert.deepEqual(result, {
      ranking: "jev",
      status: "selected",
      recommendations: [allowed],
    });
    NodeAssert.deepEqual(ranked, [["allowed"]]);
  },
);

NodeTest.test("an abbreviated context is rejected as unavailable and never ranks", async () => {
  // Deliberately missing environment, thread and generation, like the old adapter shape.
  const abbreviated = {
    connection: { authority: "https://example.com", workspaceId: "w", kind: "hosted" },
    identity: {
      authority: "https://example.com",
      workspaceId: "w",
      principalId: "principal-1",
      epoch: "1",
      revocation: "1",
    },
    sessionId: "session",
    runId: "run",
    target: "app",
  } as unknown as CallerContext;
  const source = new FakeSource(abbreviated);
  const { ports: hostPorts, ranked, granted } = ports();
  const result = await rankForCredential({
    source,
    credential: "bearer",
    task: "find the app",
    candidates: [allowed],
    ports: hostPorts,
  });
  NodeAssert.deepEqual(result, { ranking: "bm25", status: "unavailable", recommendations: [] });
  NodeAssert.deepEqual(ranked, []);
  NodeAssert.deepEqual(granted, []);
});

NodeTest.test("an unresolved or forged credential returns typed unavailable", async () => {
  const source = new FakeSource(undefined);
  const { ports: hostPorts, ranked } = ports();
  NodeAssert.deepEqual(
    await rankForCredential({
      source,
      credential: "forged",
      task: "find",
      candidates: [allowed],
      ports: hostPorts,
    }),
    { ranking: "bm25", status: "unavailable", recommendations: [] },
  );
  NodeAssert.deepEqual(ranked, []);
});

NodeTest.test(
  "revocation between grant and rank fails closed, not with stale results",
  async () => {
    const source = new FakeSource(runtimeContext());
    const { ports: hostPorts, ranked } = ports();
    const boundaries = (await import("./host.ts")).createHostBoundaries({
      source,
      credential: "bearer",
      ports: hostPorts,
    });
    source.set(runtimeContext({ generation: "2" }));
    const result = await rankTask(runtimeContext(), "find", [allowed], boundaries);
    NodeAssert.deepEqual(result, { ranking: "bm25", status: "unavailable", recommendations: [] });
    NodeAssert.deepEqual(ranked, []);
  },
);

NodeTest.test(
  "revocation around execution blocks the operation and the second recheck",
  async () => {
    const source = new FakeSource(runtimeContext());
    const { ports: hostPorts } = ports();
    const boundaries = (await import("./host.ts")).createHostBoundaries({
      source,
      credential: "bearer",
      ports: hostPorts,
    });
    let executed = false;
    source.set(runtimeContext({ generation: "2" }));
    await NodeAssert.rejects(
      executeRecommendation(runtimeContext(), allowed, boundaries, async () => {
        executed = true;
      }),
      ContextNotCurrent,
    );
    NodeAssert.equal(executed, false);

    // A context that changes after the operation ran also fails the second recheck.
    source.set(runtimeContext());
    await NodeAssert.rejects(
      executeRecommendation(runtimeContext(), allowed, boundaries, async () => {
        source.set(runtimeContext({ generation: "3" }));
      }),
      ContextNotCurrent,
    );
  },
);

NodeTest.test("contextKey distinguishes every O24 field", () => {
  const base = contextKey(runtimeContext());
  for (const changed of [
    contextKey(runtimeContext({ generation: "2" })),
    contextKey(runtimeContext({ epoch: "2" })),
  ]) {
    NodeAssert.notEqual(base, changed);
  }
});

NodeTest.test(
  "rank revalidates the credential again so a mid-flight switch cannot rank stale grants",
  async () => {
    const source = new FakeSource(runtimeContext());
    const { ports: hostPorts, ranked } = ports();
    const boundaries = createHostBoundaries({ source, credential: "bearer", ports: hostPorts });
    const signal = new AbortController().signal;
    NodeAssert.deepEqual(await boundaries.grantedIds(runtimeContext(), [allowed], signal), [
      "allowed",
    ]);
    // The context is switched after the grant resolved but before ranking runs.
    source.set(runtimeContext({ generation: "2" }));
    await NodeAssert.rejects(
      boundaries.rank(runtimeContext(), "find", [allowed], signal),
      ContextNotCurrent,
    );
    NodeAssert.deepEqual(ranked, []);
  },
);

NodeTest.test("a rejecting trusted source returns typed unavailable and never ranks", async () => {
  const source = new (class extends FakeSource {
    override async resolve(): Promise<{ status: "ok"; value: CallerContext } | { status: string }> {
      throw new Error("trusted source offline");
    }
  })(runtimeContext());
  const { ports: hostPorts, ranked } = ports();
  NodeAssert.deepEqual(
    await rankForCredential({
      source,
      credential: "bearer",
      task: "find the app",
      candidates: [allowed],
      ports: hostPorts,
    }),
    { ranking: "bm25", status: "unavailable", recommendations: [] },
  );
  NodeAssert.deepEqual(ranked, []);
});

NodeTest.test("contextKey distinguishes identity authority and workspace", () => {
  const base = runtimeContext();
  const switchedAuthority = {
    ...base,
    identity: { ...base.identity, authority: "https://other.example" },
  };
  const switchedWorkspace = {
    ...base,
    identity: { ...base.identity, workspaceId: "other-workspace" },
  };
  NodeAssert.notEqual(contextKey(base), contextKey(switchedAuthority));
  NodeAssert.notEqual(contextKey(base), contextKey(switchedWorkspace));
});

NodeTest.test(
  "a switched identity authority fails revalidation even with the same connection",
  async () => {
    const base = runtimeContext();
    const source = new FakeSource(base);
    const { ports: hostPorts, ranked } = ports();
    const boundaries = createHostBoundaries({ source, credential: "bearer", ports: hostPorts });
    const signal = new AbortController().signal;
    await boundaries.grantedIds(base, [allowed], signal);
    source.set({ ...base, identity: { ...base.identity, authority: "https://other.example" } });
    await NodeAssert.rejects(boundaries.rank(base, "find", [allowed], signal), ContextNotCurrent);
    NodeAssert.deepEqual(ranked, []);
  },
);

NodeTest.test("a malformed resolved context fails closed with ContextNotCurrent", async () => {
  const base = runtimeContext();
  const source = new FakeSource(base);
  const { ports: hostPorts } = ports();
  const boundaries = createHostBoundaries({ source, credential: "bearer", ports: hostPorts });
  const signal = new AbortController().signal;
  await boundaries.grantedIds(base, [allowed], signal);
  source.set({ ...base, identity: undefined } as unknown as CallerContext);
  await NodeAssert.rejects(boundaries.rank(base, "find", [allowed], signal), ContextNotCurrent);
});
