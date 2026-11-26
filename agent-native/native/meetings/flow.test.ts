import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { createMeetingFlow } from "./flow.ts";
import { CaptureHelperHost } from "./host.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";
import { MeetingChunkRecording } from "./meeting-chunk-recording.ts";

// Opt in with a helper built using `cargo build --features fake-capture`.
/** Let the promise continuations of an emitted helper event run; no timers involved. */
const tick = async () => {
  for (let i = 0; i < 64; i++) await Promise.resolve();
};

const executable = process.env.MEETING_FAKE_HELPER;
const origin = "http://fixture.invalid";

function samples(...pcm: number[]) {
  const wav = Buffer.alloc(44 + pcm.length * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length * 2, 40);
  pcm.forEach((sample, index) => wav.writeInt16LE(sample, 44 + index * 2));
  return wav;
}

NodeTest.test(
  "discards audio from the off-record boundary and resumes the same note once",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-pause-"));
    const notes: string[] = [];
    const runs: {
      documentId: string;
      clientRecordingId: string;
      captureStartedAtUnixMs?: number;
    }[] = [];
    const uploads: {
      id: FormDataEntryValue | null;
      note: FormDataEntryValue | null;
      audio: number[];
    }[] = [];
    const reasons: (string | undefined)[] = [];
    const finishRequests: unknown[] = [];
    let output = "";
    const helper = {
      async request(method: string, params: Record<string, unknown>) {
        if (method === "capture.audio.start") {
          output = NodePath.join(String(params.outputDir), "microphone-0.part");
          await NodeFSP.writeFile(output, samples(runs.length ? 23 : 11));
        }
        return { status: "ok", captureStartedAtUnixMs: 1_700_000_000_000 + runs.length * 60_000 };
      },
      async stop() {},
      async terminateSession() {},
    } as unknown as CaptureHelperHost;
    const session = {
      async fetch(url: string, init?: RequestInit) {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        if (pathname === "/_agent-native/actions/get-meeting-note")
          return Response.json({ role: "owner", note: { id: "same-note" } });
        if (pathname === "/api/meeting-recording") {
          NodeAssert.ok(init?.body instanceof FormData);
          const file = init.body.get("file");
          NodeAssert.ok(file instanceof File);
          const data = Buffer.from(await file.arrayBuffer());
          uploads.push({
            id: init.body.get("clientRecordingId"),
            note: init.body.get("documentId"),
            audio: Array.from({ length: (data.length - 44) / 2 }, (_, i) =>
              data.readInt16LE(44 + i * 2),
            ),
          });
          return Response.json({});
        }
        if (pathname === "/_agent-native/actions/finish-meeting-recording") {
          finishRequests.push(JSON.parse(String(init?.body)));
          return Response.json({ status: "completed" });
        }
        throw new Error(`Unexpected request ${pathname}`);
      },
    };
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      captureSources: () => ({ systemAudio: false }),
      onNoteCreated: (id) => notes.push(id),
      onRecordingSession: (run) => runs.push(run),
      onState: (state, reason) => {
        if (state === "ready") reasons.push(reason);
      },
      createHost: () => helper,
    });
    try {
      await flow.startForNote("same-note", undefined, () => true, true);
      const first = runs[0]!;
      await flow.holdOffRecord(first.clientRecordingId);
      await NodeFSP.writeFile(output, samples(11, 99));
      await flow.stop("off_record_requested");
      await flow.startForNote("same-note", undefined, () => true, true);
      const second = runs[1]!;
      await flow.stop();
      NodeAssert.deepEqual(notes, []);
      NodeAssert.deepEqual(
        runs.map((run) => run.documentId),
        ["same-note", "same-note"],
      );
      NodeAssert.notEqual(first.clientRecordingId, second.clientRecordingId);
      NodeAssert.ok(second.captureStartedAtUnixMs! > first.captureStartedAtUnixMs!);
      NodeAssert.deepEqual(uploads, [
        { id: first.clientRecordingId, note: "same-note", audio: [11] },
        { id: second.clientRecordingId, note: "same-note", audio: [23] },
      ]);
      NodeAssert.deepEqual(reasons, ["off_record_requested", undefined]);
      NodeAssert.deepEqual(finishRequests, [
        {
          clientRecordingId: first.clientRecordingId,
          documentId: "same-note",
          chunkCounts: { microphone: 1, system: 0 },
          reason: "off_record_requested",
        },
        {
          clientRecordingId: second.clientRecordingId,
          documentId: "same-note",
          chunkCounts: { microphone: 1, system: 0 },
        },
      ]);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "calendar startup rechecks the foreground after verifying the owned note",
  async () => {
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-calendar-start-"),
    );
    const verifying = Promise.withResolvers<void>();
    const note = Promise.withResolvers<Response>();
    let visible = true;
    const calls: string[] = [];
    const helper = {
      async request(method: string) {
        calls.push(method);
        return { status: "ok" };
      },
      async stop() {},
      async terminateSession() {},
    } as unknown as CaptureHelperHost;
    const session = {
      async fetch(url: string): Promise<Response> {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        if (pathname === "/_agent-native/actions/get-meeting-note") {
          verifying.resolve();
          return note.promise;
        }
        throw new Error(`Unexpected request ${pathname}`);
      },
    };
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState() {},
      createHost: () => helper,
    });
    try {
      const rejected = NodeAssert.rejects(
        flow.startForNote(
          "note-1",
          undefined,
          () => true,
          true,
          async () => {
            if (!visible) throw new Error("Meeting note is not visible");
          },
        ),
        /Meeting note is not visible/,
      );
      await verifying.promise;
      visible = false;
      note.resolve(Response.json({ role: "owner", note: { id: "note-1" } }));
      await rejected;
      NodeAssert.deepEqual(calls, []);
    } finally {
      note.resolve(Response.json({}));
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("stale note startup drops its audio and preserves older journals", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-page-start-"));
  let current = true;
  let publishCount = 0;
  let sessionPublishCount = 0;
  let stopCount = 0;
  const startEntered = Promise.withResolvers<void>();
  const startGate = Promise.withResolvers<void>();
  const helperCalls: string[] = [];
  const helper = {
    async request(method: string, params: Record<string, unknown>) {
      helperCalls.push(method);
      if (method === "capture.audio.start") {
        await NodeFSP.writeFile(
          NodePath.join(String(params.outputDir), "microphone-0.part"),
          samples(99),
        );
        startEntered.resolve();
        await startGate.promise;
      }
      return { status: "ok" };
    },
    async stop() {
      stopCount++;
    },
    async terminateSession() {},
  } as unknown as CaptureHelperHost;
  const session = {
    async fetch(url: string): Promise<Response> {
      const pathname = new URL(url).pathname;
      if (pathname === "/_agent-native/auth/session")
        return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
      if (pathname === "/_agent-native/actions/get-meeting-note")
        return Response.json({ note: { id: "note-1" } });
      throw new Error(`Unexpected request ${pathname}`);
    },
  };
  const states: string[] = [];
  const flow = createMeetingFlow({
    executable: "fixture",
    stateDir: directory,
    origin,
    session: () => session,
    selectedNoteId: () => null,
    onState: (state) => states.push(state),
    onRecordingNote: () => publishCount++,
    onRecordingSession: () => sessionPublishCount++,
    createHost: () => helper,
  });
  try {
    const starting = flow.startForNote("note-1", undefined, () => current);
    await startEntered.promise;
    const appDir = NodePath.join(
      directory,
      "capture-recordings",
      NodeCrypto.createHash("sha256").update("meeting-notes-2").digest("hex"),
    );
    await NodeFSP.mkdir(appDir, { recursive: true });
    const oldId = "123e4567-e89b-42d3-a456-426614174000";
    const oldDirectory = NodePath.join(appDir, oldId);
    await MeetingChunkStore.create(oldDirectory, {
      version: 1,
      id: oldId,
      documentId: "previous-note",
      scope: JSON.stringify(["user", "org"]),
      appId: "meeting-notes-2",
      baseUrl: origin,
      finalized: false,
      chunks: [],
    });
    current = false;
    startGate.resolve();
    await NodeAssert.rejects(starting, /session changed/);
    NodeAssert.deepEqual(helperCalls, ["capture.audio.start", "capture.audio.stop"]);
    NodeAssert.equal(publishCount, 0);
    NodeAssert.equal(sessionPublishCount, 0);
    NodeAssert.equal(states.includes("recording"), false);
    NodeAssert.equal(stopCount, 1);
    NodeAssert.equal(
      await NodeFSP.readFile(NodePath.join(oldDirectory, "manifest.json"), "utf8").then(
        (manifest) => manifest.includes('"documentId":"previous-note"'),
      ),
      true,
    );
    const retained = await NodeFSP.readdir(directory, { recursive: true });
    NodeAssert.ok(retained.some((name) => name.endsWith(".json")));
    NodeAssert.equal(
      retained.some((name) => /\.(wav|part)$/.test(name)),
      false,
    );
  } finally {
    await flow.dispose();
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

NodeTest.test(
  "flow accepts paired levels after start ack and forwards current disconnect clears",
  async (t) => {
    const recordingId = "00000000-0000-4000-8000-000000000099";
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request(): Promise<unknown>;
      stop(): Promise<void>;
      terminateSession(): Promise<void>;
    };
    helper.request = async () => ({ status: "ok" });
    helper.stop = async () => {};
    helper.terminateSession = async () => {};
    t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "start", async () => {
      helper.emit("capture.audio.levels", {
        recordingId,
        microphone: 0.4,
        system: 0.2,
        systemEnabled: true,
        microphoneMuted: null,
        systemMuted: null,
      });
    });
    t.mock.method(MeetingChunkRecording.prototype, "currentRecording", () => ({
      clientRecordingId: recordingId,
    }));
    t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        throw new Error(`Unexpected request ${new URL(url).pathname}`);
      },
    };
    const levels: unknown[] = [];
    const clears: unknown[] = [];
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir: "fixture",
      origin,
      session: () => session,
      selectedNoteId: () => "note-1",
      createHost: () => helper as unknown as CaptureHelperHost,
      onState() {},
      onAudioLevels: (sample) => levels.push(sample),
      onAudioLevelsCleared: (recording) => clears.push(recording),
    });
    await flow.start("note-1");
    NodeAssert.equal(levels.length, 0, "pre-ack event is dropped");
    helper.emit("capture.audio.levels", {
      recordingId: "00000000-0000-4000-8000-000000000098",
      microphone: 0.8,
      system: 0.8,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    });
    helper.emit("capture.audio.levels", {
      recordingId,
      microphone: 0.3,
      system: 0,
      systemEnabled: false,
      microphoneMuted: null,
      systemMuted: null,
    });
    NodeAssert.deepEqual(levels, [
      {
        documentId: "note-1",
        clientRecordingId: recordingId,
        microphone: 1,
        system: 0,
        systemEnabled: false,
        microphoneMuted: null,
        systemMuted: null,
      },
    ]);
    helper.emit("disconnected");
    NodeAssert.deepEqual(clears, [{ documentId: "note-1", clientRecordingId: recordingId }]);
    await flow.stop();
    helper.emit("capture.audio.levels", {
      recordingId,
      microphone: 0.9,
      system: 0.9,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    });
    NodeAssert.equal(levels.length, 1, "stopped flow does not publish levels");
    NodeAssert.equal(helper.listenerCount("capture.audio.levels"), 0);
    await flow.dispose();
  },
);

