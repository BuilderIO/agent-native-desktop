import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  MeetingChunkRecording,
  uploadFailureOutcome,
  uploadRetryDelayMs,
  type CaptureFetch,
  type CaptureRouter,
} from "./meeting-chunk-recording.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";

function wav(samples = 16000, marker = 100): Buffer {
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  bytes.writeInt16LE(marker, 44);
  return bytes;
}

const context = {
  app: { id: "qa-notes" },
  scope: "qa-personal",
  baseUrl: "https://notes.example.invalid/meeting-notes-2",
};

/** A recording that has just started, with one chunk the capture helper has finished writing. */
async function startedRecording(statuses: number[], retryable = true) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-retry-"));
  const reports: unknown[] = [];
  let reportReady: (() => void) | undefined;
  const reported = new Promise<void>((resolve) => {
    reportReady = resolve;
  });
  const logs: string[] = [];
  let attempts = 0;
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      const status = statuses[Math.min(attempts, statuses.length - 1)] ?? 200;
      attempts += 1;
      if (status === 200) return Response.json({ ok: true });
      return Response.json(
        {
          error: { code: "unavailable", message: "the recording store is busy", retryable },
        },
        { status },
      );
    },
    root,
    (error) => {
      reports.push(error);
      reportReady?.();
    },
    async () => {},
    undefined,
    { systemAudio: false },
    (line) => logs.push(line),
  );
  await recording.start("qa-note");
  const id = recording.currentRecording()?.clientRecordingId;
  NodeAssert.ok(id, "the recording started");
  const directory = NodePath.join(
    root,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
    id,
  );
  const chunk = NodePath.join(directory, "microphone-0-16000.wav");
  await NodeFSP.writeFile(chunk, wav());
  return {
    recording,
    root,
    reports,
    reported,
    logs,
    chunk,
    attempts: () => attempts,
    stop: async () => {
      await recording.suspend();
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

function trackTimers(t: NodeTest.TestContext) {
  const setTimer = globalThis.setTimeout;
  const counts = new Map<number, number>();
  const listeners = new Map<number, Array<() => void>>();
  t.mock.method(globalThis, "setTimeout", ((callback, delay, ...args) => {
    const timer = setTimer(callback, delay, ...args);
    const milliseconds = delay ?? 0;
    counts.set(milliseconds, (counts.get(milliseconds) ?? 0) + 1);
    for (const notify of listeners.get(milliseconds) ?? []) notify();
    listeners.delete(milliseconds);
    return timer;
  }) as typeof setTimeout);
  return {
    count(delay: number) {
      return counts.get(delay) ?? 0;
    },
    next(delay: number) {
      const previous = counts.get(delay) ?? 0;
      return new Promise<void>((resolve) => {
        const notify = () => {
          if ((counts.get(delay) ?? 0) > previous) resolve();
        };
        listeners.set(delay, [...(listeners.get(delay) ?? []), notify]);
      });
    },
    async advance(delay: number, nextDelay: number) {
      const scheduled = this.next(nextDelay);
      t.mock.timers.tick(delay);
      await scheduled;
    },
  };
}

/** `upload` retries each chunk itself before a failure counts as a failed cycle. */
const innerDelays = [0, 250, 500, 1000];

async function queuedRecording(t: NodeTest.TestContext, send: CaptureFetch) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-queue-"));
  const captureCalls: string[] = [];
  let onStop: (() => Promise<void>) | undefined;
  const warnings: boolean[] = [];
  const transcript: MeetingTranscriptEvent[] = [];
  const reported = Promise.withResolvers<unknown>();
  const fetch: CaptureFetch = (url, init) => {
    if (url.endsWith("/begin-meeting-recording"))
      return Promise.resolve(
        Response.json({ recording: { status: "processing", captureStoppedAt: null } }),
      );
    if (url.endsWith("/meeting-recording-interim"))
      return Promise.resolve(new Response(null, { status: 404 }));
    return send(url, init);
  };
  const recording = new MeetingChunkRecording(
    {
      async call(_app, _capability, method) {
        captureCalls.push(method);
        if (method === "stop") await onStop?.();
        return { status: "ok" };
      },
    },
    () => context,
    fetch,
    root,
    reported.resolve,
    async () => {},
    async () => ({ valid: true, assertValid() {}, fetch }),
    { systemAudio: false },
    undefined,
    {
      onUploadWarning: (warning) => warnings.push(warning),
      onTranscript: (event) => transcript.push(event),
    },
  );
  t.after(async () => {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  });
  await recording.start("qa-note");
  const { clientRecordingId: id } = recording.currentRecording()!;
  const directory = NodePath.join(
    root,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
    id,
  );
  return {
    recording,
    captureCalls,
    setStopHook(hook: typeof onStop) {
      onStop = hook;
    },
    warnings,
    transcript,
    reported: reported.promise,
    id,
    directory,
    append(seq: number, samples: number) {
      return NodeFSP.writeFile(
        NodePath.join(directory, `microphone-${seq}-${samples}.wav`),
        wav(samples, seq + 1),
      );
    },
  };
}

NodeTest.test(
  "drains chunks captured during transport loss without stopping or duplicating the recording",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const timers = trackTimers(t);
    let offline = true;
    const attemptedLanguages: Array<FormDataEntryValue | null> = [];
    const uploaded: { id: FormDataEntryValue | null; seq: number; marker: number }[] = [];
    const finishes: unknown[] = [];
    const run = await queuedRecording(t, async (_url, init) => {
      if (!(init.body instanceof FormData)) {
        finishes.push(JSON.parse(String(init.body)));
        return Response.json({ status: "completed" });
      }
      attemptedLanguages.push(init.body.get("transcriptionLanguage"));
      if (offline) throw new TypeError("Network disconnected");
      const body = init.body;
      const seq = Number(body.get("seq"));
      const file = body.get("file");
      NodeAssert.ok(file instanceof Blob);
      const marker = Buffer.from(await file.arrayBuffer()).readInt16LE(44);
      uploaded.push({ id: body.get("clientRecordingId"), seq, marker });
      return Response.json({
        finalSegments: [{ startMs: Number(body.get("startOffsetMs")), text: `phrase ${marker}` }],
      });
    });

    const cycleDelays = [500, 1000, 2000, 4000, 8000, 16000];
    for (const [seq, delay] of cycleDelays.entries()) {
      await run.append(seq, seq === 0 ? 160000 : seq === 5 ? 16000 : 960000);
      await timers.advance(cycleDelays[seq - 1] ?? 0, 250);
      await timers.advance(250, 500);
      await timers.advance(500, 1000);
      await timers.advance(1000, delay);
      NodeAssert.equal(attemptedLanguages.length, (seq + 1) * 4);
      NodeAssert.deepEqual(run.warnings, seq < 4 ? [] : [true]);
    }
    NodeAssert.deepEqual(run.captureCalls, ["start"]);
    NodeAssert.equal(run.recording.currentRecording()?.clientRecordingId, run.id);
    NodeAssert.deepEqual(run.transcript, []);

    offline = false;
    await timers.advance(16000, 1000);
    NodeAssert.ok(attemptedLanguages.every((language) => language === "en"));
    NodeAssert.deepEqual(run.warnings, [true, false]);
    NodeAssert.deepEqual(
      uploaded,
      cycleDelays.map((_, seq) => ({ id: run.id, seq, marker: seq + 1 })),
    );
    NodeAssert.deepEqual(
      run.transcript.flatMap((event) =>
        event.kind === "final" ? event.segments.map(({ text }) => text) : [],
      ),
      cycleDelays.map((_, seq) => `phrase ${seq + 1}`),
    );
    await run.recording.stop();
    NodeAssert.deepEqual(run.captureCalls, ["start", "stop"]);
    NodeAssert.deepEqual(finishes, [
      {
        documentId: "qa-note",
        clientRecordingId: run.id,
        chunkCounts: { microphone: 6, system: 0 },
      },
    ]);
  },
);

