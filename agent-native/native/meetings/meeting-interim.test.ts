import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MeetingChunkRecording } from "./meeting-chunk-recording.ts";
import { MeetingInterim } from "./meeting-interim.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";

const rate = 16000;
const context = {
  app: { id: "meetings" },
  scope: "account",
  baseUrl: "https://notes.example.invalid/meeting-notes",
};
const identity = { documentId: "note", clientRecordingId: "capture" };
const base = { ...identity, directory: "", baseUrl: context.baseUrl };

function wav(...seconds: number[]): Buffer {
  const bytes = Buffer.alloc(44 + seconds.length * rate * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (const [index, value] of seconds.entries())
    bytes.subarray(44 + index * rate * 2, 44 + (index + 1) * rate * 2).fill(value);
  return bytes;
}

async function fixture(t: NodeTest.TestContext) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-interim-"));
  t.after(() => NodeFSP.rm(directory, { recursive: true, force: true }));
  return { ...base, directory };
}

function form(url: string, init: RequestInit) {
  NodeAssert.equal(url, context.baseUrl + "/api/meeting-recording-interim");
  NodeAssert.equal(init.method, "POST");
  NodeAssert.equal(init.credentials, "include");
  NodeAssert.equal(init.redirect, "error");
  NodeAssert.equal(new Headers(init.headers).get("X-Agent-Native-CSRF"), "1");
  NodeAssert.ok(init.body instanceof FormData);
  const file = init.body.get("file");
  NodeAssert.ok(file instanceof File);
  NodeAssert.equal(file.type, "audio/wav");
  return { data: init.body, file };
}

NodeTest.test(
  "cuts a one-second first WAV, then three-second WAVs, from a growing checkpoint and across chunk rolls",
  async (t) => {
    const options = await fixture(t);
    const checkpoint = NodePath.join(options.directory, "microphone-0.part");
    const events: MeetingTranscriptEvent[] = [];
    const audio: Buffer[] = [];
    const interim = new MeetingInterim({
      ...options,
      tracks: ["microphone"],
      startOffsetMs: (seq) => (seq === 0 ? 0 : 10000),
      isCurrent: () => true,
      emit: (event) => events.push(event),
      report: NodeAssert.fail,
      fetch: async (url, init) => {
        const { data, file } = form(url, init);
        NodeAssert.deepEqual([...data.keys()].sort(), [
          "clientRecordingId",
          "documentId",
          "file",
          "track",
        ]);
        NodeAssert.equal(data.get("documentId"), identity.documentId);
        NodeAssert.equal(data.get("clientRecordingId"), identity.clientRecordingId);
        NodeAssert.equal(data.get("track"), "microphone");
        audio.push(Buffer.from(await file.arrayBuffer()));
        return Response.json({ text: "window " + audio.length });
      },
    });
    await NodeFSP.writeFile(checkpoint, wav(1, 2));
    await interim.poll();
    await interim.poll();
    NodeAssert.equal(audio.length, 1);

    const growing = wav(1, 2, 3, 4, 5, 6, 7);
    await NodeFSP.appendFile(checkpoint, growing.subarray(wav(1, 2).length));
    await interim.poll();
    NodeAssert.equal(audio.length, 1, "samples beyond the flushed data length are not eligible");
    const writer = await NodeFSP.open(checkpoint, "r+");
    try {
      await writer.write(growing.subarray(40, 44), 0, 4, 40);
    } finally {
      await writer.close();
    }
    await interim.poll();
    await interim.poll();
    await NodeFSP.rename(checkpoint, NodePath.join(options.directory, "microphone-0-112000.wav"));
    await NodeFSP.writeFile(NodePath.join(options.directory, "microphone-1.part"), wav(8, 9, 10));
    await interim.poll();
    await interim.poll();
    NodeAssert.deepEqual(audio, [wav(1), wav(2, 3, 4), wav(5, 6, 7), wav(8, 9, 10)]);
    NodeAssert.deepEqual(
      events.map((event) => event.kind === "interim" && [event.seq, event.startMs, event.text]),
      [
        [0, 0, "window 1"],
        [0, 1000, "window 2"],
        [0, 4000, "window 3"],
        [1, 10000, "window 4"],
      ],
    );
  },
);

