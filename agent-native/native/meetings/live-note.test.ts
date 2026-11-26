import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  readLiveMeetingNote,
  readMeetingRecordingStatus,
  RecordingTimingUnavailableError,
} from "./live-note.ts";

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

NodeTest.test(
  "recording timing is queried only for a bound recording and validates its identity",
  async () => {
    const calls: URL[] = [];
    const result = await readLiveMeetingNote({
      origin: "http://fixture.invalid/meeting-notes-2",
      noteId: "note",
      recordingId: "recording-1",
      signal: new AbortController().signal,
      session: {
        async fetch(url: string) {
          const parsed = new URL(url);
          calls.push(parsed);
          if (parsed.pathname.endsWith("get-meeting-note"))
            return Response.json({ note: { id: "note", title: "Call" } });
          if (parsed.pathname.endsWith("list-transcript-segments"))
            return Response.json({ segments: [], hasMore: false, nextOffset: null });
          NodeAssert.equal(
            parsed.pathname,
            "/meeting-notes-2/_agent-native/actions/get-recording-transcript-timing",
          );
          NodeAssert.equal(parsed.searchParams.get("documentId"), "note");
          NodeAssert.equal(parsed.searchParams.get("clientRecordingId"), "recording-1");
          return Response.json({
            clientRecordingId: "recording-1",
            captureStartedAtUnixMs: 1_700_000_000_000,
            firstSystemStartMs: 250,
            firstSystemTranscriptAtUnixMs: 1_700_000_000_250,
            basis: "native-capture-start-acknowledged",
          });
        },
      },
    });
    NodeAssert.deepEqual(result.recordingTiming, {
      clientRecordingId: "recording-1",
      captureStartedAtUnixMs: 1_700_000_000_000,
      firstSystemStartMs: 250,
      firstSystemTranscriptAtUnixMs: 1_700_000_000_250,
      basis: "native-capture-start-acknowledged",
    });
    NodeAssert.equal(
      calls.filter((url) => url.pathname.endsWith("get-recording-transcript-timing")).length,
      1,
    );
  },
);

NodeTest.test(
  "legacy live-note readers do not query timing, and an old server yields explicit unknown timing",
  async () => {
    let timingCalls = 0;
    const session = {
      async fetch(url: string) {
        const parsed = new URL(url);
        if (parsed.pathname.endsWith("get-meeting-note"))
          return Response.json({ note: { id: "note", title: "Call" } });
        if (parsed.pathname.endsWith("list-transcript-segments"))
          return Response.json({ segments: [], hasMore: false, nextOffset: null });
        timingCalls++;
        return new Response(null, { status: 404 });
      },
    };
    const base = {
      origin: "http://fixture.invalid",
      noteId: "note",
      signal: new AbortController().signal,
      session,
    };
    const legacy = await readLiveMeetingNote(base);
    NodeAssert.equal(legacy.recordingTiming, undefined);
    const timed = await readLiveMeetingNote({ ...base, recordingId: "recording-1" });
    NodeAssert.equal(timingCalls, 1);
    NodeAssert.deepEqual(timed.recordingTiming, {
      clientRecordingId: "recording-1",
      captureStartedAtUnixMs: null,
      firstSystemStartMs: null,
      firstSystemTranscriptAtUnixMs: null,
      basis: "unknown",
    });
    await NodeAssert.rejects(
      readLiveMeetingNote({
        ...base,
        recordingId: "recording-1",
        session: {
          async fetch(url: string) {
            const pathname = new URL(url).pathname;
            if (pathname.endsWith("get-meeting-note"))
              return Response.json({ note: { id: "note", title: "Call" } });
            if (pathname.endsWith("list-transcript-segments"))
              return Response.json({ segments: [], hasMore: false, nextOffset: null });
            return new Response(null, { status: 403 });
          },
        },
      }),
      /timing access denied/i,
    );
  },
);

NodeTest.test(
  "recording timing rejects foreign IDs and inconsistent clock arithmetic",
  async () => {
    for (const timing of [
      {
        clientRecordingId: "another-recording",
        captureStartedAtUnixMs: 1_700_000_000_000,
        firstSystemStartMs: null,
        firstSystemTranscriptAtUnixMs: null,
        basis: "native-capture-start-acknowledged",
      },
      {
        clientRecordingId: "recording-1",
        captureStartedAtUnixMs: 1_700_000_000_000,
        firstSystemStartMs: 250,
        firstSystemTranscriptAtUnixMs: 1_700_000_000_251,
        basis: "native-capture-start-acknowledged",
      },
      {
        clientRecordingId: "recording-1",
        captureStartedAtUnixMs: 1_700_000_000_000,
        firstSystemStartMs: 250,
        firstSystemTranscriptAtUnixMs: null,
        basis: "native-capture-start-acknowledged",
      },
    ]) {
      await NodeAssert.rejects(
        readLiveMeetingNote({
          origin: "http://fixture.invalid",
          noteId: "note",
          recordingId: "recording-1",
          signal: new AbortController().signal,
          session: {
            async fetch(url: string) {
              const pathname = new URL(url).pathname;
              if (pathname.endsWith("get-meeting-note"))
                return Response.json({ note: { id: "note", title: "Call" } });
              if (pathname.endsWith("list-transcript-segments"))
                return Response.json({ segments: [], hasMore: false, nextOffset: null });
              return Response.json(timing);
            },
          },
        }),
        /timing/i,
      );
    }
  },
);

