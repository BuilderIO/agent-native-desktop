import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MeetingInterim } from "./meeting-interim.ts";
import {
  createLocalSpeechPool,
  MeetingLocalTrack,
  MeetingPcmTailer,
  type LocalSpeechHandlers,
  type OpenLocalSpeech,
} from "./meeting-local-stream.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";

const identity = { documentId: "note", clientRecordingId: "capture" };
const baseUrl = "https://notes.example.invalid/meeting-notes";
const frame = 5120;

/** A capture WAV whose header declares `declared` bytes; sample i holds `value(i)`. */
function wav(bytes: number, declared = bytes, value = (index: number) => index % 1000) {
  const file = Buffer.alloc(44 + bytes);
  file.write("RIFF");
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(16000, 24);
  file.writeUInt32LE(32000, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(declared, 40);
  for (let index = 0; index < bytes / 2; index++) file.writeInt16LE(value(index), 44 + index * 2);
  return file;
}

async function directory(t: NodeTest.TestContext) {
  const path = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-local-"));
  t.after(() => NodeFSP.rm(path, { recursive: true, force: true }));
  return path;
}

function fakeSpeech(results: ("socket" | "unavailable")[]) {
  const sockets: {
    handlers: LocalSpeechHandlers;
    sent: unknown[];
    /** Resolves once this many samples have been sent. */
    samples(count: number): Promise<void>;
    closed: boolean;
  }[] = [];
  const open: OpenLocalSpeech = async (handlers) => {
    if (results.shift() === "unavailable") return undefined;
    let sent = 0;
    let waiting: { count: number; resolve(): void } | undefined;
    const socket = {
      handlers,
      sent: [] as unknown[],
      samples: (count: number) =>
        new Promise<void>((resolve) => {
          if (sent >= count) resolve();
          else waiting = { count, resolve };
        }),
      closed: false,
    };
    sockets.push(socket);
    return {
      send: (data) => {
        socket.sent.push(typeof data === "string" ? JSON.parse(data) : data);
        if (typeof data !== "string") sent += data.length;
        if (waiting && sent >= waiting.count) waiting.resolve();
      },
      close: () => {
        socket.closed = true;
      },
    };
  };
  return { open, sockets };
}

NodeTest.test(
  "reads whole frames up to the flushed length and never advances on a short header",
  async (t) => {
    const path = await directory(t);
    const part = NodePath.join(path, "microphone-0.part");
    await NodeFSP.writeFile(part, wav(frame * 3).subarray(0, 20));
    const tailer = new MeetingPcmTailer(path, "microphone");
    NodeAssert.equal(await tailer.read(), undefined);
    NodeAssert.deepEqual(tailer.position(), { seq: 0, offset: 0 });

    await NodeFSP.writeFile(
      part,
      wav(frame * 3, frame * 2 + 100, (index) => (index === 0 ? 16384 : index === 1 ? -32768 : 0)),
    );
    const read = await tailer.read();
    NodeAssert.ok(read?.kind === "audio");
    NodeAssert.equal(read.offset, 0);
    NodeAssert.equal(read.pcm.length, frame);
    NodeAssert.deepEqual([read.pcm[0], read.pcm[1]], [0.5, -1]);
    tailer.consume(read);
    NodeAssert.equal(await tailer.read(), undefined, "a partial frame waits for more audio");
    NodeAssert.deepEqual(tailer.position(), { seq: 0, offset: frame * 2 });
    await tailer.close();
  },
);

NodeTest.test(
  "flushes each chunk's short tail and follows rename, rollover and unlink after upload",
  async (t) => {
    const path = await directory(t);
    const tailer = new MeetingPcmTailer(path, "system");
    const reads: unknown[] = [];
    const drain = async () => {
      for (let read = await tailer.read(); read; read = await tailer.read()) {
        reads.push(
          read.kind === "audio"
            ? [read.seq, read.offset, read.pcm.length]
            : { kind: read.kind, seq: read.seq },
        );
        tailer.consume(read);
      }
    };
    await NodeFSP.writeFile(NodePath.join(path, "system-0.part"), wav(frame + 1000));
    await drain();
    const next = NodePath.join(path, "system-1.part");
    await NodeFSP.writeFile(next, wav(frame * 2 + 600, frame));
    await drain();
    NodeAssert.equal(reads.length, 1, "a .part is unfinished even after the next chunk appears");
    await NodeFSP.rename(
      NodePath.join(path, "system-0.part"),
      NodePath.join(path, `system-0-${(frame + 1000) / 2}.wav`),
    );
    await drain();
    await NodeFSP.writeFile(next, wav(frame * 2 + 600));
    await NodeFSP.rm(next);
    await NodeFSP.writeFile(NodePath.join(path, "system-2.part"), wav(frame));
    await drain();
    NodeAssert.deepEqual(reads, [
      [0, 0, frame / 2],
      [0, frame, 500],
      { kind: "end", seq: 0 },
      [1, 0, frame / 2],
      [1, frame, (frame + 600) / 2],
      { kind: "end", seq: 1 },
      [2, 0, frame / 2],
    ]);
    await tailer.close();
  },
);

NodeTest.test(
  "maps engine updates to the chunk they cover and segments at each chunk boundary",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const path = await directory(t);
    const events: MeetingTranscriptEvent[] = [];
    const speech = fakeSpeech(["socket"]);
    const track = new MeetingLocalTrack({
      ...identity,
      directory: path,
      track: "microphone",
      startOffsetMs: (seq) => seq * 10000,
      isCurrent: () => true,
      emit: (event) => events.push(event),
      onEnd: NodeAssert.fail,
    });
    t.after(() => track.close());
    await NodeFSP.writeFile(NodePath.join(path, "microphone-0.part"), wav(frame));
    NodeAssert.equal(await track.start(speech.open), true);
    const socket = speech.sockets[0]!;
    socket.handlers.open();
    socket.handlers.message(JSON.stringify({ type: "ready" }));
    await track.tick();
    socket.handlers.message(
      JSON.stringify({ type: "update", revision: 1, text: { committed: "", tentative: "hel" } }),
    );
    await NodeFSP.rename(
      NodePath.join(path, "microphone-0.part"),
      NodePath.join(path, `microphone-0-${frame / 2}.wav`),
    );
    await NodeFSP.writeFile(NodePath.join(path, "microphone-1.part"), wav(frame));
    await track.tick();
    socket.handlers.message(JSON.stringify({ type: "update", revision: 2, text: null }));
    socket.handlers.message(JSON.stringify({ type: "segment", text: "Hello." }));
    socket.handlers.message(
      JSON.stringify({ type: "update", revision: 3, text: { committed: "Hi", tentative: "" } }),
    );

    NodeAssert.deepEqual(
      socket.sent.map((item) => (item instanceof Float32Array ? item.length : item)),
      [
        { type: "start", options: (socket.sent[0] as { options: unknown }).options },
        frame / 2,
        { type: "segment" },
        frame / 2,
      ],
    );
    NodeAssert.deepEqual(
      events.map((event) =>
        event.kind === "local"
          ? [event.seq, event.revision, event.startMs, event.committed, event.tentative]
          : event,
      ),
      [
        [0, 1, 160, "", "hel"],
        [0, 2, 160, "Hello.", ""],
        [1, 3, 10160, "Hi", ""],
      ],
    );
  },
);