NodeTest.test("a ten-minute recording survives refused and failed status checks", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const recordingId = "00000000-0000-4000-8000-0000000000aa";
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request(): Promise<unknown>;
    stop(): Promise<void>;
    terminateSession(): Promise<void>;
  };
  helper.request = async () => ({ status: "ok" });
  helper.stop = async () => {};
  helper.terminateSession = async () => {};
  t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "start", async () => {
    helper.emit("capture.audio.levels", {
      recordingId,
      microphone: 0.4,
      system: 0.2,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    });
  });
  t.mock.method(MeetingChunkRecording.prototype, "currentRecording", () => ({
    clientRecordingId: recordingId,
  }));
  t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {});

  // The status endpoint answers normally, then refuses twice, times out twice, and recovers -
  // the shape a real call sees when an edge or the network blips for a minute.
  let mode: "ok" | "refused" | "timeout" | "server" = "ok";
  const session = {
    async fetch(url: string) {
      if (new URL(url).pathname !== "/_agent-native/auth/session")
        throw new Error(`Unexpected request ${new URL(url).pathname}`);
      if (mode === "refused") return new Response(null, { status: 403 });
      if (mode === "server") return new Response(null, { status: 503 });
      if (mode === "timeout") throw new Error("The operation timed out");
      return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
    },
  };
  const states: string[] = [];
  const reasons: string[] = [];
  let recovery = 0;
  const flow = createMeetingFlow({
    executable: "fixture",
    stateDir: "fixture",
    origin,
    session: () => session,
    selectedNoteId: () => "note-1",
    createHost: () => helper as unknown as CaptureHelperHost,
    onState: (state, message) => states.push(message ? `${state}:${message}` : state),
    onRecoveryNeeded: () => recovery++,
    log: (line) => reasons.push(line),
  });
  await flow.start("note-1");
  NodeAssert.equal(states.at(-1), "recording");

  // Ten minutes of wall clock at the flow's own 30 s check: pairs of bad checks that must not end
  // anything, the shape a call sees when an edge or the network blips for a minute.
  for (let tick = 0; tick < 20; tick++) {
    const phase = tick % 5;
    mode = phase === 2 ? "refused" : phase === 3 ? "server" : phase === 4 ? "timeout" : "ok";
    t.mock.timers.tick(30_000);
    await Promise.resolve();
    await Promise.resolve();
  }
  mode = "ok";
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  await Promise.resolve();

  NodeAssert.equal(recovery, 0, "no recovery card and no pause");
  NodeAssert.equal(
    states.some((state) => state.startsWith("error")),
    false,
    "no error state was published",
  );
  NodeAssert.equal(states.at(-1), "recording", "the recording is still running");
  NodeAssert.ok(
    reasons.some((line) => line.includes("keeping the recording")),
    "a tolerated failure leaves a reason line",
  );
  NodeAssert.ok(
    reasons.some((line) => line.includes("recovered")),
    "the recovery leaves a reason line",
  );
  await flow.stop();
  await flow.dispose();
});

NodeTest.test(
  "unanswered status checks leave capture running and the third refusal pauses it",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const recordingId = "00000000-0000-4000-8000-0000000000ab";
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request(): Promise<unknown>;
      stop(): Promise<void>;
      terminateSession(): Promise<void>;
    };
    helper.request = async () => ({ status: "ok" });
    helper.stop = async () => {};
    helper.terminateSession = async () => {};
    t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "start", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "currentRecording", () => ({
      clientRecordingId: recordingId,
    }));
    const suspended = t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {});

    // No answer at all, the shape a laptop sees while it sleeps, roams Wi-Fi or loses its VPN. It is
    // not the session saying the person went away, so it must not end the call.
    let mode: "ok" | "server" | "timeout" | "refused" = "ok";
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname !== "/_agent-native/auth/session")
          throw new Error(`Unexpected request ${new URL(url).pathname}`);
        if (mode === "server") return new Response(null, { status: 503 });
        if (mode === "refused") return new Response(null, { status: 403 });
        if (mode === "timeout") throw new Error("The operation timed out");
        return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
      },
    };
    const states: string[] = [];
    const reasons: string[] = [];
    let recovery = 0;
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir: "fixture",
      origin,
      session: () => session,
      selectedNoteId: () => "note-1",
      createHost: () => helper as unknown as CaptureHelperHost,
      onState: (state, message) => states.push(message ? `${state}:${message}` : state),
      onRecoveryNeeded: () => recovery++,
      log: (line) => reasons.push(line),
    });
    await flow.start("note-1");
    NodeAssert.equal(states.at(-1), "recording");

    // Three checks past the pause threshold, none of them answered.
    for (const phase of ["server", "timeout", "server", "timeout"] as const) {
      mode = phase;
      t.mock.timers.tick(30_000);
      await Promise.resolve();
      await Promise.resolve();
    }

    NodeAssert.equal(suspended.mock.callCount(), 0, "the capture was never suspended");
    NodeAssert.equal(recovery, 0, "no recovery card");
    NodeAssert.equal(
      states.some((state) => state.startsWith("error")),
      false,
      "no error state was published",
    );
    NodeAssert.equal(states.at(-1), "recording", "the recording is still running");
    NodeAssert.ok(
      reasons.some((line) => line.includes("identity: check unavailable")),
      "an unanswered check says so in its own words",
    );

    // The session answers again and the same recording is still the live one.
    mode = "ok";
    t.mock.timers.tick(30_000);
    await tick();
    NodeAssert.equal(states.at(-1), "recording");
    mode = "refused";
    for (const expectedPauses of [0, 0, 1]) {
      t.mock.timers.tick(30_000);
      await tick();
      NodeAssert.equal(recovery, expectedPauses);
      NodeAssert.equal(suspended.mock.callCount(), expectedPauses);
    }
    mode = "ok";
    await flow.stop();
    await flow.dispose();
  },
);