NodeTest.test("overflowed acknowledged timing permits only a null absolute timestamp", async () => {
  const read = (firstSystemTranscriptAtUnixMs: number | null) =>
    readLiveMeetingNote({
      origin: "http://fixture.invalid",
      noteId: "note",
      recordingId: "recording-1",
      signal: new AbortController().signal,
      session: {
        async fetch(url: string) {
          const pathname = new URL(url).pathname;
          if (pathname.endsWith("get-meeting-note"))
            return Response.json({ note: { id: "note", title: "Call" } });
          if (pathname.endsWith("list-transcript-segments"))
            return Response.json({ segments: [], hasMore: false, nextOffset: null });
          return Response.json({
            clientRecordingId: "recording-1",
            captureStartedAtUnixMs: Number.MAX_SAFE_INTEGER,
            firstSystemStartMs: 1,
            firstSystemTranscriptAtUnixMs,
            basis: "native-capture-start-acknowledged",
          });
        },
      },
    });
  const result = await read(null);
  NodeAssert.equal(result.recordingTiming?.firstSystemTranscriptAtUnixMs, null);
  await NodeAssert.rejects(read(Number.MAX_SAFE_INTEGER), /overflow/i);
});

NodeTest.test("timing timeout is supplemental while owner abort remains an abort", async () => {
  const candidate: unknown[] = [];
  const timeoutController = new AbortController();
  await NodeAssert.rejects(
    readLiveMeetingNote({
      origin: "http://fixture.invalid",
      noteId: "note",
      recordingId: "recording-1",
      signal: timeoutController.signal,
      onTranscriptReady: (note) => candidate.push(note),
      session: {
        async fetch(url: string) {
          const pathname = new URL(url).pathname;
          if (pathname.endsWith("get-meeting-note"))
            return Response.json({ note: { id: "note", title: "Call" } });
          if (pathname.endsWith("list-transcript-segments"))
            return Response.json({
              segments: [{ documentId: "note", speaker: null, content: "Validated" }],
              hasMore: false,
              nextOffset: null,
            });
          timeoutController.abort(new DOMException("Recording timing timed out", "TimeoutError"));
          return Response.json({});
        },
      },
    }),
    (error) => error instanceof RecordingTimingUnavailableError,
  );
  NodeAssert.equal(
    (candidate[0] as { segments?: { content: string }[] })?.segments?.[0]?.content,
    "Validated",
  );

  const owner = new AbortController();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<Response>();
  const ownerCandidate: unknown[] = [];
  const pending = readLiveMeetingNote({
    origin: "http://fixture.invalid",
    noteId: "note",
    recordingId: "recording-1",
    signal: owner.signal,
    onTranscriptReady: (note) => ownerCandidate.push(note),
    session: {
      async fetch(url: string) {
        const pathname = new URL(url).pathname;
        if (pathname.endsWith("get-meeting-note"))
          return Response.json({ note: { id: "note", title: "Call" } });
        if (pathname.endsWith("list-transcript-segments"))
          return Response.json({
            segments: [{ documentId: "note", speaker: null, content: "Owner scoped" }],
            hasMore: false,
            nextOffset: null,
          });
        entered.resolve();
        return release.promise;
      },
    },
  });
  await entered.promise;
  owner.abort();
  release.resolve(Response.json({}));
  await NodeAssert.rejects(
    pending,
    (error) => error instanceof Error && error.name === "AbortError",
  );
  NodeAssert.equal(
    (ownerCandidate[0] as { segments?: { content: string }[] })?.segments?.[0]?.content,
    "Owner scoped",
  );
});

NodeTest.test("uses the legacy note stop marker when the scoped action is missing", async () => {
  const calls: string[] = [];
  const reasons: string[] = [];
  const options = {
    origin: "https://example.invalid",
    noteId: "note",
    recordingId: "legacy-recording",
    signal: new AbortController().signal,
    session: {
      async fetch(url: string) {
        const action = new URL(url).pathname.split("/").at(-1)!;
        calls.push(action);
        if (action === "get-meeting-recording-status") return new Response(null, { status: 404 });
        return Response.json({
          note: { id: "note", title: "Call" },
          recordingActive: false,
          transcriptionPending: true,
        });
      },
    },
  };
  const status = await readMeetingRecordingStatus(options);
  NodeAssert.equal(status, "legacy");
  const missingRoute = await readMeetingRecordingStatus({
    ...options,
    session: {
      async fetch(url) {
        return Response.json(
          { error: "Cannot find any route matching " + new URL(url).pathname },
          { status: 404 },
        );
      },
    },
  });
  NodeAssert.equal(missingRoute, "legacy");
  const result = await readLiveMeetingNote({
    ...options,
    onStopRequested: async (reason) => {
      reasons.push(reason);
      return true;
    },
  });
  NodeAssert.deepEqual(reasons, ["recording_stopped"]);
  NodeAssert.deepEqual(calls, ["get-meeting-recording-status", "get-meeting-note"]);
  NodeAssert.equal(result, undefined);
});
