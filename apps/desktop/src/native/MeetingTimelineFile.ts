import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { MEETING_TIMELINE_PREFIX } from "@agent-native/native/meeting-desktop-electron";

import { makeRotatingLogFileWriter } from "../app/DesktopObservability.ts";

/** Keeps the meeting timeline lines from the meeting log; a packaged app persists no stdout. */
export const makeMeetingTimelineFile = Effect.fn("makeMeetingTimelineFile")(function* (
  logDir: string,
) {
  const path = yield* Path.Path;
  const writer = yield* makeRotatingLogFileWriter({
    filePath: path.join(logDir, "meetings.timeline.ndjson"),
  });
  return (line: string): Effect.Effect<void> =>
    line.startsWith(MEETING_TIMELINE_PREFIX)
      ? writer.writeText(`${line.slice(MEETING_TIMELINE_PREFIX.length)}\n`)
      : Effect.void;
});