NodeTest.test("an identity poll already in flight cannot pause a stopped recording", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "start", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {
    throw new TypeError("offline");
  });
  const lateStatus = Promise.withResolvers<Response>();
  let check: Response | Promise<Response> = Response.json({
    email: "fixture@example.invalid",
    userId: "user",
    orgId: "org",
  });
  const helper = Object.assign(new NodeEvents.EventEmitter(), {
    async request() {
      return { status: "ok" };
    },
    async stop() {},
  });
  const session = { fetch: async () => (await check).clone() };
  const states: string[] = [];
  const onRecoveryNeeded = t.mock.fn();
  const flow = createMeetingFlow({
    executable: "fixture",
    stateDir: "fixture",
    origin,
    session: () => session,
    selectedNoteId: () => "note-1",
    createHost: () => helper as unknown as CaptureHelperHost,
    onState: (state) => states.push(state),
    onRecoveryNeeded,
  });
  try {
    await flow.start();
    const refusal = new Response(null, { status: 403 });
    check = refusal;
    for (let count = 0; count < 2; count++) {
      t.mock.timers.tick(30_000);
      await tick();
    }
    check = lateStatus.promise;
    t.mock.timers.tick(30_000);
    await NodeAssert.rejects(flow.stop(), /offline/);
    lateStatus.resolve(refusal);
    await tick();

    NodeAssert.equal(onRecoveryNeeded.mock.callCount(), 0);
    NodeAssert.deepEqual(states, ["starting", "recording", "stopping", "error"]);
  } finally {
    await flow.dispose();
  }
});

NodeTest.test("reports one recovery for a stall followed by helper disconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const recordingId = "00000000-0000-4000-8000-0000000000ac";
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request(): Promise<unknown>;
    stop(): Promise<void>;
    terminateSession(): Promise<void>;
  };
  helper.request = async () => ({ status: "ok" });
  helper.stop = async () => {};
  helper.terminateSession = async () => {};
  t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "start", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "currentRecording", () => ({
    clientRecordingId: recordingId,
  }));
  const suspended = t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
  t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {});
  const session = {
    async fetch(url: string) {
      if (new URL(url).pathname !== "/_agent-native/auth/session")
        throw new Error(`Unexpected request ${new URL(url).pathname}`);
      return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
    },
  };
  const states: string[] = [];
  const reasons: string[] = [];
  const recoveries: unknown[] = [];
  const flow = createMeetingFlow({
    executable: "fixture",
    stateDir: "fixture",
    origin,
    session: () => session,
    selectedNoteId: () => "note-1",
    createHost: () => helper as unknown as CaptureHelperHost,
    onState: (state, message) => states.push(message ? `${state}:${message}` : state),
    onRecoveryNeeded: (failure) => recoveries.push(failure),
    log: (line) => reasons.push(line),
  });
  await flow.start("note-1");
  NodeAssert.equal(states.at(-1), "recording");

  helper.emit("capture.audio.stalled", { silentSeconds: 12 });
  helper.emit("disconnected");
  await tick();

  NodeAssert.equal(
    suspended.mock.callCount(),
    1,
    "the dead capture is suspended, its journal kept",
  );
  NodeAssert.deepEqual(recoveries, [{ recordingId, reason: "audio_stalled" }]);
  NodeAssert.equal(states.at(-1)?.startsWith("error"), true, "and the failure is published");
  NodeAssert.ok(
    reasons.some((line) => line.includes("stopped delivering frames")),
    "the reason is in the log",
  );

  helper.emit("capture.audio.stalled", { silentSeconds: 40 });
  await tick();
  NodeAssert.equal(suspended.mock.callCount(), 1);
  NodeAssert.equal(recoveries.length, 1);
  await flow.dispose();
});

NodeTest.test("latches a stall during the post-start identity check", async (t) => {
  const recordingId = "00000000-0000-4000-8000-0000000000ac";
  const helper = Object.assign(new NodeEvents.EventEmitter(), {
    request: async () => ({ status: "ok" }),
    stop: async () => {},
  });
  const identityCheckStarted = Promise.withResolvers<void>();
  const identityCheck = Promise.withResolvers<void>();
  let acknowledged = false;
  t.mock.method(MeetingChunkRecording.prototype, "recover", async () => {});
  t.mock.method(
    MeetingChunkRecording.prototype,
    "start",
    async (
      _noteId: string,
      _scope?: string,
      _signal?: AbortSignal,
      startup?: Parameters<MeetingChunkRecording["start"]>[3],
    ) => {
      acknowledged = true;
      await startup?.authorize();
    },
  );
  t.mock.method(MeetingChunkRecording.prototype, "currentRecording", () => ({
    clientRecordingId: recordingId,
  }));
  const suspended = t.mock.method(MeetingChunkRecording.prototype, "suspend", async () => {});
  const session = {
    async fetch() {
      if (acknowledged) {
        identityCheckStarted.resolve();
        await identityCheck.promise;
      }
      return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
    },
  };
  const states: string[] = [];
  const recoveries: unknown[] = [];
  const flow = createMeetingFlow({
    executable: "fixture",
    stateDir: "fixture",
    origin,
    session: () => session,
    selectedNoteId: () => "note-1",
    createHost: () => helper as unknown as CaptureHelperHost,
    onState: (state) => states.push(state),
    onRecoveryNeeded: (failure) => recoveries.push(failure),
  });
  try {
    const starting = flow.start("note-1");
    await identityCheckStarted.promise;
    helper.emit("capture.audio.stalled", { silentSeconds: 12 });
    NodeAssert.deepEqual(recoveries, []);
    identityCheck.resolve();
    await starting;
    NodeAssert.deepEqual(states, ["starting", "error"]);
    NodeAssert.deepEqual(recoveries, [{ recordingId, reason: "audio_stalled" }]);
    NodeAssert.equal(suspended.mock.callCount(), 1);
  } finally {
    identityCheck.resolve();
    await flow.dispose();
  }
});

const disconnectReason =
  "capture: the capture helper disconnected; keeping the recording for recovery";