NodeTest.test(
  "retries a failed send while holding and then discarding audio across an off-record boundary",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const timers = trackTimers(t);
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-off-record-"));
    t.after(() => NodeFSP.rm(root, { recursive: true, force: true }));
    const attempted: string[] = [];
    const acknowledged: string[] = [];
    const protectedAudio: string[] = [];
    const finishes: unknown[] = [];
    let crashed = false;
    const recording = () =>
      new MeetingChunkRecording(
        {
          async call(_app, _capability, method) {
            if (method === "stop" && crashed) throw new Error("Helper disconnected");
            return { status: "ok" };
          },
        },
        () => context,
        async (_url, init) => {
          if (!(init.body instanceof FormData)) {
            finishes.push(JSON.parse(String(init.body)));
            return Response.json({ status: "completed" });
          }
          const track = init.body.get("track");
          const seq = init.body.get("seq");
          const file = init.body.get("file");
          NodeAssert.ok(file instanceof File);
          const data = Buffer.from(await file.arrayBuffer());
          const samples = (data.length - 44) / 2;
          NodeAssert.equal(data.readUInt32LE(40), samples * 2);
          const key = `${track}:${seq}:${samples}`;
          attempted.push(key);
          if (attempted.length === 1) return Response.json({}, { status: 503 });
          if (data.subarray(44).includes(99)) protectedAudio.push(key);
          acknowledged.push(key);
          return Response.json({});
        },
        root,
        NodeAssert.fail,
        async () => {
          throw new Error("Host exited before finalization");
        },
      );
    const live = recording();
    try {
      await live.start("qa-note");
      const id = live.currentRecording()!.clientRecordingId;
      const directory = NodePath.join(
        root,
        "capture-recordings",
        NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
        id,
      );
      for (const track of ["microphone", "system"]) {
        await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-160000.wav`), wav(160000));
        await NodeFSP.writeFile(NodePath.join(directory, `${track}-1.part`), wav(1600));
      }
      await live.holdOffRecord(id);
      for (const track of ["microphone", "system"]) {
        const crossing = wav(3200);
        crossing.fill(99, 44 + 1600 * 2);
        await NodeFSP.writeFile(NodePath.join(directory, `${track}-1.part`), crossing);
        await NodeFSP.rename(
          NodePath.join(directory, `${track}-1.part`),
          NodePath.join(directory, `${track}-1-3200.wav`),
        );
        await NodeFSP.writeFile(NodePath.join(directory, `${track}-2.part`), Buffer.from([99]));
      }
      await timers.advance(0, 250);
      await timers.advance(250, 1000);
      NodeAssert.deepEqual(attempted, [
        "microphone:0:160000",
        "microphone:0:160000",
        "system:0:160000",
      ]);
      await timers.advance(1000, 1000);
      NodeAssert.equal(attempted.length, 3);
      NodeAssert.deepEqual(
        (await MeetingChunkStore.load(directory)).manifest.chunks.map(({ seq }) => seq),
        [0, 0],
      );
      crashed = true;
      await NodeAssert.rejects(
        live.stop("off_record_requested"),
        /Host exited before finalization/,
      );
      NodeAssert.ok((await NodeFSP.readdir(directory)).includes("system-2.part"));
      const recovered = recording();
      NodeAssert.equal(await recovered.recover(), "off_record_requested");
      NodeAssert.deepEqual(acknowledged, [
        "microphone:0:160000",
        "system:0:160000",
        "microphone:1:1600",
        "system:1:1600",
      ]);
      NodeAssert.deepEqual(protectedAudio, []);
      NodeAssert.deepEqual(finishes, [
        {
          documentId: "qa-note",
          clientRecordingId: id,
          chunkCounts: { microphone: 2, system: 2 },
          reason: "off_record_requested",
        },
      ]);
      await recovered.recover();
      NodeAssert.equal(attempted.length, 5);
      NodeAssert.equal(finishes.length, 1);
    } finally {
      if (!crashed) await live.stop().catch(() => {});
    }
  },
);

NodeTest.test(
  "finishes unchanged audio uploads to a legacy server after a lost reply",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const timers = trackTimers(t);
    const attempts: Array<{
      language: FormDataEntryValue | null;
      fields: unknown;
      file: File;
    }> = [];
    const accepted = new Set<string>();
    const finishes: unknown[] = [];
    const run = await queuedRecording(t, async (_url, init) => {
      if (!(init.body instanceof FormData)) {
        finishes.push(JSON.parse(String(init.body)));
        return Response.json({ status: "completed" });
      }
      const { body } = init;
      const language = body.get("transcriptionLanguage");
      const file = body.get("file");
      NodeAssert.ok(file instanceof File);
      const fields = await Promise.all(
        [...body.entries()]
          .filter(([key]) => key !== "transcriptionLanguage")
          .map(async ([key, value]) => [
            key,
            typeof value === "string" ? value : Buffer.from(await value.arrayBuffer()),
          ]),
      );
      attempts.push({ language, fields, file });
      if (language !== null)
        return Response.json(
          {
            error: "Invalid recording upload fields",
            errorCode: "invalid_upload",
            retryable: false,
          },
          { status: 400 },
        );
      const key = `${body.get("clientRecordingId")}:${body.get("track")}:${body.get("seq")}`;
      if (!accepted.has(key)) {
        accepted.add(key);
        if (accepted.size === 1) throw new TypeError("Upload reply was lost");
      }
      return Response.json({ finalSegments: [{ startMs: 0, text: "legacy transcript" }] });
    });
    await run.append(0, 160000);
    await run.append(1, 16000);
    const scheduled = timers.next(250);
    const finished = run.recording.stop();
    await Promise.race([scheduled, finished]);
    t.mock.timers.tick(250);
    await finished;
    NodeAssert.deepEqual(
      attempts.map(({ language }) => language),
      ["en", null, null, null],
    );
    for (const { fields, file } of attempts.slice(0, 3)) {
      NodeAssert.deepEqual(fields, attempts[0]!.fields);
      NodeAssert.equal(file.name, "microphone-0.wav");
      NodeAssert.equal(file.type, "audio/wav");
      NodeAssert.deepEqual(Buffer.from(await file.arrayBuffer()), wav(160000, 1));
    }
    NodeAssert.deepEqual([...accepted], [`${run.id}:microphone:0`, `${run.id}:microphone:1`]);
    NodeAssert.deepEqual(finishes, [
      {
        documentId: "qa-note",
        clientRecordingId: run.id,
        chunkCounts: { microphone: 2, system: 0 },
      },
    ]);
    NodeAssert.deepEqual(
      run.transcript.flatMap((event) => (event.kind === "final" ? event.segments : [])),
      [
        { startMs: 0, text: "legacy transcript" },
        { startMs: 0, text: "legacy transcript" },
      ],
    );
  },
);

NodeTest.test("keeps audio on disk without resubmitting an unrelated bad upload", async (t) => {
  const languages: Array<FormDataEntryValue | null> = [];
  const run = await queuedRecording(t, async (_url, init) => {
    if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
    const language = init.body.get("transcriptionLanguage");
    languages.push(language);
    return language === null
      ? Response.json({ ok: true })
      : Response.json(
          { error: "Invalid recording upload", errorCode: "invalid_upload" },
          { status: 400 },
        );
  });
  await run.append(0, 16000);
  await NodeAssert.rejects(run.recording.stop(), /Meeting chunk upload failed \(400\)/);
  NodeAssert.deepEqual(languages, ["en"]);
  NodeAssert.deepEqual(
    await NodeFSP.readFile(NodePath.join(run.directory, "microphone-0-16000.wav")),
    wav(16000, 1),
  );
});

NodeTest.test(
  "a failed in-flight upload does not restart its retry cycle during stop",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const timers = trackTimers(t);
    const nativeStop = Promise.withResolvers<void>();
    const firstReply = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const exhausted = Promise.withResolvers<void>();
    let attempts = 0;
    const run = await queuedRecording(t, async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      attempts++;
      if (attempts === 1) {
        started.resolve();
        return firstReply.promise;
      }
      if (attempts === 4) exhausted.resolve();
      return attempts > 4 ? Response.json({ ok: true }) : new Response(null, { status: 503 });
    });
    run.setStopHook(() => nativeStop.promise);
    await run.append(0, 16000);
    t.mock.timers.tick(0);
    await started.promise;
    const stopping = NodeAssert.rejects(run.recording.stop(), /upload failed .503./);
    try {
      const retry = timers.next(250);
      firstReply.resolve(new Response(null, { status: 503 }));
      await retry;
      await timers.advance(250, 500);
      await timers.advance(500, 1000);
      t.mock.timers.tick(1000);
      await exhausted.promise;
      for (let turn = 0; turn < 16; turn++) await Promise.resolve();
    } finally {
      nativeStop.resolve();
    }
    await stopping;
    NodeAssert.equal(attempts, 4);
    await NodeFSP.stat(NodePath.join(run.directory, "microphone-0-16000.wav"));
  },
);

NodeTest.test("an outage updates the warning when transcription needs setup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const timers = trackTimers(t);
  let code = "unavailable";
  const run = await queuedRecording(t, async () =>
    Response.json({ errorCode: code, retryable: true }, { status: 503 }),
  );
  await run.append(0, 16000);
  let delay = 0;
  for (const cycle of [1, 2, 3, 4, 5, 6, 7]) {
    if (cycle === 6) code = "transcription_not_configured";
    await timers.advance(delay, 250);
    await timers.advance(250, 500);
    await timers.advance(500, 1000);
    delay = uploadRetryDelayMs(cycle);
    await timers.advance(1000, delay);
  }
  NodeAssert.deepEqual(run.warnings, [true, true]);
});

NodeTest.test(
  "retries a lost chunk response and stops scheduling after a permanent conflict",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const timers = trackTimers(t);
    const timeout = new AbortController();
    const realTimeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) =>
      ms === 180000 && !timeout.signal.aborted ? timeout.signal : realTimeout(ms),
    );
    const committed = Promise.withResolvers<void>();
    const requests: [unknown[], Buffer][] = [];
    const run = await queuedRecording(t, async (_url, init) => {
      const body = init.body;
      NodeAssert.ok(body instanceof FormData);
      const file = body.get("file");
      NodeAssert.ok(file instanceof Blob);
      requests.push([
        [...body.entries()].filter(([key]) => key !== "file"),
        Buffer.from(await file.arrayBuffer()),
      ]);
      if (body.get("seq") === "1")
        return Response.json(
          { errorCode: "recording_conflict", retryable: false },
          { status: 409 },
        );
      if (requests.length === 1) {
        committed.resolve();
        return new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        });
      }
      NodeAssert.deepEqual(requests[1], requests[0], "replay uses the committed fingerprint");
      return Response.json({ finalSegments: [{ startMs: 0, text: "committed speech" }] });
    });
    await run.append(0, 160000);
    t.mock.timers.tick(0);
    await committed.promise;
    await run.recording.holdOffRecord(run.id);
    await run.append(2, 16000);
    const retry = timers.next(250);
    timeout.abort(new DOMException("Response was lost", "TimeoutError"));
    await retry;
    await timers.advance(250, 1000);
    NodeAssert.equal(requests.length, 2);
    NodeAssert.deepEqual(run.transcript, [
      {
        documentId: "qa-note",
        clientRecordingId: run.id,
        kind: "final",
        track: "microphone",
        seq: 0,
        segments: [{ startMs: 0, text: "committed speech" }],
      },
    ]);
    await NodeAssert.rejects(
      NodeFSP.stat(NodePath.join(run.directory, "microphone-0-160000.wav")),
      /ENOENT/,
    );
    await timers.advance(1000, 1000);
    NodeAssert.equal(requests.length, 2);
    await run.recording.releaseOffRecord(run.id);

    await run.append(1, 16000);
    await run.append(2, 16000);
    t.mock.timers.tick(1000);
    NodeAssert.match(String(await run.reported), /409.*recording_conflict/);
    NodeAssert.equal(timers.count(500), 0, "the permanent conflict did not schedule another cycle");
    t.mock.timers.tick(60_000);
    NodeAssert.equal(requests.length, 3, "the conflict ended the upload worker");
    NodeAssert.deepEqual(run.captureCalls, ["start"]);
    await NodeAssert.rejects(run.recording.stop(), /409.*recording_conflict/);
    NodeAssert.deepEqual(run.captureCalls, ["start", "stop"]);
    NodeAssert.equal(requests.length, 3, "stopping capture did not resend the rejected chunk");
    await NodeAssert.rejects(run.recording.stop(), /409.*recording_conflict/);
    await run.recording.suspend();
    await run.recording.recover();
    NodeAssert.equal(requests.length, 3, "manual finish and recovery kept the rejected audio");
    await NodeFSP.stat(NodePath.join(run.directory, "microphone-1-16000.wav"));
    await NodeFSP.stat(NodePath.join(run.directory, "microphone-2-16000.wav"));
  },
);

NodeTest.test(
  "Keep releases a durable audio hold and submits the retained chunk once",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const timers = trackTimers(t);
    const run = await startedRecording([200]);
    try {
      const id = run.recording.currentRecording()!.clientRecordingId;
      const partial = run.chunk.replace("-16000.wav", ".part");
      await NodeFSP.rename(run.chunk, partial);
      await NodeFSP.writeFile(partial, wav(8000));
      await run.recording.holdOffRecord(id);
      await NodeFSP.writeFile(partial, wav(16000));
      await NodeFSP.rename(partial, run.chunk);
      await timers.advance(0, 1000);
      NodeAssert.equal(run.attempts(), 0);
      await run.recording.releaseOffRecord(id);
      const manifest = await NodeFSP.readFile(
        NodePath.join(NodePath.dirname(run.chunk), "manifest.json"),
        "utf8",
      );
      NodeAssert.equal(JSON.parse(manifest).offRecord, undefined);
      await timers.advance(1000, 1000);
      NodeAssert.equal(run.attempts(), 1);
      await run.recording.stop();
      NodeAssert.equal(run.attempts(), 1);
    } finally {
      await run.stop();
    }
  },
);

NodeTest.test("recovery reads the held boundary after the capture lease ends", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([200]);
  const id = run.recording.currentRecording()!.clientRecordingId;
  const lease = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  t.mock.method(MeetingChunkStore, "waitForLease", () => {
    waiting.resolve();
    return lease.promise;
  });
  const samples: number[] = [];
  const recovering = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      const audio = init.body.get("file");
      NodeAssert.ok(audio instanceof File);
      samples.push((audio.size - 44) / 2);
      return Response.json({});
    },
    run.root,
    NodeAssert.fail,
    async () => {},
  );
  const recovery = recovering.recover();
  try {
    await waiting.promise;
    const partial = run.chunk.replace("-16000.wav", ".part");
    await NodeFSP.rename(run.chunk, partial);
    await NodeFSP.writeFile(partial, wav(8000));
    await run.recording.holdOffRecord(id);
    await NodeFSP.writeFile(partial, wav(16000));
    await NodeFSP.rename(partial, run.chunk);
    lease.resolve();
    const outcome = await recovery;
    NodeAssert.deepEqual(samples, [8000]);
    NodeAssert.equal(outcome, "off_record_requested");
  } finally {
    lease.resolve();
    await recovery.catch(() => {});
    await recovering.suspend();
    await run.stop().catch(() => {});
    await NodeFSP.rm(run.root, { recursive: true, force: true });
  }
});

NodeTest.test(
  "an unreadable pause checkpoint keeps subsequent audio out of the upload",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const run = await startedRecording([200]);
    try {
      const id = run.recording.currentRecording()!.clientRecordingId;
      const partial = run.chunk.replace("-16000.wav", ".part");
      await NodeFSP.unlink(run.chunk);
      await NodeFSP.mkdir(partial);
      await NodeAssert.rejects(async () => run.recording.holdOffRecord(id), { code: "EISDIR" });
      await NodeFSP.rmdir(partial);
      await NodeFSP.writeFile(run.chunk, wav());
      NodeAssert.equal(await run.recording.stop("off_record_requested"), "off_record_requested");
      NodeAssert.equal(run.attempts(), 0);
    } finally {
      await run.stop();
    }
  },
);

NodeTest.test("the upload failure budget decides between another cycle and the widget", () => {
  NodeAssert.equal(uploadFailureOutcome(1, false), "retry");
  NodeAssert.equal(uploadFailureOutcome(4, false), "retry");
  NodeAssert.equal(uploadFailureOutcome(5, false), "report", "a sustained failure is not hidden");
  NodeAssert.equal(uploadFailureOutcome(9, false), "report");
  NodeAssert.equal(
    uploadFailureOutcome(1, true),
    "report",
    "a refused upload is the error state now",
  );
  NodeAssert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map((failures) => uploadRetryDelayMs(failures)),
    [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000],
  );
});

NodeTest.test("a single refused upload is absorbed by the upload's own retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = trackTimers(t);
  const run = await startedRecording([503, 200]);
  try {
    await timers.advance(0, 250);
    NodeAssert.equal(run.attempts(), 1);
    await timers.advance(250, 1000);
    NodeAssert.equal(run.attempts(), 2, "the retry ran");
    NodeAssert.equal(run.reports.length, 0, "the widget was never told");
    NodeAssert.deepEqual(run.logs, [], "and there was nothing to log either");
    await NodeAssert.rejects(NodeFSP.stat(run.chunk), /ENOENT/, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a failed upload cycle is logged and the recording keeps going", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = trackTimers(t);
  const run = await startedRecording([503]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      await timers.advance(delay, innerDelays[index + 1] ?? 500);
    }
    NodeAssert.equal(run.attempts(), 4, "the whole cycle failed");
    NodeAssert.equal(
      run.reports.length,
      0,
      "a retryable cycle must not reach the widget's error state",
    );
    NodeAssert.match(
      run.logs.join("\n"),
      /the audio upload failed \(attempt 1\); retrying: Meeting chunk upload failed \(503\): unavailable: the recording store is busy/,
    );
  } finally {
    await run.stop();
  }
});

NodeTest.test(
  "a sustained upload failure still reaches the error state with its reason",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const timers = trackTimers(t);
    const run = await startedRecording([503]);
    try {
      for (let cycle = 1; cycle <= 5; cycle += 1) {
        for (const [index, delay] of innerDelays.entries()) {
          if (cycle > 1 && index === 0) continue;
          await timers.advance(delay, innerDelays[index + 1] ?? uploadRetryDelayMs(cycle));
        }
        NodeAssert.equal(run.attempts(), cycle * 4, `cycle ${cycle} ran its four attempts`);
        if (cycle < 5) {
          NodeAssert.equal(run.reports.length, 0, `cycle ${cycle} stays out of the widget`);
          await timers.advance(uploadRetryDelayMs(cycle), 250);
        }
      }
      NodeAssert.equal(
        run.reports.length,
        1,
        "the sustained failure is reported once the retries are exhausted",
      );
      NodeAssert.match(
        String((run.reports[0] as Error | undefined)?.message),
        /Meeting chunk upload failed \(503\)/,
      );
      NodeAssert.equal(
        run.logs.filter((line) => line.includes("retrying:")).length,
        4,
        "every failed cycle logged its reason",
      );
    } finally {
      await run.stop();
    }
  },
);

NodeTest.test("an upload that cannot be retried is reported at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([400], false);
  try {
    t.mock.timers.tick(0);
    await run.reported;
    NodeAssert.equal(run.attempts(), 1);
    NodeAssert.equal(run.reports.length, 1, "a refused upload is the widget's error state now");
    NodeAssert.match(
      String((run.reports[0] as Error | undefined)?.message),
      /Meeting chunk upload failed \(400\): unavailable/,
    );
    t.mock.timers.tick(60_000);
    NodeAssert.equal(run.attempts(), 1, "a non-retryable failure is not retried");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a successful upload clears the failure budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = trackTimers(t);
  const run = await startedRecording([503, 503, 503, 503, 200]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      await timers.advance(delay, innerDelays[index + 1] ?? 500);
    }
    NodeAssert.equal(run.reports.length, 0);
    await timers.advance(500, 1000);
    NodeAssert.equal(run.attempts(), 5, "the next cycle's first attempt succeeded");
    NodeAssert.match(run.logs.join("\n"), /the audio upload recovered after 1 failed attempts/);
    await NodeAssert.rejects(NodeFSP.stat(run.chunk), /ENOENT/, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});

NodeTest.test(
  "409 recording_in_progress retries instead of fatally ending capture, and 409 recording_stopped triggers onRemoteStop",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const timers = trackTimers(t);
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-409-"));
    const reports: unknown[] = [];
    const warnings: boolean[] = [];
    let remoteStops = 0;
    let attempts = 0;
    const recording = new MeetingChunkRecording(
      { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
      () => context,
      async (_url, init) => {
        if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
        attempts += 1;
        if (attempts === 1) {
          return Response.json(
            {
              error: {
                code: "recording_in_progress",
                message: "Chunk is already being transcribed.",
              },
            },
            { status: 409 },
          );
        }
        if (attempts === 2) {
          return Response.json(
            {
              error: "Authentication required",
              errorCode: "authentication_required",
              retryable: false,
            },
            { status: 401 },
          );
        }
        return Response.json(
          { error: { code: "recording_stopped", message: "Recording was stopped." } },
          { status: 409 },
        );
      },
      root,
      (error) => reports.push(error),
      async () => {},
      undefined,
      { systemAudio: false },
      () => {},
      {
        onRemoteStop: () => {
          remoteStops += 1;
        },
        onUploadWarning: (warning) => warnings.push(warning),
      },
    );
    try {
      await recording.start("qa-note");
      const id = recording.currentRecording()!.clientRecordingId;
      const directory = NodePath.join(
        root,
        "capture-recordings",
        NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
        id,
      );
      const chunk = NodePath.join(directory, "microphone-0-16000.wav");
      await NodeFSP.writeFile(chunk, wav());

      await timers.advance(0, 250);
      NodeAssert.equal(attempts, 1, "first attempt saw 409 recording_in_progress");
      NodeAssert.equal(reports.length, 0, "409 recording_in_progress is retryable, not fatal");

      await timers.advance(250, 500);
      NodeAssert.equal(attempts, 2, "second attempt saw 401 authentication_required");
      NodeAssert.equal(
        reports.length,
        0,
        "transient 401 with retryable:false still retries instead of killing capture",
      );

      await timers.advance(500, 1000);
      NodeAssert.equal(attempts, 3, "third attempt saw 409 recording_stopped");
      NodeAssert.equal(remoteStops, 1, "409 recording_stopped triggers onRemoteStop");
      NodeAssert.equal(reports.length, 0, "remote stop is not an error");
      NodeAssert.deepEqual(warnings, []);
      await NodeAssert.rejects(NodeFSP.stat(chunk), /ENOENT/, "post-stop chunk marked uploaded");
    } finally {
      await recording.suspend();
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "an earlier journal that can never be recovered does not block recovery",
  async () => {
    const userData = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-recovery-skip-"),
    );
    const root = NodePath.join(
      userData,
      "capture-recordings",
      NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
    );
    const corrupt = NodePath.join(root, NodeCrypto.randomUUID());
    const stray = NodePath.join(root, "not-a-recording");
    await NodeFSP.mkdir(corrupt, { recursive: true });
    await NodeFSP.mkdir(stray);
    await NodeFSP.writeFile(NodePath.join(corrupt, "manifest.json"), "{");
    const logs: string[] = [];
    const recording = new MeetingChunkRecording(
      { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
      () => context,
      async () => Response.json({ status: "completed" }),
      userData,
      () => {},
      async () => {},
      undefined,
      undefined,
      (line) => logs.push(line),
    );
    try {
      await recording.recover();
      NodeAssert.equal(logs.filter((line) => line.includes("could not be recovered")).length, 2);
      NodeAssert.ok((await NodeFSP.stat(corrupt)).isDirectory());
    } finally {
      await NodeFSP.rm(userData, { recursive: true, force: true });
    }
  },
);
