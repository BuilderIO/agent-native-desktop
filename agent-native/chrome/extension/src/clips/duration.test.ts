import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  startRecordingDuration,
  pauseRecordingDuration,
  resumeRecordingDuration,
  reachedClipDurationLimit,
  parseClipDurationLimitMs,
} from "./recording-duration.ts";

NodeTest.test("paused time is excluded and stopping freezes duration", () => {
  let state = startRecordingDuration(1000);
  state = pauseRecordingDuration(state, 31000);
  state = resumeRecordingDuration(state, 391000);
  state = pauseRecordingDuration(state, 441000);
  NodeAssert.deepEqual(state, { elapsedMs: 80000, activeSinceMs: null });
  NodeAssert.equal(pauseRecordingDuration(state, 500000).elapsedMs, 80000);
});
NodeTest.test("only a positive finite cap limits active time", () => {
  const paused = pauseRecordingDuration(startRecordingDuration(0), 50000);
  const resumed = resumeRecordingDuration(paused, 900000);
  NodeAssert.equal(reachedClipDurationLimit(resumed, 910000, 60000), true);
  NodeAssert.equal(reachedClipDurationLimit(paused, 910000, 60000), false);
  NodeAssert.equal(parseClipDurationLimitMs("60000"), null);
});
