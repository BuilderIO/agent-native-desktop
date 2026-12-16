import { assert, it } from "@effect/vitest";

import { createUpdateProof, reportRequest } from "./UpdateProof.ts";

it("records native readiness and correlates concurrent pauses without exposing payloads", () => {
  const native = new (process.getBuiltinModule("node:events").EventEmitter)();
  assert.isUndefined(reportRequest("POST"));
  const proof = createUpdateProof(native, () => 601);

  try {
    const { updates } = proof;
    assert.deepEqual(updates.events(), []);
    native.emit("update-downloaded", {}, "private release notes");
    const first = reportRequest("PUT")!;
    const second = reportRequest("PUT")!;
    second("refused", 200);
    first("timeout");
    const events = updates.events();
    assert.deepEqual(
      events.map(({ ms, ...event }) => {
        assert.isAtLeast(ms, 0);
        return event;
      }),
      [
        { event: "ready", sequence: 1, nativeEvent: "update-downloaded" },
        { event: "pause-request", sequence: 2, id: 1, method: "PUT", idleSeconds: 601 },
        { event: "pause-request", sequence: 3, id: 2, method: "PUT", idleSeconds: 601 },
        { event: "pause-response", sequence: 4, id: 2, outcome: "refused", status: 200 },
        { event: "pause-response", sequence: 5, id: 1, outcome: "timeout", status: null },
      ],
    );
    events.pop();
    assert.lengthOf(updates.events(), 5);
    for (let i = 0; i < 70; i++) reportRequest("POST")!("acquired", 200);
    assert.lengthOf(updates.events(), 128);
    assert.equal(updates.events()[0]?.sequence, 18);
  } finally {
    proof.dispose();
  }
  assert.isUndefined(reportRequest("POST"));
  assert.equal(native.listenerCount("update-downloaded"), 0);
});