NodeTest.test(
  "covers a track with cloud preview until its on-device text arrives, then resumes cloud where it failed",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const path = await directory(t);
    const microphone = NodePath.join(path, "microphone-0.part");
    await NodeFSP.writeFile(microphone, wav(96000));
    await NodeFSP.writeFile(NodePath.join(path, "system-0.part"), wav(96000));
    const speech = fakeSpeech(["socket", "unavailable"]);
    const cloud: string[] = [];
    const events: MeetingTranscriptEvent[] = [];
    const reports: unknown[] = [];
    const interim = new MeetingInterim({
      ...identity,
      directory: path,
      baseUrl,
      transcriptionLanguage: "en",
      tracks: ["microphone", "system"],
      startOffsetMs: () => 0,
      isCurrent: () => true,
      emit: (event) => events.push(event),
      report: (error) => reports.push(error),
      openLocalSpeech: speech.open,
      fetch: async (url, init) => {
        if (url.endsWith("/begin-meeting-recording"))
          return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
        const track = (init.body as FormData).get("track") as string;
        cloud.push(track);
        return Response.json({ text: track + " cloud" });
      },
    });
    t.after(() => interim.close());
    interim.start(undefined);
    await interim.poll();
    NodeAssert.deepEqual(
      cloud.toSorted(),
      ["microphone", "system"],
      "a loading model leaves cloud covering the track",
    );

    const socket = speech.sockets[0]!;
    socket.handlers.open();
    NodeAssert.equal(
      (socket.sent[0] as { options: { speechLanguage: string } }).options.speechLanguage,
      "en",
    );
    socket.handlers.message(JSON.stringify({ type: "ready" }));
    await socket.samples((frame * 18) / 2);
    socket.handlers.message(
      JSON.stringify({ type: "update", revision: 1, text: { committed: "hi", tentative: "" } }),
    );
    await NodeFSP.writeFile(microphone, wav(96000 * 2));
    cloud.length = 0;
    await interim.poll();
    NodeAssert.deepEqual(cloud, [], "on-device text takes the track off cloud");
    socket.handlers.message(JSON.stringify({ type: "error", message: "worker crashed" }));
    NodeAssert.equal(socket.closed, true);
    NodeAssert.match(String(reports[0]), /worker crashed/);

    await NodeFSP.writeFile(microphone, wav(96000 * 4));
    cloud.length = 0;
    await interim.poll();
    NodeAssert.deepEqual(cloud, ["microphone"]);
    const [first, resumed] = events.flatMap((event) =>
      event.kind === "interim" && event.track === "microphone" ? [event.startMs] : [],
    );
    NodeAssert.equal(first, 0);
    NodeAssert.ok(resumed! >= 2880, "cloud resumes after what either path already covered");
  },
);