async function disconnectFixture(
  t: NodeTest.TestContext,
  {
    systemAudio = false,
    speakerTarget,
    fetch: fetchOverride,
    interim = false,
    onRevoked,
    presentTranscribingPolicy,
    captureStartedAtUnixMs,
  }: {
    systemAudio?: boolean;
    speakerTarget?: Parameters<typeof createMeetingFlow>[0]["speakerTarget"];
    fetch?: (url: string, init?: RequestInit) => Promise<Response | undefined>;
    interim?: boolean;
    captureStartedAtUnixMs?: number;
    onRevoked?: () => void;
    presentTranscribingPolicy?: Parameters<
      typeof createMeetingFlow
    >[0]["presentTranscribingPolicy"];
  } = {},
) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-disconnect-"));
  const audio = Buffer.alloc(46);
  audio.write("RIFF");
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(16000, 24);
  audio.writeUInt32LE(32000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(2, 40);
  audio.writeInt16LE(100, 44);

  const starts: string[] = [];
  const captureTargets: unknown[] = [];
  const stopRequests: string[] = [];
  const helper = Object.assign(new NodeEvents.EventEmitter(), {
    async request(method: string, params: Record<string, unknown>) {
      if (method === "capture.audio.start") {
        const { outputDir } = params;
        NodeAssert.ok(typeof outputDir === "string");
        starts.push(outputDir);
        captureTargets.push(params.speakerTarget);
        await NodeFSP.writeFile(NodePath.join(outputDir, "microphone-0.part"), audio);
      } else if (method === "capture.audio.stop") {
        stopRequests.push(method);
        if (disconnected) throw new Error("Capture helper disconnected");
        disconnect();
      } else {
        throw new Error(`Unexpected helper request ${method}`);
      }
      return { status: "ok", captureStartedAtUnixMs };
    },
    async stop() {
      disconnect();
    },
    async terminateSession() {},
  });
  let disconnected = false;
  const disconnect = () => {
    disconnected = true;
    helper.emit("disconnected");
  };
  const uploads: [FormDataEntryValue | null, FormDataEntryValue | null][] = [];
  const finishes: unknown[] = [];
  const session = {
    async fetch(url: string, init?: RequestInit) {
      const override = await fetchOverride?.(url, init);
      if (override) return override;
      const pathname = new URL(url).pathname;
      if (pathname === "/_agent-native/auth/session")
        return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
      if (pathname === "/_agent-native/actions/get-meeting-recording-status")
        return new Response(null, { status: 404 });
      if (pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
        uploads.push([init.body.get("clientRecordingId"), init.body.get("track")]);
        return Response.json({ ok: true });
      }
      if (pathname === "/_agent-native/actions/finish-meeting-recording") {
        finishes.push(JSON.parse(String(init?.body)));
        return Response.json({ status: "completed" });
      }
      throw new Error(`Unexpected request ${pathname}`);
    },
  };
  const states: string[] = [];
  const reasons: string[] = [];
  const recovery = Promise.withResolvers<void>();
  const onRecoveryNeeded = t.mock.fn<
    NonNullable<Parameters<typeof createMeetingFlow>[0]["onRecoveryNeeded"]>
  >(() => recovery.resolve());
  const makeFlow = () =>
    createMeetingFlow({
      executable: "fixture",
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => "note-1",
      captureSources: () => ({ systemAudio }),
      ...(speakerTarget ? { speakerTarget } : {}),
      createHost: () => helper as unknown as CaptureHelperHost,
      ...(interim ? { onTranscript() {} } : {}),
      onState: (state) => states.push(state),
      onRecoveryNeeded,
      ...(onRevoked ? { onRevoked } : {}),
      ...(presentTranscribingPolicy ? { presentTranscribingPolicy } : {}),
      log: (line) => reasons.push(line),
    });
  const flow = makeFlow();
  t.after(async () => {
    try {
      await flow.dispose();
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
  return {
    audio,
    disconnect,
    finishes,
    flow,
    makeFlow,
    helper,
    onRecoveryNeeded,
    reasons,
    recovered: recovery.promise,
    starts,
    captureTargets,
    stateDir: directory,
    stopRequests,
    states,
    uploads,
  };
}

NodeTest.test(
  "keeps healthy capture after permission loss and finishes the surviving track",
  async (t) => {
    const f = await disconnectFixture(t, { systemAudio: true });
    await f.flow.start("note-1");
    const directory = f.starts[0]!;
    const recordingId = NodePath.basename(directory);
    f.helper.emit("accessibility-permission-changed", false);
    f.helper.emit("system-audio-tcc-permission-changed", false);
    for (let second = 2; second <= 14; second += 2) {
      f.helper.emit("capture.audio.level", { source: "microphone", level: 0 });
      f.helper.emit("capture.audio.level", { source: "system", level: 0 });
      t.mock.timers.tick(2000);
    }
    NodeAssert.equal(f.states.at(-1), "recording");
    NodeAssert.equal(f.onRecoveryNeeded.mock.callCount(), 0);

    f.helper.emit("capture.audio.stalled", { source: "system", silentSeconds: 12 });
    f.helper.emit("capture.audio.stalled", { source: "system", silentSeconds: 14 });
    await f.recovered;
    NodeAssert.deepEqual(
      f.onRecoveryNeeded.mock.calls.map(({ arguments: args }) => args),
      [[{ recordingId, reason: "audio_stalled", source: "system" }]],
    );
    const { manifest } = await MeetingChunkStore.load(directory);
    NodeAssert.equal(manifest.interrupted, true);
    NodeAssert.deepEqual(manifest.chunks, [
      { track: "microphone", seq: 0, samples: 1, uploaded: false },
    ]);
    await f.flow.stop();
    NodeAssert.deepEqual(f.uploads, [[recordingId, "microphone"]]);
    NodeAssert.deepEqual(f.finishes, [
      {
        documentId: "note-1",
        clientRecordingId: recordingId,
        chunkCounts: { microphone: 1, system: 0 },
      },
    ]);
    NodeAssert.equal(f.states.at(-1), "ready");
    await NodeAssert.rejects(NodeFSP.stat(directory), /ENOENT/);
  },
);

NodeTest.test(
  "keeps recording through a healthy route change and recovers once on a route stall",
  async (t) => {
    const f = await disconnectFixture(t, { systemAudio: true });
    await f.flow.start("note-1");
    const directory = f.starts[0]!;
    const recordingId = NodePath.basename(directory);
    f.helper.emit("active-input-device-changed", "working-input");
    await NodeFSP.writeFile(NodePath.join(directory, "system-0.part"), f.audio);
    for (let second = 2; second <= 14; second += 2) {
      f.helper.emit("capture.audio.level", { source: "microphone", level: 0 });
      f.helper.emit("capture.audio.level", { source: "system", level: 0 });
      t.mock.timers.tick(2000);
    }
    NodeAssert.equal(f.states.at(-1), "recording");
    NodeAssert.equal(f.onRecoveryNeeded.mock.callCount(), 0);

    f.helper.emit("active-input-device-changed", "stalled-input");
    for (let second = 2; second <= 14; second += 2) {
      f.helper.emit("capture.audio.level", { source: "system", level: 0 });
      t.mock.timers.tick(2000);
    }
    f.helper.emit("capture.audio.stalled", { source: "microphone", silentSeconds: 12 });
    f.helper.emit("capture.audio.stalled", { source: "system", silentSeconds: 12 });
    await f.recovered;
    NodeAssert.deepEqual(
      f.onRecoveryNeeded.mock.calls.map(({ arguments: args }) => args),
      [[{ recordingId, reason: "audio_stalled", source: "microphone" }]],
    );
    NodeAssert.deepEqual(f.starts, [directory]);
    await f.flow.stop();
    NodeAssert.deepEqual(f.uploads, [
      [recordingId, "microphone"],
      [recordingId, "system"],
    ]);
    NodeAssert.equal(f.states.at(-1), "ready");
  },
);

NodeTest.test(
  "a capture helper disconnect during a recording pauses it for recovery once",
  async (t) => {
    const fixture = await disconnectFixture(t);
    await fixture.flow.start("note-1");
    NodeAssert.equal(fixture.states.at(-1), "recording");
    NodeAssert.equal(fixture.starts.length, 1);

    fixture.disconnect();
    NodeAssert.ok(fixture.reasons.includes(disconnectReason));
    fixture.disconnect();
    fixture.helper.emit("capture.audio.stalled");
    await fixture.recovered;

    NodeAssert.deepEqual(
      fixture.reasons.filter((line) => line.startsWith("capture:")),
      [disconnectReason],
    );
    NodeAssert.equal(fixture.onRecoveryNeeded.mock.callCount(), 1);
    NodeAssert.equal(fixture.starts.length, 1);
    const store = await MeetingChunkStore.load(fixture.starts[0]!);
    NodeAssert.equal(store.manifest.interrupted, true);
    NodeAssert.deepEqual(store.manifest.chunks, [
      { track: "microphone", seq: 0, samples: 1, uploaded: false },
    ]);
    NodeAssert.deepEqual(
      await NodeFSP.readFile(NodePath.join(store.directory, "microphone-0-1.wav")),
      fixture.audio,
    );
  },
);

NodeTest.test("a helper disconnect after the recording stopped is ignored", async (t) => {
  const fixture = await disconnectFixture(t);
  await fixture.flow.start("note-1");
  NodeAssert.equal(fixture.helper.listenerCount("disconnected"), 1);

  await fixture.flow.stop();
  fixture.disconnect();

  NodeAssert.equal(fixture.helper.listenerCount("disconnected"), 0);
  NodeAssert.deepEqual(fixture.states, ["starting", "recording", "stopping", "ready"]);
  NodeAssert.equal(fixture.onRecoveryNeeded.mock.callCount(), 0);
  NodeAssert.equal(fixture.reasons.includes(disconnectReason), false);
});

NodeTest.test(
  "revokes once, drops identity A audio, and never uploads it under identity B",
  async (t) => {
    for (const boundary of ["sign-out", "account switch"] as const) {
      await t.test(boundary, async (t) => {
        let account: string | null = "A";
        const requests: string[] = [];
        const uploading = Promise.withResolvers<AbortSignal>();
        const aborted = Promise.withResolvers<void>();
        const fixture = await disconnectFixture(t, {
          async fetch(url, init) {
            const route = new URL(url).pathname;
            if (route === "/_agent-native/auth/session")
              return Response.json(
                account && { email: `${account}@example.invalid`, userId: account, orgId: "org" },
              );
            requests.push(`${account}:${route}`);
            if (route === "/_agent-native/actions/begin-meeting-recording")
              return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
            if (route === "/api/meeting-recording" && account === "A") {
              const signal = init!.signal!;
              uploading.resolve(signal);
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener(
                  "abort",
                  () => {
                    aborted.resolve();
                    reject(signal.reason);
                  },
                  { once: true },
                );
              });
            }
          },
          interim: boundary === "account switch",
        });
        await fixture.flow.start();
        const directory = fixture.starts[0]!;
        await NodeFSP.rename(
          NodePath.join(directory, "microphone-0.part"),
          NodePath.join(directory, "microphone-0-1.wav"),
        );
        t.mock.timers.tick(0);
        const signal = await uploading.promise;
        account = boundary === "sign-out" ? null : "B";
        if (boundary === "account switch") {
          t.mock.timers.tick(30_000);
          await aborted.promise;
        }
        await Promise.all([fixture.flow.cancel(), fixture.flow.cancel()]);
        NodeAssert.equal(signal.aborted, true);
        NodeAssert.equal(fixture.stopRequests.length, 1);
        NodeAssert.equal(
          fixture.reasons.filter((line) => line === "cleanup: discarding the recording").length,
          1,
        );
        if (boundary === "sign-out") {
          await NodeAssert.rejects(NodeFSP.stat(directory), { code: "ENOENT" });
        } else {
          NodeAssert.deepEqual(await NodeFSP.readdir(directory), ["manifest.json"]);
          const { manifest } = await MeetingChunkStore.load(directory);
          NodeAssert.equal(manifest.interimRegistration, "discard");
          NodeAssert.deepEqual(manifest.chunks, []);
        }
        account = "B";
        await fixture.flow.recover(JSON.stringify(["B", "org"]));
        NodeAssert.deepEqual(requests, [
          ...(boundary === "account switch"
            ? ["A:/_agent-native/actions/begin-meeting-recording"]
            : []),
          "A:/api/meeting-recording",
        ]);
        NodeAssert.equal(fixture.starts.length, 1);
      });
    }
  },
);

NodeTest.test(
  "confirmed account change discards local audio even if the old upload ignores abort",
  async (t) => {
    const uploading = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<Response>();
    const revoked = Promise.withResolvers<void>();
    let revocations = 0;
    let account = "user";
    const fixture = await disconnectFixture(t, {
      async fetch(url, init) {
        const route = new URL(url).pathname;
        if (route === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: account, orgId: "org" });
        if (route === "/api/meeting-recording") {
          uploading.resolve(init!.signal!);
          return response.promise;
        }
      },
      onRevoked() {
        revocations++;
        revoked.resolve();
      },
    });
    await fixture.flow.start();
    const directory = fixture.starts[0]!;
    await NodeFSP.rename(
      NodePath.join(directory, "microphone-0.part"),
      NodePath.join(directory, "microphone-0-1.wav"),
    );
    t.mock.timers.tick(0);
    const signal = await uploading.promise;
    try {
      await fixture.flow.holdOffRecord(NodePath.basename(directory));
      await NodeFSP.writeFile(NodePath.join(directory, "microphone-1.part"), fixture.audio);
      account = "other";
      t.mock.timers.tick(30_000);
      await tick();
      NodeAssert.equal(signal.aborted, true);
      NodeAssert.equal(revocations, 1);
      NodeAssert.equal(fixture.stopRequests.length, 1);
      await revoked.promise;
      await fixture.flow.cancel();
      NodeAssert.equal(fixture.stopRequests.length, 1);
      await NodeAssert.rejects(NodeFSP.stat(directory), { code: "ENOENT" });
    } finally {
      response.resolve(Response.json({ ok: true }));
    }
  },
);

