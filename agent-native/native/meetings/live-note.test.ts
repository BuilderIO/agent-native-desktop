import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { readLiveMeetingNote } from "./live-note.ts";

NodeTest.test(
  "live note reads all transcript pages through the bound actions and keeps the latest rows",
  async () => {
    const calls: URL[] = [];
    const result = await readLiveMeetingNote({
      origin: "http://fixture.invalid",
      noteId: "note",
      signal: new AbortController().signal,
      session: {
        async fetch(url: string, init?: RequestInit) {
          const u = new URL(url);
          calls.push(u);
          NodeAssert.equal(init?.credentials, "include");
          NodeAssert.equal(init?.redirect, "error");
          if (u.pathname.endsWith("get-meeting-note"))
            return Response.json({ note: { id: "note", title: "QA test call" } });
          const offset = Number(u.searchParams.get("offset"));
          return Response.json({
            segments: Array.from({ length: offset === 0 ? 500 : 3 }, (_, i) => ({
              id: String(offset + i),
              documentId: "note",
              content: "line " + (offset + i),
              speaker: "Me",
            })),
            hasMore: offset === 0,
            nextOffset: offset === 0 ? 500 : null,
          });
        },
      },
    });
    NodeAssert.equal(result.title, "QA test call");
    NodeAssert.equal(result.segments.length, 8);
    NodeAssert.equal(result.segments.at(-1)?.content, "line 502");
    NodeAssert.equal(result.offset, 495);
    NodeAssert.deepEqual(
      calls.map((u) => u.pathname),
      [
        "/_agent-native/actions/get-meeting-note",
        "/_agent-native/actions/list-transcript-segments",
        "/_agent-native/actions/list-transcript-segments",
      ],
    );
  },
);

NodeTest.test(
  "live note refuses foreign note/segment, broken pagination and failed reads",
  async () => {
    for (const variant of ["foreign-note", "foreign-segment", "pagination", "failure"]) {
      await NodeAssert.rejects(
        readLiveMeetingNote({
          origin: "http://fixture.invalid",
          noteId: "note",
          signal: new AbortController().signal,
          session: {
            async fetch(url: string) {
              if (url.includes("get-meeting-note"))
                return Response.json({
                  note: { id: variant === "foreign-note" ? "other" : "note", title: "QA test" },
                });
              if (variant === "failure") return new Response(null, { status: 503 });
              return Response.json({
                segments: [
                  {
                    id: "s",
                    documentId: variant === "foreign-segment" ? "other" : "note",
                    content: "text",
                    speaker: null,
                  },
                ],
                hasMore: variant === "pagination",
                nextOffset: 0,
              });
            },
          },
        }),
      );
    }
  },
);

NodeTest.test("live note respects aborts before and after an uncooperative response", async () => {
  const abort = new AbortController();
  let calls = 0;
  await NodeAssert.rejects(
    readLiveMeetingNote({
      origin: "http://fixture.invalid",
      noteId: "note",
      signal: abort.signal,
      session: {
        async fetch() {
          calls++;
          abort.abort();
          return Response.json({ note: { id: "note", title: "private" } });
        },
      },
    }),
  );
  NodeAssert.equal(calls, 1);
});

NodeTest.test("a shortened transcript recovers from a previously cached offset", async () => {
  const offsets: string[] = [];
  const result = await readLiveMeetingNote({
    origin: "http://fixture.invalid",
    noteId: "note",
    offset: 495,
    signal: new AbortController().signal,
    session: {
      async fetch(url: string) {
        if (url.includes("get-meeting-note"))
          return Response.json({ note: { id: "note", title: "QA test" } });
        const offset = new URL(url).searchParams.get("offset")!;
        offsets.push(offset);
        return Response.json({
          segments:
            offset === "0" ? [{ documentId: "note", speaker: null, content: "corrected" }] : [],
          hasMore: false,
          nextOffset: null,
        });
      },
    },
  });
  NodeAssert.deepEqual(offsets, ["495", "0"]);
  NodeAssert.equal(result.segments[0]?.content, "corrected");
});