NodeTest.test("a held on-device window stays unread until Keep", async (t) => {
  const path = await directory(t);
  const part = NodePath.join(path, "microphone-0.part");
  const speech = fakeSpeech(["socket"]);
  const events: MeetingTranscriptEvent[] = [];
  let held = false;
  const track = new MeetingLocalTrack({
    ...identity,
    directory: path,
    track: "microphone",
    startOffsetMs: () => 0,
    isCurrent: () => true,
    previewAllowed: () => !held,
    emit: (event) => events.push(event),
    onEnd: NodeAssert.fail,
  });
  try {
    await NodeFSP.writeFile(part, wav(frame));
    await track.start(speech.open);
    const socket = speech.sockets[0]!;
    socket.handlers.message(JSON.stringify({ type: "ready" }));
    await track.tick();
    const update = JSON.stringify({ type: "update", text: { committed: "text", tentative: "" } });
    socket.handlers.message(update);
    await NodeFSP.writeFile(part, wav(frame * 2));
    const inFlight = track.tick();
    held = true;
    await inFlight;
    await track.tick();
    NodeAssert.equal(socket.sent.length, 1);
    held = false;
    await track.tick();
    socket.handlers.message(update);
    NodeAssert.equal(socket.sent.length, 2);
    NodeAssert.deepEqual(
      events.map((event) => event.kind === "local" && event.startMs),
      [160, 320],
    );
  } finally {
    track.close();
  }
});

NodeTest.test("Keep replays a local frame when the hold begins before it is sent", async (t) => {
  // Keep the polling interval from reading frame two before onRead simulates ownership loss.
  t.mock.timers.enable({ apis: ["setInterval"] });
  const path = await directory(t);
  const speech = fakeSpeech(["socket"]);
  const read = MeetingPcmTailer.prototype.read;
  let held = false;
  let current = true;
  let onRead = () => {
    held = true;
  };
  const tail = t.mock.method(
    MeetingPcmTailer.prototype,
    "read",
    async function (this: MeetingPcmTailer) {
      const result = await read.call(this);
      if (result?.kind === "audio") onRead();
      return result;
    },
  );
  const track = new MeetingLocalTrack({
    ...identity,
    directory: path,
    track: "microphone",
    startOffsetMs: () => 0,
    isCurrent: () => current,
    previewAllowed: () => !held,
    emit: () => {},
    onEnd: NodeAssert.fail,
  });
  try {
    await NodeFSP.writeFile(NodePath.join(path, "microphone-0.part"), wav(frame));
    await track.start(speech.open);
    const socket = speech.sockets[0]!;
    socket.handlers.message(JSON.stringify({ type: "ready" }));
    await track.tick();
    NodeAssert.equal(socket.sent.length, 0);
    onRead = () => {};
    held = false;
    await track.tick();
    NodeAssert.equal(socket.sent.length, 1);
    await NodeFSP.writeFile(NodePath.join(path, "microphone-0.part"), wav(frame * 2));
    onRead = () => {
      current = false;
    };
    await track.tick();
    NodeAssert.equal(socket.sent.length, 1);
    NodeAssert.equal(socket.closed, true);
  } finally {
    tail.mock.restore();
    track.close();
  }
});