NodeTest.test("Keep releases held preview audio on both tracks exactly once", async (t) => {
  const options = await fixture(t);
  const tracks = ["microphone", "system"] as const;
  const sent = new Map<string, Buffer[]>();
  const events: MeetingTranscriptEvent[] = [];
  let held = false;
  const interim = new MeetingInterim({
    ...options,
    tracks: [...tracks],
    startOffsetMs: () => 0,
    isCurrent: () => true,
    previewAllowed: () => !held,
    emit: (event) => events.push(event),
    report: NodeAssert.fail,
    fetch: async (url, init) => {
      const { data, file } = form(url, init);
      const track = String(data.get("track"));
      const audio = sent.get(track) ?? [];
      audio.push(Buffer.from(await file.arrayBuffer()));
      sent.set(track, audio);
      return Response.json({ text: `${track} ${audio.length}` });
    },
  });
  for (const track of tracks)
    await NodeFSP.writeFile(NodePath.join(options.directory, `${track}-0.part`), wav(1));
  await interim.poll();
  held = true;
  for (const track of tracks)
    await NodeFSP.writeFile(NodePath.join(options.directory, `${track}-0.part`), wav(1, 2, 2, 2));
  await interim.poll();
  NodeAssert.equal(events.length, 2);
  for (const track of tracks) NodeAssert.deepEqual(sent.get(track), [wav(1)]);
  held = false;
  await interim.poll();
  await interim.poll();
  NodeAssert.equal(events.length, 4);
  for (const track of tracks) NodeAssert.deepEqual(sent.get(track), [wav(1), wav(2, 2, 2)]);
  interim.close();
});

NodeTest.test("starts preview when a legacy server rejects language at begin", async (t) => {
  const options = await fixture(t);
  const begins: unknown[] = [];
  const events: MeetingTranscriptEvent[] = [];
  const errors: unknown[] = [];
  const interim = new MeetingInterim({
    ...options,
    transcriptionLanguage: "multi",
    tracks: ["microphone"],
    startOffsetMs: () => 0,
    isCurrent: () => true,
    emit: (event) => events.push(event),
    report: (error) => errors.push(error),
    fetch: async (url, init) => {
      if (url.endsWith("/begin-meeting-recording")) {
        const body = JSON.parse(String(init.body));
        begins.push(body);
        return "transcriptionLanguage" in body
          ? Response.json({ error: "Invalid action parameters" }, { status: 400 })
          : Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      }
      form(url, init);
      return Response.json({ text: "legacy preview" });
    },
  });
  t.after(() => interim.close());
  await NodeFSP.writeFile(NodePath.join(options.directory, "microphone-0.part"), wav(1));
  interim.start(123);
  await interim.poll();
  NodeAssert.deepEqual(begins, [
    { ...identity, captureStartedAtUnixMs: 123, transcriptionLanguage: "multi" },
    { ...identity, captureStartedAtUnixMs: 123 },
  ]);
  NodeAssert.deepEqual(errors, []);
  NodeAssert.deepEqual(events, [
    {
      ...identity,
      kind: "interim",
      track: "microphone",
      seq: 0,
      startMs: 0,
      text: "legacy preview",
    },
  ]);
});

NodeTest.test("does not register again when begin returns an unrelated bad request", async (t) => {
  const options = await fixture(t);
  const begins: unknown[] = [];
  const errors: unknown[] = [];
  const interim = new MeetingInterim({
    ...options,
    transcriptionLanguage: "multi",
    tracks: ["microphone"],
    startOffsetMs: () => 0,
    isCurrent: () => true,
    emit: NodeAssert.fail,
    report: (error) => errors.push(error),
    fetch: async (url, init) => {
      NodeAssert.ok(url.endsWith("/begin-meeting-recording"));
      begins.push(JSON.parse(String(init.body)));
      return Response.json(
        { error: "Invalid meeting", errorCode: "invalid_meeting" },
        { status: 400 },
      );
    },
  });
  t.after(() => interim.close());
  interim.start(123);
  await interim.poll();
  NodeAssert.deepEqual(begins, [
    { ...identity, captureStartedAtUnixMs: 123, transcriptionLanguage: "multi" },
  ]);
  NodeAssert.match(String(errors[0]), /Preview registration failed \(400\)/);
});

for (const status of [404, 409, 502]) {
  NodeTest.test(`HTTP ${status} disables only the affected track`, async (t) => {
    const options = await fixture(t);
    await Promise.all(
      ["microphone", "system"].map((track) =>
        NodeFSP.writeFile(
          NodePath.join(options.directory, track + "-0.part"),
          wav(1, 2, 3, 4, 5, 6),
        ),
      ),
    );
    const events: MeetingTranscriptEvent[] = [];
    const reports: unknown[] = [];
    let systemRequests = 0;
    const interim = new MeetingInterim({
      ...options,
      tracks: ["microphone", "system"],
      startOffsetMs: () => 0,
      isCurrent: () => true,
      emit: (event) => events.push(event),
      report: (error) => reports.push(error),
      fetch: async (url, init) => {
        const { data } = form(url, init);
        if (data.get("track") === "microphone") return new Response(null, { status });
        systemRequests++;
        return Response.json({ text: "system speech" });
      },
    });
    await interim.poll();
    await interim.poll();
    await interim.poll();
    NodeAssert.equal(reports.length, 1);
    NodeAssert.equal(systemRequests, 2);
    NodeAssert.deepEqual(
      events.map((event) => event.track),
      ["system", "system"],
    );
  });
}

