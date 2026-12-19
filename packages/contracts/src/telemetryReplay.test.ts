import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { TelemetryTrackInput } from "./telemetry.ts";

const decode = Schema.decodeUnknownExit(TelemetryTrackInput);
const sessionId = "019a0000-0000-7000-8000-00000000000a";

it("accepts the recorder's UUIDv7 session next to its distinct id", () => {
  const exit = decode({
    event: "desktop.app.opened",
    replaySession: { sessionId, distinctId: "install-hash" },
  });
  assert.equal(exit._tag, "Success");
});

it("rejects anything that is not a lowercase UUIDv7, and extra identifiers", () => {
  for (const bad of [
    "0b1c2d3e-0000-4000-8000-00000000000a", // UUIDv4
    sessionId.toUpperCase(),
    ` ${sessionId}`,
    "",
    "session-unavailable",
  ]) {
    const exit = decode({
      event: "desktop.app.opened",
      replaySession: { sessionId: bad, distinctId: "install-hash" },
    });
    assert.equal(exit._tag, "Failure", bad);
  }
  assert.equal(
    decode({ event: "desktop.app.opened", replaySession: { sessionId } })._tag,
    "Failure",
  );
});
