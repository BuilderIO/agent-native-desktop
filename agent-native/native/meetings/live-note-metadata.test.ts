import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { readLiveMeetingNote } from "./live-note.ts";

function readWith(metadata: Record<string, unknown>) {
  return readLiveMeetingNote({
    origin: "https://fixture.invalid",
    noteId: "qa-note",
    signal: new AbortController().signal,
    session: {
      async fetch(url: string) {
        if (url.includes("get-meeting-note"))
          return Response.json({ note: { id: "qa-note", title: "QA test" } });
        return Response.json({
          segments: [{ documentId: "qa-note", speaker: null, content: "Words", ...metadata }],
          hasMore: false,
          nextOffset: null,
        });
      },
    },
  });
}
NodeTest.test(
  "live transcript preserves source and relative sample position without inferring wall time",
  async () => {
    for (const source of ["system", "microphone"] as const) {
      const result = await readWith({ source, startMs: 0 });
      NodeAssert.deepEqual(result.segments[0], {
        speaker: source === "microphone" ? "You" : null,
        content: "Words",
        source,
        startMs: 0,
      });
      NodeAssert.equal("startedAt" in result.segments[0]!, false);
    }
  },
);
NodeTest.test(
  "live transcript preserves explicit unknown timing and keeps legacy rows unknown",
  async () => {
    const unknown = await readWith({ source: null, startMs: null });
    NodeAssert.deepEqual(unknown.segments[0], {
      speaker: null,
      content: "Words",
      source: null,
      startMs: null,
    });
    const legacy = await readWith({});
    NodeAssert.deepEqual(legacy.segments[0], { speaker: null, content: "Words" });
  },
);
NodeTest.test(
  "live transcript rejects malformed source and relative sample positions",
  async () => {
    for (const metadata of [
      { source: "other" },
      { source: 23 },
      { startMs: -1 },
      { startMs: 1.5 },
      { startMs: "0" },
      { startMs: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      await NodeAssert.rejects(readWith(metadata), /Invalid live transcript segment/);
    }
  },
);
