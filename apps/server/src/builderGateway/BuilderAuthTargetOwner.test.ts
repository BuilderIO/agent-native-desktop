import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBuilderAuthTargetOwner } from "./BuilderAuthTargetOwner.ts";
NodeTest.test("failed close remains owned and disconnect can retry the exact target", async () => {
  const calls: string[] = [];
  let success = false;
  const targets = createBuilderAuthTargetOwner({
    release: async (id) => {
      calls.push(id);
      return { status: success ? "closed" : "cleanup-failed" };
    },
  });
  targets.adopt("own-target", {});
  NodeAssert.equal(await targets.release(), "cleanup-failed");
  NodeAssert.deepEqual(targets.targets(), ["own-target"]);
  success = true;
  NodeAssert.equal(await targets.release(), "closed");
  NodeAssert.deepEqual(targets.targets(), []);
  NodeAssert.deepEqual(calls, ["own-target", "own-target"]);
});
NodeTest.test(
  "new connect stops with a fixed cleanup error while prior target is unconfirmed",
  async () => {
    const targets = createBuilderAuthTargetOwner({
      release: async () => ({ status: "cleanup-failed" }),
    });
    targets.adopt("own-target", {});
    let starts = 0;
    await NodeAssert.rejects(
      (async () => {
        await targets.requireClean();
        starts++;
      })(),
      { message: "QA_BACKGROUND_AUTH_CLEANUP_FAILED" },
    );
    NodeAssert.equal(starts, 0);
    NodeAssert.deepEqual(targets.targets(), ["own-target"]);
  },
);
NodeTest.test("late old sign-in cleanup cannot close a newer sign-in target", async () => {
  const calls: string[] = [];
  const targets = createBuilderAuthTargetOwner({
    release: async (id) => {
      calls.push(id);
      return { status: "closed" };
    },
  });
  const old = {},
    current = {};
  targets.adopt("new-target", current);
  NodeAssert.equal(await targets.release(old), "none");
  NodeAssert.deepEqual(calls, []);
  NodeAssert.deepEqual(targets.targets(), ["new-target"]);
});
NodeTest.test("concurrent cleanup shares one close and preserves its failure", async () => {
  let finish!: () => void;
  let closes = 0;
  const targets = createBuilderAuthTargetOwner({
    release: async () => {
      closes++;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { status: "cleanup-failed" };
    },
  });
  targets.adopt("own-target", {});
  const first = targets.release(),
    second = targets.release();
  await Promise.resolve();
  finish();
  NodeAssert.deepEqual(await Promise.all([first, second]), ["cleanup-failed", "cleanup-failed"]);
  NodeAssert.equal(closes, 1);
  NodeAssert.deepEqual(targets.targets(), ["own-target"]);
});

NodeTest.test("a throwing release stays retryable and never exposes its cause", async () => {
  let calls = 0;
  const targets = createBuilderAuthTargetOwner({
    release: async () => {
      calls++;
      if (calls === 1) throw new Error("private-cause");
      return { status: "closed" };
    },
  });
  targets.adopt("own-target", {});
  await NodeAssert.rejects(targets.requireClean(), {
    message: "QA_BACKGROUND_AUTH_CLEANUP_FAILED",
  });
  NodeAssert.deepEqual(targets.targets(), ["own-target"]);
  await targets.requireClean();
  NodeAssert.deepEqual(targets.targets(), []);
  NodeAssert.equal(calls, 2);
});
