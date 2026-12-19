import { assert, describe, it } from "@effect/vitest";

import { replaySessionOptions } from "./replaySessionOptions.ts";

const replaySession = {
  sessionId: "019a0000-0000-7000-8000-00000000000a",
  distinctId: "install-hash",
};

describe("replaySessionOptions", () => {
  it("passes the recorder's session from the Desktop renderer", () => {
    assert.deepEqual(replaySessionOptions("desktop", { replaySession }), { replaySession });
  });

  it("drops it for web, mobile and clients that do not say what they are", () => {
    for (const surface of ["web", "mobile", "cli", "", undefined]) {
      assert.isUndefined(replaySessionOptions(surface, { replaySession }));
    }
  });

  it("passes nothing when the renderer sent no session", () => {
    assert.isUndefined(replaySessionOptions("desktop", {}));
  });
});