NodeTest.test(
  "forced quit checkpoints a partial tail behind a stalled upload and recovers both chunks",
  async (t) => {
    const uploading = Promise.withResolvers<AbortSignal>();
    const blockedUpload = Promise.withResolvers<Response>();
    const flushStarted = Promise.withResolvers<void>();
    let blockUpload = true;
    let finishes = 0;
    const fixture = await disconnectFixture(t, {
      async fetch(url, init) {
        const route = new URL(url).pathname;
        if (route === "/api/meeting-recording" && blockUpload) {
          uploading.resolve(init!.signal!);
          return blockedUpload.promise;
        }
        if (route === "/_agent-native/actions/finish-meeting-recording") finishes++;
      },
    });
    const schedule = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay?: number) => {
      const timer = schedule(callback, delay);
      if (delay === 2_000) flushStarted.resolve();
      return timer;
    });
    await fixture.flow.start();
    const directory = fixture.starts[0]!;
    const recordingId = NodePath.basename(directory);
    const firstChunk = Buffer.alloc(44 + 160_000 * 2);
    fixture.audio.copy(firstChunk);
    firstChunk.writeUInt32LE(firstChunk.length - 8, 4);
    firstChunk.writeUInt32LE(firstChunk.length - 44, 40);
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-160000.wav"), firstChunk);
    await NodeFSP.unlink(NodePath.join(directory, "microphone-0.part"));
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-1.part"), fixture.audio);
    t.mock.timers.tick(0);
    const signal = await uploading.promise;
    const quit = fixture.flow.prepareForcedQuit();
    try {
      NodeAssert.equal(fixture.flow.prepareForcedQuit(), quit);
      await NodeAssert.rejects(fixture.flow.start(), /Meeting session changed/);
      await flushStarted.promise;
      const store = await MeetingChunkStore.load(directory);
      NodeAssert.equal(store.manifest.finalized, true);
      NodeAssert.deepEqual(store.manifest.chunks, [
        { track: "microphone", seq: 0, samples: 160_000, uploaded: false },
        { track: "microphone", seq: 1, samples: 1, uploaded: false },
      ]);
      t.mock.timers.tick(1_999);
      NodeAssert.equal(signal.aborted, false);
      t.mock.timers.tick(1);
      await quit;
      NodeAssert.equal(signal.aborted, true);
      NodeAssert.deepEqual(
        await NodeFSP.readFile(store.file(store.manifest.chunks[0]!)),
        firstChunk,
      );
      NodeAssert.deepEqual(
        await NodeFSP.readFile(store.file(store.manifest.chunks[1]!)),
        fixture.audio,
      );
    } finally {
      blockedUpload.resolve(Response.json({ ok: true }));
    }
    NodeAssert.equal(fixture.stopRequests.length, 1);
    blockUpload = false;
    const restarted = fixture.makeFlow();
    try {
      await restarted.recover(fixtureIdentity);
      await restarted.recover(fixtureIdentity);
      NodeAssert.equal(finishes, 1);
      NodeAssert.deepEqual(fixture.uploads, [
        [recordingId, "microphone"],
        [recordingId, "microphone"],
      ]);
      NodeAssert.equal(fixture.starts.length, 1);
      await NodeAssert.rejects(NodeFSP.stat(directory), { code: "ENOENT" });
    } finally {
      await restarted.dispose();
    }
  },
);

NodeTest.test("forced quit recovers only the audio before a pending off-record hold", async (t) => {
  let offline = true;
  const fixture = await disconnectFixture(t, {
    async fetch(url) {
      if (new URL(url).pathname === "/api/meeting-recording" && offline) throw new Error("Offline");
    },
  });
  const flushing = Promise.withResolvers<void>();
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay?: number) => {
    const timer = schedule(callback, delay);
    if (delay === 2_000) flushing.resolve();
    return timer;
  });
  await fixture.flow.start();
  const directory = fixture.starts[0]!;
  const recordingId = NodePath.basename(directory);
  const part = NodePath.join(directory, "microphone-0.part");
  await fixture.flow.holdOffRecord(recordingId);
  const extended = Buffer.concat([fixture.audio, Buffer.from([0xff, 0x7f])]);
  extended.writeUInt32LE(extended.length - 8, 4);
  extended.writeUInt32LE(extended.length - 44, 40);
  await NodeFSP.writeFile(part, extended);
  await NodeFSP.writeFile(NodePath.join(directory, "microphone-1.part"), fixture.audio);

  const quit = fixture.flow.prepareForcedQuit();
  await flushing.promise;
  t.mock.timers.tick(2_000);
  await quit;
  const store = await MeetingChunkStore.load(directory);
  NodeAssert.equal(store.manifest.finalized, true);
  NodeAssert.deepEqual(store.manifest.offRecord, { microphone: 1, system: 0 });
  NodeAssert.deepEqual(store.manifest.chunks, [
    { track: "microphone", seq: 0, samples: 1, uploaded: false },
  ]);
  NodeAssert.deepEqual((await NodeFSP.readdir(directory)).sort(), [
    "manifest.json",
    "microphone-0-1.wav",
  ]);
  NodeAssert.deepEqual(
    await NodeFSP.readFile(store.file(store.manifest.chunks[0]!)),
    fixture.audio,
  );

  const restarted = fixture.makeFlow();
  try {
    offline = false;
    NodeAssert.equal(await restarted.recover(fixtureIdentity), "off_record_requested");
    NodeAssert.deepEqual(fixture.uploads, [[recordingId, "microphone"]]);
    NodeAssert.deepEqual(fixture.finishes, [
      {
        documentId: "note-1",
        clientRecordingId: recordingId,
        chunkCounts: { microphone: 1, system: 0 },
        reason: "off_record_requested",
      },
    ]);
  } finally {
    await restarted.dispose();
  }
});

NodeTest.test("forced quit stops waiting for a stuck local audio checkpoint", async (t) => {
  const fixture = await disconnectFixture(t);
  const checkpointStarted = Promise.withResolvers<void>();
  const checkpoint = Promise.withResolvers<void>();
  t.mock.method(MeetingChunkStore.prototype, "discover", async () => {
    checkpointStarted.resolve();
    await checkpoint.promise;
  });
  await fixture.flow.start();
  let settled = false;
  const quit = fixture.flow.prepareForcedQuit().then(() => {
    settled = true;
  });
  try {
    await checkpointStarted.promise;
    t.mock.timers.tick(8_000);
    await tick();
    NodeAssert.equal(settled, true);
    NodeAssert.equal(fixture.stopRequests.length, 1);
    NodeAssert.deepEqual(fixture.helper.eventNames(), []);
    NodeAssert.equal((await MeetingChunkStore.load(fixture.starts[0]!)).manifest.finalized, false);
  } finally {
    checkpoint.resolve();
    await quit;
  }
});