NodeTest.test(
  "serializes each track independently and suppresses a result superseded by its final",
  async (t) => {
    const options = await fixture(t);
    await NodeFSP.writeFile(NodePath.join(options.directory, "microphone-0.part"), wav(1, 2, 3));
    const entered = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const events: MeetingTranscriptEvent[] = [];
    let microphoneRequests = 0;
    const interim = new MeetingInterim({
      ...options,
      tracks: ["microphone", "system"],
      startOffsetMs: () => 0,
      isCurrent: () => true,
      emit: (event) => events.push(event),
      report: NodeAssert.fail,
      fetch: async (url, init) => {
        const { data } = form(url, init);
        if (data.get("track") === "system") return Response.json({ text: "other track" });
        microphoneRequests++;
        entered.resolve();
        return response.promise;
      },
    });
    const first = interim.poll();
    await entered.promise;
    await NodeFSP.writeFile(NodePath.join(options.directory, "system-0.part"), wav(4, 5, 6));
    await interim.poll();
    const segments = [{ startMs: 100, text: "saved" }];
    interim.final("microphone", 0, segments);
    response.resolve(Response.json({ text: "stale preview" }));
    await first;
    await interim.poll();
    NodeAssert.equal(microphoneRequests, 1);
    NodeAssert.deepEqual(events, [
      { ...identity, kind: "interim", track: "system", seq: 0, startMs: 0, text: "other track" },
      { ...identity, kind: "final", track: "microphone", seq: 0, segments },
    ]);
  },
);

for (const reason of ["stop", "close", "identity change"] as const) {
  NodeTest.test(`${reason} drops a delayed preview and prevents further requests`, async (t) => {
    const options = await fixture(t);
    await NodeFSP.writeFile(
      NodePath.join(options.directory, "microphone-0.part"),
      wav(1, 2, 3, 4, 5, 6),
    );
    const entered = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<Response>();
    const events: MeetingTranscriptEvent[] = [];
    let requests = 0;
    let current = true;
    const interim = new MeetingInterim({
      ...options,
      tracks: ["microphone"],
      startOffsetMs: () => 0,
      isCurrent: () => current,
      emit: (event) => events.push(event),
      report: NodeAssert.fail,
      fetch: async (_url, init) => {
        NodeAssert.ok(init.signal);
        requests++;
        entered.resolve(init.signal);
        return response.promise;
      },
    });
    const work = interim.poll();
    const signal = await entered.promise;
    if (reason === "stop") interim.stop();
    else if (reason === "close") interim.close();
    else current = false;
    if (reason !== "identity change") NodeAssert.equal(signal.aborted, true);
    response.resolve(Response.json({ text: "too late" }));
    await work;
    await interim.poll();
    if (reason === "identity change") NodeAssert.equal(signal.aborted, true);
    interim.final("microphone", 0, [{ startMs: 0, text: "saved" }]);
    NodeAssert.equal(requests, 1);
    NodeAssert.deepEqual(
      events.map((event) => event.kind),
      reason === "stop" ? ["final"] : [],
    );
  });
}