NodeTest.test("stopping the preview or losing ownership closes on-device streams", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const path = await directory(t);
  let current = true;
  const speech = fakeSpeech(["socket", "socket", "socket"]);
  const make = (tracks: ("microphone" | "system")[]) =>
    new MeetingInterim({
      ...identity,
      directory: path,
      baseUrl,
      tracks,
      startOffsetMs: () => 0,
      isCurrent: () => current,
      emit: NodeAssert.fail,
      report: NodeAssert.fail,
      openLocalSpeech: speech.open,
      fetch: async () =>
        Response.json({ recording: { status: "processing", captureStoppedAt: null } }),
    });
  const stopped = make(["microphone", "system"]);
  stopped.start(undefined);
  await stopped.poll();
  stopped.stop();
  NodeAssert.deepEqual(
    speech.sockets.map((socket) => socket.closed),
    [true, true],
  );

  const revoked = make(["microphone"]);
  revoked.start(undefined);
  await revoked.poll();
  current = false;
  speech.sockets[2]!.handlers.message(JSON.stringify({ type: "ready" }));
  NodeAssert.equal(speech.sockets[2]!.closed, true);
});

NodeTest.test(
  "a warm stream loads the model before a track claims it, and the track streams on ready",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const path = await directory(t);
    await NodeFSP.writeFile(NodePath.join(path, "microphone-0.part"), wav(frame));
    const speech = fakeSpeech(["socket"]);
    const pool = createLocalSpeechPool(speech.open);
    pool.warm(1, "en");
    await Promise.resolve();
    const socket = speech.sockets[0]!;
    socket.handlers.open();
    await Promise.resolve();
    socket.handlers.message(JSON.stringify({ type: "ready" }));
    NodeAssert.equal(
      (socket.sent[0] as { options: { speechLanguage: string } }).options.speechLanguage,
      "en",
    );

    const track = new MeetingLocalTrack({
      ...identity,
      directory: path,
      track: "microphone",
      transcriptionLanguage: "en",
      startOffsetMs: () => 0,
      isCurrent: () => true,
      emit: NodeAssert.fail,
      onEnd: NodeAssert.fail,
    });
    t.after(() => track.close());
    NodeAssert.equal(await track.start(pool.open), true);
    await socket.samples(frame / 2);
    NodeAssert.equal(speech.sockets.length, 1);
    NodeAssert.equal(socket.sent.length, 2, "the claimed stream is not started twice");
    t.mock.timers.tick(30_000);
    NodeAssert.equal(socket.closed, false, "the replayed ready cleared the start timeout");
  },
);

NodeTest.test(
  "a closed warm stream falls back to a fresh one and unclaimed streams close when idle",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const speech = fakeSpeech(["socket", "socket", "socket"]);
    const pool = createLocalSpeechPool(speech.open);
    pool.warm(2, "multi");
    await Promise.resolve();
    speech.sockets[0]!.handlers.closed();
    const handlers = { open() {}, message() {}, closed: NodeAssert.fail };
    await pool.open(handlers);
    NodeAssert.equal(speech.sockets.length, 2, "the live warm stream is handed out");
    await pool.open(handlers);
    NodeAssert.equal(speech.sockets[2]!.handlers, handlers, "an empty pool connects directly");

    pool.warm(1, "multi");
    await Promise.resolve();
    t.mock.timers.tick(120_000);
    await Promise.resolve();
    NodeAssert.equal(speech.sockets[3]!.closed, true);
  },
);

NodeTest.test("Auto does not reuse a stream warmed for English", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const path = await directory(t);
  const speech = fakeSpeech(["socket", "socket"]);
  const pool = createLocalSpeechPool(speech.open);
  pool.warm(1, "en");
  const track = new MeetingLocalTrack({
    ...identity,
    directory: path,
    track: "microphone",
    transcriptionLanguage: "multi",
    startOffsetMs: () => 0,
    isCurrent: () => true,
    emit: NodeAssert.fail,
    onEnd: NodeAssert.fail,
  });
  t.after(() => track.close());
  NodeAssert.equal(await track.start(pool.open), true);
  NodeAssert.equal(speech.sockets[0]?.closed, true);
  const socket = speech.sockets[1]!;
  socket.handlers.open();
  NodeAssert.equal(
    (socket.sent[0] as { options: { speechLanguage: string } }).options.speechLanguage,
    "auto",
  );
});
