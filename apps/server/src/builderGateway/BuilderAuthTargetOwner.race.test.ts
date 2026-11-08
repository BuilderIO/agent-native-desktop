import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createBuilderAuthTargetOwner } from "./BuilderAuthTargetOwner.ts";
NodeTest.test(
  "requireClean cannot certify an adoption that appeared while snapshot close awaited",
  async () => {
    let finish!: () => void;
    const targets = createBuilderAuthTargetOwner({
      release: async () => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { status: "closed" };
      },
    });
    targets.adopt("old-target", {});
    const clean = targets.requireClean();
    await Promise.resolve();
    targets.adopt("new-target", {});
    finish();
    await NodeAssert.rejects(clean, { message: "QA_BACKGROUND_AUTH_CLEANUP_FAILED" });
    NodeAssert.deepEqual(targets.targets(), ["new-target"]);
  },
);
NodeTest.test("old close completion cannot erase a newer same-id adoption", async () => {
  let finish!: () => void;
  const targets = createBuilderAuthTargetOwner({
    release: async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { status: "closed" };
    },
  });
  targets.adopt("own-target", {});
  const release = targets.release();
  await Promise.resolve();
  targets.adopt("own-target", {});
  finish();
  NodeAssert.equal(await release, "cleanup-failed");
  NodeAssert.deepEqual(targets.targets(), ["own-target"]);
});