NodeTest.test("forced quit stops waiting for a stuck capture helper teardown", async (t) => {
  const fixture = await disconnectFixture(t);
  const stopping = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  t.mock.method(fixture.helper, "stop", () => {
    stopping.resolve();
    return stopped.promise;
  });
  await fixture.flow.start();
  let settled = false;
  const quit = fixture.flow.prepareForcedQuit().then(() => {
    settled = true;
  });
  try {
    await stopping.promise;
    t.mock.timers.tick(6_000);
    await tick();
    NodeAssert.equal(settled, true);
    NodeAssert.equal(fixture.stopRequests.length, 1);
  } finally {
    stopped.resolve();
    await quit;
  }
});

NodeTest.test("a failed local checkpoint is retried on the same stopped capture", async (t) => {
  const fixture = await disconnectFixture(t);
  await fixture.flow.start();
  const discover = MeetingChunkStore.prototype.discover;
  let attempts = 0;
  t.mock.method(
    MeetingChunkStore.prototype,
    "discover",
    function (this: MeetingChunkStore, recoverParts: boolean) {
      if (recoverParts && ++attempts === 1)
        return Promise.reject(new Error("Checkpoint write failed"));
      return discover.call(this, recoverParts);
    },
  );
  await NodeAssert.rejects(fixture.flow.stop(), /Checkpoint write failed/);
  const lease = t.mock.method(MeetingChunkStore, "waitForLease", () =>
    Promise.reject(new Error("The stopped capture does not need to acquire a recovery lease")),
  );
  await fixture.flow.stop();
  NodeAssert.equal(lease.mock.callCount(), 0);
  NodeAssert.equal(attempts, 2);
  NodeAssert.equal(fixture.stopRequests.length, 1);
  await NodeAssert.rejects(NodeFSP.stat(fixture.starts[0]!), { code: "ENOENT" });
});

NodeTest.test("another account's journal lease cannot block recovery", async (t) => {
  const fixture = await disconnectFixture(t);
  await fixture.flow.start();
  await fixture.flow.dispose();
  const lease = t.mock.method(MeetingChunkStore, "waitForLease", async () => {});
  const other = createMeetingFlow({
    executable: "fixture",
    stateDir: fixture.stateDir,
    origin,
    session: () => session,
    selectedNoteId: () => null,
    onState() {},
  });
  const session = {
    fetch: async (url: string) => {
      NodeAssert.equal(new URL(url).pathname, "/_agent-native/auth/session");
      return Response.json({ email: "other@example.invalid", userId: "other", orgId: "org" });
    },
  };
  try {
    await other.recover(JSON.stringify(["other", "org"]));
    NodeAssert.equal(lease.mock.callCount(), 0);
    await NodeFSP.stat(fixture.starts[0]!);
  } finally {
    await other.dispose();
  }
});

NodeTest.test("closing after a timed-out quit finish preserves the pending journal", async (t) => {
  const uploading = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<Response>();
  const fixture = await disconnectFixture(t, {
    async fetch(url, init) {
      if (new URL(url).pathname !== "/api/meeting-recording") return;
      const signal = init!.signal!;
      uploading.resolve(signal);
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        void response.promise.then(resolve);
      });
    },
  });
  await fixture.flow.start();
  const stopping = fixture.flow.stop().catch(() => undefined);
  const signal = await uploading.promise;
  const closing = fixture.flow.dispose();
  try {
    await tick();
    NodeAssert.equal(signal.aborted, true);
    await closing;
    const store = await MeetingChunkStore.load(fixture.starts[0]!);
    NodeAssert.equal(store.manifest.finalized, true);
    NodeAssert.equal(store.manifest.chunks.at(0)?.uploaded, false);
    NodeAssert.equal(fixture.stopRequests.length, 1);
  } finally {
    response.resolve(Response.json({ ok: true }));
    await Promise.allSettled([stopping, closing]);
  }
});

function fixtureHost(executable: string, stateDir: string): CaptureHelperHost {
  return new CaptureHelperHost(executable, stateDir, {
    spawn: (socket, token) =>
      NodeChildProcess.spawn(executable, ["--socket", socket, "--fake-capture"], {
        env: { ...process.env, CAPTURE_HELPER_TOKEN: token },
        stdio: "ignore",
      }),
  });
}

for (const systemAudio of [true, false])
  NodeTest.test(
    systemAudio
      ? "synthetic meeting uploads both tracks and finishes the note"
      : "synthetic microphone-only meeting uploads no system audio",
    { skip: !executable },
    async () => {
      const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-flow-"));
      const states: string[] = [];
      const chunks: { track: string; seq: number; duration: number; recording: string }[] = [];
      const recordingSessions: {
        documentId: string;
        clientRecordingId: string;
        captureStartedAtUnixMs?: number;
      }[] = [];
      let finish: Record<string, unknown> | undefined;
      const firstUpload = Promise.withResolvers<void>();
      const session = {
        async fetch(url: string, init?: RequestInit): Promise<Response> {
          const parsed = new URL(url);
          NodeAssert.equal(parsed.origin, origin);
          if (parsed.pathname === "/_agent-native/auth/session")
            return Response.json({
              email: "fixture@example.invalid",
              userId: "user",
              orgId: "org",
            });
          NodeAssert.equal(init?.method, "POST");
          NodeAssert.equal(init?.credentials, "include");
          NodeAssert.equal(init?.redirect, "error");
          NodeAssert.equal(new Headers(init?.headers).get("X-Agent-Native-CSRF"), "1");
          if (parsed.pathname === "/api/meeting-recording") {
            NodeAssert.ok(init.body instanceof FormData);
            const form = init.body;
            NodeAssert.equal(form.get("documentId"), "note-1");
            const track = form.get("track");
            const recording = form.get("clientRecordingId");
            const file = form.get("file");
            NodeAssert.ok(track === "microphone" || track === "system");
            if (typeof recording !== "string") throw new Error("Missing recording ID");
            NodeAssert.ok(file instanceof Blob);
            NodeAssert.equal(file.type, "audio/wav");
            NodeAssert.ok(file.size > 44 && file.size <= 4 * 1024 * 1024);
            const seq = Number(form.get("seq"));
            NodeAssert.equal(
              Number(form.get("startOffsetMs")),
              seq === 0 ? 0 : 10000 + (seq - 1) * 60000,
            );
            chunks.push({ track, seq, duration: Number(form.get("durationMs")), recording });
            if (seq === 0) firstUpload.resolve();
            return Response.json({ ok: true });
          }
          NodeAssert.equal(parsed.pathname, "/_agent-native/actions/finish-meeting-recording");
          if (typeof init.body !== "string") throw new Error("Missing finish body");
          finish = JSON.parse(init.body) as Record<string, unknown>;
          return Response.json({ status: "completed" });
        },
      };
      const flow = createMeetingFlow({
        executable: executable!,
        stateDir: directory,
        origin,
        session: () => session,
        selectedNoteId: () => "note-1",
        captureSources: () => ({ systemAudio }),
        onState: (state) => states.push(state),
        onRecordingSession: (session) => recordingSessions.push(session),
        createHost: fixtureHost,
      });
      try {
        await flow.start("note-1");
        await firstUpload.promise;
        NodeAssert.equal(states.at(-1), "recording");
        NodeAssert.equal(chunks[0]?.duration, 10000);
        await flow.stop();
        NodeAssert.equal(chunks.length, systemAudio ? 6 : 3);
        for (const track of systemAudio ? ["microphone", "system"] : ["microphone"]) {
          const items = chunks
            .filter((chunk) => chunk.track === track)
            .sort((a, b) => a.seq - b.seq);
          NodeAssert.deepEqual(
            items.map((chunk) => chunk.seq),
            [0, 1, 2],
          );
          NodeAssert.deepEqual(
            items.map((chunk) => chunk.duration),
            [10000, 60000, 51000],
          );
        }
        NodeAssert.equal(new Set(chunks.map((chunk) => chunk.recording)).size, 1);
        NodeAssert.equal(recordingSessions.length, 1);
        NodeAssert.equal(recordingSessions[0]?.documentId, "note-1");
        NodeAssert.equal(recordingSessions[0]?.clientRecordingId, chunks[0]?.recording);
        NodeAssert.ok(chunks[0]);
        NodeAssert.deepEqual(finish, {
          documentId: "note-1",
          clientRecordingId: chunks[0].recording,
          chunkCounts: systemAudio ? { microphone: 3, system: 3 } : { microphone: 3, system: 0 },
        });
        NodeAssert.ok(states.includes("recording"));
        NodeAssert.equal(states.at(-1), "ready");
        NodeAssert.ok(
          !(await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
            /\.(wav|part)$/.test(name),
          ),
        );
      } finally {
        await flow.dispose();
        await NodeFSP.rm(directory, { recursive: true, force: true });
      }
    },
  );