NodeTest.test(
  "capture uploads and emits saved text while a bound preview is still in flight",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const { directory } = await fixture(t);
    const events: MeetingTranscriptEvent[] = [];
    const entered = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<Response>();
    let recordingId = "";
    let begun = false;
    let uploaded = false;
    let storeDir = "";
    const capture = new MeetingChunkRecording(
      {
        async call(_app, _capability, method, params) {
          if (method === "start") {
            recordingId = String(params.recordingId);
            storeDir = NodePath.join(
              directory,
              "capture-recordings",
              NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
              recordingId,
            );
            await NodeFSP.writeFile(NodePath.join(storeDir, "microphone-0.part"), wav(1, 2, 3));
          } else {
            await NodeFSP.rename(
              NodePath.join(storeDir, "microphone-0.part"),
              NodePath.join(storeDir, "microphone-0-48000.wav"),
            );
          }
          return { status: "ok", captureStartedAtUnixMs: 123 };
        },
      },
      () => context,
      async () => NodeAssert.fail("requests must use the bound session"),
      directory,
      NodeAssert.fail,
      async () => {},
      async () => ({
        valid: true,
        assertValid: () => {},
        async fetch(url, init) {
          if (url.endsWith("/begin-meeting-recording")) {
            NodeAssert.equal(
              url,
              context.baseUrl + "/_agent-native/actions/begin-meeting-recording",
            );
            NodeAssert.deepEqual(JSON.parse(String(init.body)), {
              documentId: identity.documentId,
              clientRecordingId: recordingId,
              captureStartedAtUnixMs: 123,
              transcriptionLanguage: "en",
            });
            begun = true;
            return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
          }
          if (url.endsWith("/api/meeting-recording-interim")) {
            NodeAssert.ok(begun);
            NodeAssert.ok(init.signal);
            NodeAssert.equal(form(url, init).data.get("clientRecordingId"), recordingId);
            entered.resolve(init.signal);
            return response.promise;
          }
          if (url.endsWith("/api/meeting-recording")) {
            uploaded = true;
            return Response.json({ finalSegments: [{ startMs: 100, text: "saved speech" }] });
          }
          NodeAssert.ok(url.endsWith("/finish-meeting-recording"));
          return Response.json({ status: "completed" });
        },
      }),
      { systemAudio: false },
      () => {},
      { onTranscript: (event) => events.push(event) },
    );
    try {
      await capture.start(identity.documentId);
      t.mock.timers.tick(1000);
      const signal = await entered.promise;
      await capture.stop();
      NodeAssert.equal(signal.aborted, true);
      NodeAssert.equal(uploaded, true);
      NodeAssert.deepEqual(events, [
        {
          kind: "final",
          documentId: identity.documentId,
          clientRecordingId: recordingId,
          track: "microphone",
          seq: 0,
          segments: [{ startMs: 100, text: "saved speech" }],
        },
      ]);
    } finally {
      response.resolve(Response.json({ text: "delayed" }));
      await capture.suspend();
    }
  },
);

NodeTest.test(
  "discard aborts registration and retains only same-owner server cleanup",
  async (t) => {
    const { directory } = await fixture(t);
    const entered = Promise.withResolvers<AbortSignal>();
    const registration = Promise.withResolvers<Response>();
    const events: MeetingTranscriptEvent[] = [];
    const discarded: unknown[] = [];
    let scope = context.scope;
    let storeDir = "";
    const capture = new MeetingChunkRecording(
      {
        async call(_app, _capability, method, params) {
          if (method === "start") {
            storeDir = NodePath.join(
              directory,
              "capture-recordings",
              NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
              String(params.recordingId),
            );
            await NodeFSP.writeFile(NodePath.join(storeDir, "microphone-0.part"), wav(1, 2, 3));
          }
          return { status: "ok" };
        },
      },
      () => ({ ...context, scope }),
      async () => NodeAssert.fail("requests must use the bound session"),
      directory,
      NodeAssert.fail,
      async () => {},
      async () => ({
        valid: true,
        assertValid: () => {},
        async fetch(url, init) {
          if (url.endsWith("/begin-meeting-recording")) {
            NodeAssert.ok(init.signal);
            entered.resolve(init.signal);
            return registration.promise;
          }
          NodeAssert.equal(
            url,
            context.baseUrl + "/_agent-native/actions/discard-meeting-recording",
          );
          discarded.push(JSON.parse(String(init.body)));
          return Response.json({ discarded: true });
        },
      }),
      { systemAudio: false },
      () => {},
      { onTranscript: (event) => events.push(event) },
    );
    try {
      await capture.start(identity.documentId);
      const signal = await entered.promise;
      scope = "replacement";
      await capture.discard();
      NodeAssert.equal(signal.aborted, true);
      NodeAssert.deepEqual(await NodeFSP.readdir(storeDir), ["manifest.json"]);

      registration.resolve(
        Response.json({ recording: { status: "processing", captureStoppedAt: null } }),
      );
      await capture.recover();
      NodeAssert.deepEqual(discarded, []);
      scope = context.scope;
      await capture.recover();
      NodeAssert.deepEqual(discarded, [
        { documentId: identity.documentId, clientRecordingId: NodePath.basename(storeDir) },
      ]);
      await NodeAssert.rejects(NodeFSP.stat(storeDir), { code: "ENOENT" });
      NodeAssert.deepEqual(events, []);
    } finally {
      registration.resolve(new Response(null, { status: 503 }));
      await capture.suspend();
    }
  },
);
