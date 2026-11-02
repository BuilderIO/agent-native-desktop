import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  rankTask,
  executeRecommendation,
  type Boundaries,
  type Candidate,
  type CallerContext,
} from "./adapter.ts";

const context: CallerContext = {
  connection: { authority: "https://example.com", workspaceId: "a", kind: "hosted" },
  identity: {
    authority: "https://example.com",
    workspaceId: "a",
    principalId: "p",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "e",
  sessionId: "s",
  threadId: "t",
  runId: "r",
  target: "t",
  generation: "g",
};
const candidate = (id: string, kind: Candidate["kind"] = "tool"): Candidate => ({
  id,
  kind,
  name: id,
  description: id,
  use: { type: "tools/call" },
  callable: true,
  reason: "relevant",
});
const allowed = candidate("allowed");
const denied = candidate("denied", "app");
function fake(): Boundaries {
  return {
    grantedIds: async () => ["allowed"],
    rank: async () => ({ status: "selected", ids: ["allowed"] }),
    bm25: () => ["allowed"],
    executeAuthorized: async (_ctx, _candidate, operation) => operation(),
  };
}

NodeTest.test("only granted candidates reach the ranker and forged IDs cannot escape", async () => {
  const boundaries = fake();
  boundaries.grantedIds = async () => ["allowed", "forged"];
  boundaries.rank = async (_ctx, _task, input) => {
    NodeAssert.deepEqual(
      input.map((item) => item.id),
      ["allowed"],
    );
    return { status: "selected", ids: ["denied", "forged", "allowed", "allowed"] };
  };
  const result = await rankTask(context, "find", [allowed, denied], boundaries);
  NodeAssert.equal(result.ranking, "jev");
  NodeAssert.deepEqual(result.recommendations, [allowed]);
});

NodeTest.test("degraded results use only granted BM25 candidates and preserve status", async () => {
  for (const status of ["unavailable", "failed", "timed_out"] as const) {
    const boundaries = fake();
    boundaries.rank = async () => ({ status, ids: ["denied"] });
    boundaries.bm25 = () => ["denied", "allowed"];
    const result = await rankTask(context, "find", [allowed, denied], boundaries);
    NodeAssert.deepEqual(result, { ranking: "bm25", status, recommendations: [allowed] });
  }
});

NodeTest.test("missing context and failed grants never reach ranking or fallback", async () => {
  const boundaries = fake();
  boundaries.rank = async () => {
    throw new Error("must not rank");
  };
  boundaries.bm25 = () => {
    throw new Error("must not fall back");
  };
  NodeAssert.deepEqual((await rankTask(null, "find", [allowed], boundaries)).recommendations, []);
  boundaries.grantedIds = async () => {
    throw new Error("denied");
  };
  NodeAssert.deepEqual(await rankTask(context, "find", [allowed], boundaries), {
    ranking: "bm25",
    status: "unavailable",
    recommendations: [],
  });
});

NodeTest.test("duplicate IDs fail closed and no-match stays a ranked empty result", async () => {
  const boundaries = fake();
  NodeAssert.equal(
    (await rankTask(context, "find", [allowed, denied, allowed], boundaries)).status,
    "failed",
  );
  boundaries.rank = async () => ({ status: "no-match", ids: [] });
  NodeAssert.deepEqual(await rankTask(context, "find", [allowed], boundaries), {
    ranking: "jev",
    status: "no-match",
    recommendations: [],
  });
});

NodeTest.test(
  "execution invokes current grant check and denies revoked or wrong-workspace access",
  async () => {
    const boundaries = fake();
    let active = true;
    let called = false;
    boundaries.executeAuthorized = async (ctx, item, operation) => {
      if (!active || ctx.connection.workspaceId !== "a" || item.id !== "allowed")
        throw new Error("denied");
      return operation();
    };
    const result = await rankTask(context, "find", [allowed], boundaries);
    active = false;
    await NodeAssert.rejects(
      executeRecommendation(context, result.recommendations[0]!, boundaries, async () => {
        called = true;
      }),
      /denied/,
    );
    active = true;
    await NodeAssert.rejects(
      executeRecommendation(
        {
          ...context,
          connection: { ...context.connection, workspaceId: "b" },
          identity: { ...context.identity, workspaceId: "b" },
        },
        allowed,
        boundaries,
        async () => {
          called = true;
        },
      ),
      /denied/,
    );
    NodeAssert.equal(called, false);
  },
);

NodeTest.test("thrown ranker failure falls back without leaking denied candidates", async () => {
  const boundaries = fake();
  boundaries.rank = async () => {
    throw new Error("failure");
  };
  NodeAssert.deepEqual(await rankTask(context, "find", [allowed, denied], boundaries), {
    ranking: "bm25",
    status: "failed",
    recommendations: [allowed],
  });
});

NodeTest.test("an abbreviated caller context is rejected before grant or rank", async () => {
  const boundaries = fake();
  boundaries.grantedIds = async () => {
    throw new Error("must not grant");
  };
  boundaries.rank = async () => {
    throw new Error("must not rank");
  };
  const abbreviated = {
    authority: "https://example.com",
    workspace: "a",
    accountEpoch: "1",
    session: "s",
    run: "r",
    target: "t",
    revocation: "1",
  } as unknown as CallerContext;
  NodeAssert.deepEqual(await rankTask(abbreviated, "find", [allowed], boundaries), {
    ranking: "bm25",
    status: "unavailable",
    recommendations: [],
  });
});

NodeTest.test("a stalled ranker is aborted and degrades to the granted baseline", async () => {
  const boundaries = fake();
  let aborted = false;
  boundaries.rank = async (_ctx, _task, _candidates, signal) =>
    new Promise((_resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
        },
        { once: true },
      );
    });
  NodeAssert.deepEqual(await rankTask(context, "find", [allowed, denied], boundaries), {
    ranking: "bm25",
    status: "timed_out",
    recommendations: [allowed],
  });
  NodeAssert.equal(aborted, true);
});