NodeTest.test(
  "account switch stops capture and removes pending fixture audio",
  { skip: !executable, timeout: 5000 },
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-switch-"));
    let account = "one";
    const states: string[] = [];
    let resolveError!: () => void;
    const error = new Promise<void>((resolve) => {
      resolveError = resolve;
    });
    const session = {
      async fetch(url: string): Promise<Response> {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: account, orgId: "org" });
        NodeAssert.equal(pathname, "/api/meeting-recording");
        return Response.json({ ok: true });
      },
    };
    const flow = createMeetingFlow({
      executable: executable!,
      stateDir: directory,
      origin,
      session: () => session,
      selectedNoteId: () => "note-1",
      onState: (state) => {
        states.push(state);
        if (state === "error") resolveError();
      },
      createHost: fixtureHost,
    });
    try {
      await flow.start();
      account = "two";
      await error;
      NodeAssert.ok(states.includes("recording"));
      NodeAssert.ok(
        !(await NodeFSP.readdir(directory, { recursive: true })).some((name) =>
          /\.(wav|part)$/.test(name),
        ),
      );
    } finally {
      await flow.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

async function interruptedJournal(stateDir: string, scope: string, documentId: string) {
  const id = NodeCrypto.randomUUID();
  const directory = NodePath.join(
    stateDir,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update("meeting-notes-2").digest("hex"),
    id,
  );
  await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true });
  const chunk = { track: "microphone" as const, seq: 0, samples: 16000, uploaded: false };
  const store = await MeetingChunkStore.create(directory, {
    version: 1,
    id,
    documentId,
    scope,
    appId: "meeting-notes-2",
    baseUrl: origin,
    finalized: false,
    systemAudio: false,
    chunks: [chunk],
  });
  await NodeFSP.writeFile(store.file(chunk), Buffer.alloc(44 + 32000));
  return directory;
}

const fixtureIdentity = JSON.stringify(["user", "org"]);

