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
const executable = process.env.MEETING_FAKE_HELPER;
const origin = "http://fixture.invalid";

NodeTest.test("stale note-page startup stops the helper without publishing the note", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-page-start-"));
  let current = true;
  let publishCount = 0;
  let sessionPublishCount = 0;
  let stopCount = 0;
  const startEntered = Promise.withResolvers<void>();
  const startGate = Promise.withResolvers<void>();
  const helperCalls: string[] = [];
  const helper = {
    async request(method: string) {
      helperCalls.push(method);
      if (method === "capture.audio.start") {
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
  "three unanswered status checks keep the recording instead of pausing it",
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
    let mode: "ok" | "server" | "timeout" = "ok";
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname !== "/_agent-native/auth/session")
          throw new Error(`Unexpected request ${new URL(url).pathname}`);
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
    await Promise.resolve();
    await Promise.resolve();
    NodeAssert.equal(states.at(-1), "recording");
    await flow.stop();
    await flow.dispose();
  },
);

// Row 273: a 403 in the consent window must not leave a card that never comes back. A refused
// consent read has to end in a reportable error the person can retry, and a refusal on the FIRST
// status check after consent must keep the recording. Before IDENTITY_POLL_MS 30 s and three
// tolerated failures, a 403 blip ended the call.
NodeTest.test(
  "a refusal in the consent window and on the first status check does not freeze the card",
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
    t.mock.method(MeetingChunkRecording.prototype, "discard", async () => {});
    t.mock.method(MeetingChunkRecording.prototype, "stop", async () => {});

    let mode: "ok" | "refused" = "ok";
    const session = {
      async fetch(url: string) {
        if (new URL(url).pathname !== "/_agent-native/auth/session")
          throw new Error(`Unexpected request ${new URL(url).pathname}`);
        if (mode === "refused") return new Response(null, { status: 403 });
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

    // Consent window: the identity read itself is refused. The card must report it and be usable again.
    // The message text is deliberately not pinned: on this build a refused read with an empty body
    // surfaces the reader's own parse text, and the flow still owes the person a reported error rather
    // than a card stuck in `starting`. What matters here is that the error is reported and the card works.
    mode = "refused";
    await NodeAssert.rejects(flow.start("note-1"));
    NodeAssert.ok(
      states.at(-1)?.startsWith("error") ?? false,
      "a refused consent read ends in a reported error, not a card left in starting",
    );
    mode = "ok";
    await flow.start("note-1");
    NodeAssert.equal(
      states.at(-1),
      "recording",
      "the retried start runs: the card was never frozen",
    );

    // Each status check is an async chain (identity read -> promise handlers -> log), so one microtask
    // turn is not enough to observe it; drain them instead of guessing a count.
    const flush = async () => {
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    };

    // First status check after consent refuses: the call keeps going.
    mode = "refused";
    t.mock.timers.tick(30_000);
    await flush();
    NodeAssert.equal(recovery, 0, "one refused first check does not pause the call");
    NodeAssert.equal(
      states.at(-1),
      "recording",
      "the recording is still running after the first refusal",
    );
    NodeAssert.ok(
      reasons.some((line) => line.includes("keeping the recording")),
      "the tolerated refusal leaves a reason line",
    );
    NodeAssert.equal(
      reasons.some((line) => line.startsWith("pause:")),
      false,
      "nothing was paused on the first refusal",
    );

    // Three in a row is the designed limit: the widget goes to its recovery state WITH a reason
    // instead of staying on a spinner nobody can act on.
    for (let attempt = 0; attempt < 2; attempt++) {
      t.mock.timers.tick(30_000);
      await flush();
    }
    NodeAssert.equal(recovery, 1, "the third refused check moves the widget to its recovery state");
    NodeAssert.ok(
      reasons.some((line) => line.startsWith("pause:")),
      "the recovery state is entered with a reason line",
    );
    NodeAssert.equal(
      states.filter((state) => state.startsWith("error")).length,
      2,
      "the tolerated refusals publish no error of their own; only the consent refusal and the third strike do",
    );
    NodeAssert.ok(
      states.at(-1)?.startsWith("error") ?? false,
      "the widget is left on a described error next to its recovery state, not on a spinner",
    );
    await flow.dispose();
  },
);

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
