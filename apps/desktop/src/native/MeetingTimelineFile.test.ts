import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { meetingTimelineLine } from "@agent-native/native/meeting-desktop-electron";

import { makeMeetingTimelineFile } from "./MeetingTimelineFile.ts";

describe("makeMeetingTimelineFile", () => {
  it.effect("writes only timeline lines to meetings.timeline.ndjson in the logs directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const logDir = path.join(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "meeting-timeline-test-" }),
        "logs",
      );
      const write = yield* makeMeetingTimelineFile(logDir);

      yield* write(meetingTimelineLine("call.detected", { call: '["native","zoom",null]' }));
      yield* write("meetings: main window focused");
      yield* write(meetingTimelineLine("offer.suppressed", { reason: "cooldown" }));

      const lines = (yield* fileSystem.readFileString(
        path.join(logDir, "meetings.timeline.ndjson"),
      ))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      assert.deepEqual(
        lines.map(({ event, call, reason }) => ({ event, call, reason })),
        [
          { event: "call.detected", call: '["native","zoom",null]', reason: undefined },
          { event: "offer.suppressed", call: undefined, reason: "cooldown" },
        ],
      );
      assert.isNumber(lines[0]!.at);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