NodeTest.test(
  "an interrupted recording uploads and finishes on recovery without starting capture",
  async () => {
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-recover-"));
    const interrupted = await interruptedJournal(stateDir, fixtureIdentity, "crashed-note");
    const otherAccount = await interruptedJournal(
      stateDir,
      JSON.stringify(["someone-else", "org"]),
      "other-note",
    );
    const requests: string[] = [];
    const session = {
      async fetch(url: string, init?: RequestInit): Promise<Response> {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        if (pathname === "/api/meeting-recording") {
          requests.push(`upload:${(init!.body as FormData).get("documentId")}`);
          return Response.json({ ok: true });
        }
        if (pathname === "/_agent-native/actions/finish-meeting-recording") {
          requests.push(`finish:${JSON.parse(String(init?.body)).documentId}`);
          return Response.json({ status: "completed" });
        }
        throw new Error(`Unexpected request ${pathname}`);
      },
    };
    const states: string[] = [];
    let hosts = 0;
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState: (state) => states.push(state),
      createHost: () => {
        hosts++;
        throw new Error("capture helper spawned");
      },
    });
    try {
      await flow.recover(JSON.stringify(["previous-owner", "org"]));
      NodeAssert.deepEqual(requests, [], "another account's launch recovers nothing");
      await flow.recover(fixtureIdentity);
      NodeAssert.deepEqual(requests, ["upload:crashed-note", "finish:crashed-note"]);
      await NodeAssert.rejects(NodeFSP.stat(interrupted), { code: "ENOENT" });
      NodeAssert.ok(await NodeFSP.stat(NodePath.join(otherAccount, "manifest.json")));
      NodeAssert.equal(hosts, 0);
      NodeAssert.deepEqual(states, []);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(stateDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a refused identity check during startup recovery preserves the journal",
  async () => {
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-recover-"));
    const directory = await interruptedJournal(stateDir, fixtureIdentity, "crashed-note");
    let checks = 0;
    const calls: string[] = [];
    const session = {
      async fetch(url: string) {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session") {
          if (++checks >= 3) return new Response(null, { status: 403 });
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        }
        throw new Error(`Unexpected request ${pathname}`);
      },
    };
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir,
      origin,
      session: () => session,
      selectedNoteId: () => "note-1",
      onState() {},
      createHost: () =>
        ({
          async request(method: string) {
            calls.push(method);
            return { status: "ok" };
          },
          async stop() {},
        }) as unknown as CaptureHelperHost,
    });
    const store = await MeetingChunkStore.load(directory);
    await store.uploaded(store.manifest.chunks[0]!);
    try {
      await NodeAssert.rejects(flow.start(), { name: "MeetingIdentityRefusedError" });
      NodeAssert.deepEqual(calls, []);
      const { manifest } = await MeetingChunkStore.load(directory);
      NodeAssert.deepEqual(
        manifest.chunks.map(({ uploaded }) => uploaded),
        [true],
      );
    } finally {
      await flow.dispose();
      await NodeFSP.rm(stateDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a start during launch recovery stops it and recovers the journal once before capturing",
  async () => {
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-recover-"));
    await interruptedJournal(stateDir, fixtureIdentity, "crashed-note");
    const events: string[] = [];
    let uploading = 0;
    let overlapped = false;
    const firstUpload = Promise.withResolvers<void>();
    const overlap = Promise.withResolvers<void>();
    const session = {
      async fetch(url: string, init?: RequestInit): Promise<Response> {
        const pathname = new URL(url).pathname;
        if (pathname === "/_agent-native/auth/session")
          return Response.json({ email: "fixture@example.invalid", userId: "user", orgId: "org" });
        if (pathname === "/_agent-native/actions/get-meeting-note")
          return Response.json({ note: { id: "note-1" } });
        if (pathname === "/api/meeting-recording") {
          if (uploading > 0) {
            overlapped = true;
            overlap.resolve();
          }
          uploading++;
          try {
            if (events.push("upload") === 1) {
              firstUpload.resolve();
              await Promise.race([
                overlap.promise,
                new Promise((_, reject) =>
                  init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), {
                    once: true,
                  }),
                ),
              ]);
            }
            return Response.json({ ok: true });
          } finally {
            uploading--;
          }
        }
        if (pathname === "/_agent-native/actions/finish-meeting-recording") {
          events.push(`finish:${JSON.parse(String(init?.body)).documentId}`);
          return Response.json({ status: "completed" });
        }
        throw new Error(`Unexpected request ${pathname}`);
      },
    };
    const helper = {
      async request(method: string) {
        events.push(method);
        return { status: "ok" };
      },
      async stop() {},
      async terminateSession() {},
    } as unknown as CaptureHelperHost;
    const flow = createMeetingFlow({
      executable: "fixture",
      stateDir,
      origin,
      session: () => session,
      selectedNoteId: () => null,
      onState() {},
      createHost: () => helper,
    });
    try {
      const recovering = flow.recover(fixtureIdentity);
      await firstUpload.promise;
      await flow.startForNote("note-1", fixtureIdentity);
      await recovering;
      NodeAssert.deepEqual(events, [
        "upload",
        "upload",
        "finish:crashed-note",
        "capture.audio.start",
      ]);
      NodeAssert.equal(overlapped, false);
    } finally {
      await flow.dispose();
      await NodeFSP.rm(stateDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "opens no audio source before the scoped policy and consent checks allow it",
  async (t) => {
    const cases = [
      "legacy",
      "allow",
      "block",
      "decline",
      "confirm",
      "changed rule",
      "repeated challenge",
      "stale",
      "missing note",
      "unrelated missing route",
      "stopped registration",
    ] as const;
    for (const outcome of cases) {
      await t.test(outcome, async (t) => {
        const waiting = Promise.withResolvers<void>();
        const decision = Promise.withResolvers<boolean>();
        const requests: Record<string, unknown>[] = [];
        const begins: Record<string, unknown>[] = [];
        const rules: (string | undefined)[] = [];
        const fixture = await disconnectFixture(t, {
          interim: outcome === "block" || outcome === "decline" || outcome === "stale",
          captureStartedAtUnixMs: 1_700_000_000_000,
          async fetch(url, init) {
            if (url.includes("/get-meeting-note?"))
              return Response.json({ note: { id: "note-1" }, role: "owner" });
            if (url.endsWith("/authorize-meeting-recording")) {
              const request = JSON.parse(String(init?.body));
              requests.push(request);
              if (outcome === "legacy") return new Response(null, { status: 404 });
              if (outcome === "missing note")
                return Response.json({ errorCode: "not_found" }, { status: 404 });
              if (outcome === "unrelated missing route")
                return Response.json(
                  { statusMessage: "Cannot find any route matching /internal/policy" },
                  { status: 404 },
                );
              if (outcome === "block") {
                return Response.json(
                  {
                    errorCode: "transcribing_blocked",
                    details: { outcome: "block", rule: "Policy" },
                  },
                  { status: 403 },
                );
              }
              if (
                outcome !== "allow" &&
                outcome !== "stopped registration" &&
                (requests.length === 1 ||
                  ((outcome === "changed rule" || outcome === "repeated challenge") &&
                    requests.length === 2))
              ) {
                return Response.json(
                  {
                    errorCode: "transcribing_confirmation_required",
                    details: {
                      outcome: "confirm",
                      rule: `Policy ${requests.length}`,
                      challenge:
                        outcome === "repeated challenge"
                          ? "challenge-1"
                          : `challenge-${requests.length}`,
                    },
                  },
                  { status: 409 },
                );
              }
              return Response.json({ authorization: "authorized-attempt" });
            }
            if (url.endsWith("/begin-meeting-recording")) {
              begins.push(JSON.parse(String(init?.body)));
              return Response.json({
                recording: {
                  status: "processing",
                  captureStoppedAt:
                    outcome === "stopped registration" ? "2026-11-26T12:00:00Z" : null,
                },
              });
            }
          },
          async presentTranscribingPolicy(note, policy) {
            NodeAssert.equal(note, "note-1");
            rules.push(policy.rule);
            waiting.resolve();
            return rules.length === 1 && decision.promise;
          },
        });
        let current = true;
        const start = fixture.flow.startForNote("note-1", undefined, () => current);
        const result = start.then(
          () => true,
          () => false,
        );
        if (
          outcome !== "legacy" &&
          outcome !== "allow" &&
          outcome !== "missing note" &&
          outcome !== "unrelated missing route" &&
          outcome !== "stopped registration"
        ) {
          await Promise.race([waiting.promise, result]);
          NodeAssert.equal(fixture.starts.length, 0);
          NodeAssert.deepEqual(begins, []);
          NodeAssert.deepEqual(fixture.uploads, []);
          current = outcome !== "stale";
          decision.resolve(outcome !== "decline");
        }
        const allowed = outcome === "legacy" || outcome === "allow" || outcome === "confirm";
        NodeAssert.equal(await result, allowed);
        NodeAssert.equal(
          fixture.starts.length,
          allowed || outcome === "stopped registration" ? 1 : 0,
        );
        const initial = requests[0]!;
        NodeAssert.match(String(initial.clientRecordingId), /^[0-9a-f-]+$/);
        NodeAssert.deepEqual(initial, {
          documentId: "note-1",
          clientRecordingId: initial.clientRecordingId,
        });
        const acknowledgement = { ...initial, acknowledgement: "challenge-1" };
        NodeAssert.deepEqual(
          requests,
          outcome === "confirm" || outcome === "changed rule" || outcome === "repeated challenge"
            ? [initial, acknowledgement]
            : [initial],
        );
        if (outcome === "changed rule") NodeAssert.deepEqual(rules, ["Policy 1", "Policy 2"]);
        if (outcome === "repeated challenge") NodeAssert.deepEqual(rules, ["Policy 1"]);
        NodeAssert.deepEqual(
          begins,
          (allowed && outcome !== "legacy") || outcome === "stopped registration"
            ? [
                {
                  ...initial,
                  policyAuthorization: "authorized-attempt",
                  captureStartedAtUnixMs: 1_700_000_000_000,
                },
              ]
            : [],
        );
        NodeAssert.deepEqual(fixture.uploads, []);
      });
    }
  },
);

NodeTest.test("keeps current Labs preview and upload refusals on the existing path", async (t) => {
  const calls: string[] = [];
  const message = "Confirm before notes are taken for this meeting.";
  const fixture = await disconnectFixture(t, {
    interim: true,
    captureStartedAtUnixMs: 1_700_000_000_000,
    presentTranscribingPolicy: async () => {
      NodeAssert.fail("Current Labs must not open a preflight prompt");
    },
    async fetch(url, init) {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/authorize-meeting-recording")) {
        return Response.json(
          { statusCode: 404, statusMessage: `Cannot find any route matching [POST] ${url}` },
          { status: 404 },
        );
      }
      if (pathname.endsWith("/begin-meeting-recording")) {
        calls.push("begin");
        NodeAssert.deepEqual(JSON.parse(String(init?.body)), {
          documentId: "note-1",
          clientRecordingId: NodePath.basename(fixture.starts[0]!),
          captureStartedAtUnixMs: 1_700_000_000_000,
          transcriptionLanguage: "en",
        });
        return Response.json(
          {
            error: message,
            errorCode: "transcribing_confirmation_required",
            details: { rule: "Ask first.", outcome: "confirm" },
          },
          { status: 409 },
        );
      }
      if (pathname === "/api/meeting-recording") {
        NodeAssert.ok(init?.body instanceof FormData);
        const language = init.body.get("transcriptionLanguage");
        if (language !== null) {
          calls.push(`upload:${language}`);
          return Response.json(
            {
              error: "Invalid recording upload fields",
              errorCode: "invalid_upload",
              retryable: false,
            },
            { status: 400 },
          );
        }
        calls.push("upload");
        return Response.json(
          { error: message, errorCode: "transcribing_confirmation_required", retryable: false },
          { status: 409 },
        );
      }
    },
  });
  await fixture.flow.start();
  const directory = fixture.starts[0]!;
  await NodeFSP.rename(
    NodePath.join(directory, "microphone-0.part"),
    NodePath.join(directory, "microphone-0-1.wav"),
  );
  NodeAssert.deepEqual(calls, ["begin"]);
  NodeAssert.equal(fixture.states.at(-1), "recording");
  NodeAssert.ok(fixture.reasons.some((line) => line.includes("Preview registration failed (409)")));
  await NodeAssert.rejects(fixture.flow.stop(), {
    message: "Meeting chunk upload failed (409): transcribing_confirmation_required",
    status: 409,
    errorCode: "transcribing_confirmation_required",
  });
  NodeAssert.deepEqual(calls, ["begin", "upload:en", "upload"]);
  NodeAssert.equal(fixture.stopRequests.length, 1);
  NodeAssert.deepEqual(fixture.finishes, []);
  const { manifest } = await MeetingChunkStore.load(directory);
  NodeAssert.equal(manifest.chunks[0]?.uploaded, false);
});

NodeTest.test("recovery uploads only after the policy grant was registered", async (t) => {
  for (const registered of [false, true]) {
    await t.test(registered ? "registered" : "registration pending", async (t) => {
      const entered = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      let uploads = 0;
      const f = await disconnectFixture(t, {
        presentTranscribingPolicy: async () => false,
        async fetch(url) {
          const { pathname } = new URL(url);
          if (pathname.endsWith("/authorize-meeting-recording"))
            return Response.json({ authorization: "grant" });
          if (pathname.endsWith("/begin-meeting-recording")) {
            entered.resolve();
            return response.promise;
          }
          if (pathname === "/api/meeting-recording") uploads++;
        },
      });
      const starting = f.flow.start();
      await entered.promise;
      const directory = f.starts[0]!;
      await NodeFSP.rename(
        NodePath.join(directory, "microphone-0.part"),
        NodePath.join(directory, "microphone-0-1.wav"),
      );
      if (registered) {
        response.resolve(
          Response.json({ recording: { status: "processing", captureStoppedAt: null } }),
        );
        await starting;
        await f.flow.dispose();
      }
      const restarted = f.makeFlow();
      try {
        await restarted.recover(fixtureIdentity);
        NodeAssert.equal(uploads, Number(registered));
        NodeAssert.equal(f.finishes.length, Number(registered));
      } finally {
        response.resolve(Response.json({ errorCode: "transcribing_blocked" }, { status: 403 }));
        await starting.catch(() => {});
        await restarted.dispose();
      }
    });
  }
});

NodeTest.test("binds the speaker reader only to the system recording", async (t) => {
  const target = {
    platform: "meet" as const,
    bundleId: "com.google.chrome",
    pid: 123,
    windowId: "456",
    documentId: "654",
    joinUrl: "https://meet.google.com/abc-defg-hij",
  };
  for (const systemAudio of [true, false]) {
    await t.test(systemAudio ? "system recording" : "microphone only", async (t) => {
      const f = await disconnectFixture(t, { systemAudio, speakerTarget: () => target });
      await f.flow.start("note-1");
      NodeAssert.deepEqual(f.captureTargets, [systemAudio ? target : undefined]);
    });
  }
});
