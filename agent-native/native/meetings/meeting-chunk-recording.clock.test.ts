import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MeetingChunkRecording, type CaptureRouter } from "./meeting-chunk-recording.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";

function wav(samples = 16000): Buffer {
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
  bytes.writeInt16LE(100, 44);
  return bytes;
}

for (const [captureStartedAtUnixMs, transcriptionLanguage] of [
  [1_800_000_000_123, "multi"],
  [undefined, undefined],
] as const) {
  NodeTest.test(
    captureStartedAtUnixMs === undefined
      ? "recovered upload omits the clock and language from legacy journals"
      : "recovered upload sends the journaled clock and Auto language",
    async () => {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-clock-upload-"));
      const app = { id: "qa-notes" };
      const id = NodeCrypto.randomUUID();
      const storeDir = NodePath.join(
        root,
        "capture-recordings",
        NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
        id,
      );
      await NodeFSP.mkdir(NodePath.dirname(storeDir), { recursive: true });
      const chunk = { track: "microphone" as const, seq: 0, samples: 16000, uploaded: false };
      const store = await MeetingChunkStore.create(storeDir, {
        version: 1,
        id,
        appId: app.id,
        scope: "qa-personal",
        documentId: "qa-note",
        baseUrl: "https://notes.example.invalid",
        finalized: true,
        systemAudio: false,
        ...(captureStartedAtUnixMs === undefined ? {} : { captureStartedAtUnixMs }),
        ...(transcriptionLanguage === undefined ? {} : { transcriptionLanguage }),
        chunks: [chunk],
      });
      await NodeFSP.writeFile(store.file(chunk), wav());
      const context = {
        app,
        scope: "qa-personal",
        baseUrl: "https://notes.example.invalid/meeting-notes-2",
      };
      const uploads: unknown[] = [];
      const recording = new MeetingChunkRecording(
        { call: async () => ({ status: "ok" }) },
        () => context,
        async (_url, init) => {
          if (init.body instanceof FormData) {
            uploads.push([
              init.body.get("captureStartedAtUnixMs"),
              init.body.get("transcriptionLanguage"),
            ]);
            return Response.json({ ok: true });
          }
          return Response.json({ status: "completed" });
        },
        root,
        () => {},
        async () => {},
        undefined,
        { systemAudio: false },
      );
      try {
        await recording.recover();
        NodeAssert.deepEqual(uploads, [
          [
            captureStartedAtUnixMs === undefined ? null : String(captureStartedAtUnixMs),
            transcriptionLanguage ?? null,
          ],
        ]);
      } finally {
        await recording.suspend();
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    },
  );
}

NodeTest.test("start persists the helper acknowledgement clock in its journal", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-clock-start-"));
  const app = { id: "qa-notes" };
  const context = { app, scope: "qa-personal", baseUrl: "https://notes.example.invalid" };
  let recordingId = "";
  const recording = new MeetingChunkRecording(
    {
      async call(_app, _capability, method, params) {
        if (method === "start") {
          recordingId = String(params.recordingId);
          return { status: "ok", captureStartedAtUnixMs: 1_800_000_000_123 };
        }
        return { status: "ok" };
      },
    },
    () => context,
    async () => Response.json({ ok: true }),
    root,
    () => {},
    async () => {},
    undefined,
    { systemAudio: false },
  );
  try {
    await recording.start("qa-note");
    NodeAssert.deepEqual(recording.currentRecording(), {
      clientRecordingId: recordingId,
      captureStartedAtUnixMs: 1_800_000_000_123,
    });
    context.scope = "other-owner";
    NodeAssert.throws(() => recording.currentRecording(), /Meeting account changed/);
    context.scope = "qa-personal";
    const directory = NodePath.join(
      root,
      "capture-recordings",
      NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
      recordingId,
    );
    const recovered = await MeetingChunkStore.load(directory);
    NodeAssert.equal(recovered.manifest.captureStartedAtUnixMs, 1_800_000_000_123);
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

NodeTest.test(
  "recording rejects invalid runtime clock values before journal persistence",
  async () => {
    for (const invalid of [0, Number.MAX_SAFE_INTEGER + 1]) {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-clock-invalid-"));
      const app = { id: "qa-notes" };
      const context = { app, scope: "qa-personal", baseUrl: "https://notes.example.invalid" };
      const router = {
        async call() {
          return { status: "ok", captureStartedAtUnixMs: invalid };
        },
      } as unknown as CaptureRouter;
      const recording = new MeetingChunkRecording(
        router,
        () => context,
        async () => Response.json({ ok: true }),
        root,
        () => {},
        async () => {},
        undefined,
        { systemAudio: false },
      );
      try {
        await NodeAssert.rejects(recording.start("qa-note"), /Invalid capture helper start time/);
      } finally {
        await recording.suspend();
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    }
  },
);

async function recordingWithSecondSaveFailure(terminateCapture: (appId: string) => Promise<void>) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-clock-save-failure-"));
  const app = { id: "qa-notes" };
  const context = { app, scope: "qa-personal", baseUrl: "https://notes.example.invalid" };
  let recordingId = "";
  const recording = new MeetingChunkRecording(
    {
      async call(_app, _capability, method, params) {
        if (method === "start") {
          recordingId = String(params.recordingId);
          return { status: "ok", captureStartedAtUnixMs: 1_800_000_000_123 };
        }
        return { status: "ok" };
      },
    },
    () => context,
    async () => Response.json({ ok: true }),
    root,
    () => {},
    terminateCapture,
    undefined,
    { systemAudio: false },
  );
  const originalSave = MeetingChunkStore.prototype.save;
  let saveCalls = 0;
  MeetingChunkStore.prototype.save = async function () {
    saveCalls++;
    if (saveCalls === 2) throw new Error("injected timestamp journal save failure");
    return originalSave.call(this);
  };
  return {
    root,
    app,
    recording,
    get recordingDirectory() {
      return NodePath.join(
        root,
        "capture-recordings",
        NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
        recordingId,
      );
    },
    restoreSave() {
      MeetingChunkStore.prototype.save = originalSave;
    },
  };
}

NodeTest.test(
  "failed timestamp save terminates native capture before removing its journal",
  async () => {
    const events: string[] = [];
    let fixture: Awaited<ReturnType<typeof recordingWithSecondSaveFailure>> | undefined;
    fixture = await recordingWithSecondSaveFailure(async (appId) => {
      NodeAssert.equal(appId, "qa-notes");
      events.push("terminate");
      await NodeFSP.access(NodePath.join(fixture!.recordingDirectory, "manifest.json"));
    });
    try {
      await NodeAssert.rejects(
        fixture.recording.start("qa-note"),
        /injected timestamp journal save failure/,
      );
      NodeAssert.deepEqual(events, ["terminate"]);
      await NodeAssert.rejects(NodeFSP.access(fixture.recordingDirectory), { code: "ENOENT" });
    } finally {
      fixture.restoreSave();
      await NodeFSP.rm(fixture.root, { recursive: true, force: true });
    }
  },
);

NodeTest.test("unconfirmed native termination retains the failed-start journal", async () => {
  const events: string[] = [];
  let fixture: Awaited<ReturnType<typeof recordingWithSecondSaveFailure>> | undefined;
  fixture = await recordingWithSecondSaveFailure(async () => {
    events.push("terminate");
    throw new Error("injected helper exit failure");
  });
  try {
    await NodeAssert.rejects(
      fixture.recording.start("qa-note"),
      /Native capture could not be confirmed stopped after start failed; recording journal preserved/,
    );
    NodeAssert.deepEqual(events, ["terminate"]);
    await NodeFSP.access(NodePath.join(fixture.recordingDirectory, "manifest.json"));
  } finally {
    fixture.restoreSave();
    await NodeFSP.rm(fixture.root, { recursive: true, force: true });
  }
});

NodeTest.test(
  "recovers only scoped system speaker observations and falls back for older Labs",
  async (t) => {
    for (const server of [
      "supports",
      "rejects speakers",
      "rejects unknown field explicitly",
      "rejects both",
      "ignores",
    ] as const) {
      await t.test(server, async () => {
        const root = await NodeFSP.mkdtemp(
          NodePath.join(NodeOS.tmpdir(), "meeting-speaker-upload-"),
        );
        const app = { id: "qa-notes" };
        const id = NodeCrypto.randomUUID();
        const scope = "qa-personal";
        const baseUrl = "https://notes.example.invalid";
        const directory = NodePath.join(
          root,
          "capture-recordings",
          NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
          id,
        );
        await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true });
        const chunks = [
          { track: "microphone" as const, seq: 0, samples: 16000, uploaded: false },
          { track: "system" as const, seq: 0, samples: 160000, uploaded: false },
          { track: "system" as const, seq: 1, samples: 16000, uploaded: false },
        ];
        const store = await MeetingChunkStore.create(directory, {
          version: 1,
          id,
          appId: app.id,
          scope,
          documentId: "note",
          baseUrl,
          finalized: true,
          transcriptionLanguage: "multi",
          firstChunkDurationMs: 10000,
          chunks,
        });
        const entries = (seq: number, input: unknown[]) =>
          NodeFSP.writeFile(
            NodePath.join(directory, `system-${seq}.speakers.jsonl`),
            input.map((item) => JSON.stringify(item)).join("\n") + "\n",
          );
        const first = { startOffsetMs: 9750, endOffsetMs: 10000, participantName: "Ari" };
        const carried = { startOffsetMs: 10000, endOffsetMs: 10250, participantName: "Ari" };
        const next = { startOffsetMs: 10800, endOffsetMs: 11000, participantName: "Sam" };
        await Promise.all([
          ...chunks.map((chunk) => NodeFSP.writeFile(store.file(chunk), wav(chunk.samples))),
          entries(0, [
            first,
            { ...first, startOffsetMs: 10000, endOffsetMs: 10100, participantName: "Outside" },
          ]),
          entries(1, [
            carried,
            first,
            { ...next, startOffsetMs: 10600, participantName: "Not\u0000a name" },
            null,
            { ...next, endOffsetMs: 11100 },
          ]),
        ]);
        const posts: unknown[] = [];
        const recording = new MeetingChunkRecording(
          { call: async () => ({ status: "ok" }) },
          () => ({ app, scope, baseUrl }),
          async (_url, init) => {
            const body = init.body;
            if (!(body instanceof FormData)) return Response.json({ status: "completed" });
            const track = body.get("track");
            const seq = body.get("seq");
            const metadata = body.get("speakerObservations");
            const language = body.get("transcriptionLanguage");
            NodeAssert.equal(body.get("clientRecordingId"), id);
            posts.push([
              track,
              seq,
              language,
              typeof metadata === "string" ? JSON.parse(metadata) : null,
            ]);
            if (server === "rejects unknown field explicitly" && metadata)
              return Response.json(
                { message: "Unknown field speakerObservations", errorCode: "invalid_upload" },
                { status: 400 },
              );
            if (
              (server === "rejects speakers" && metadata) ||
              (server === "rejects both" && (metadata || language))
            )
              return Response.json(
                {
                  error: "Invalid recording upload fields",
                  errorCode: "invalid_upload",
                  retryable: false,
                },
                { status: 400 },
              );
            return Response.json({ ok: true });
          },
          root,
          NodeAssert.fail,
          async () => {},
        );
        try {
          await recording.recover();
          const mic = ["microphone", "0", "multi", null];
          const firstSystem = ["system", "0", "multi", [first]];
          if (server === "rejects both") {
            NodeAssert.deepEqual(posts, [
              mic,
              ["microphone", "0", null, null],
              ["system", "0", null, [first]],
              ["system", "0", null, null],
              ["system", "1", null, null],
            ]);
          } else if (
            server === "rejects speakers" ||
            server === "rejects unknown field explicitly"
          ) {
            NodeAssert.deepEqual(posts, [
              mic,
              firstSystem,
              ["system", "0", "multi", null],
              ["system", "1", "multi", null],
            ]);
          } else {
            NodeAssert.deepEqual(posts, [
              mic,
              firstSystem,
              ["system", "1", "multi", [carried, next]],
            ]);
          }
        } finally {
          await recording.suspend();
          await NodeFSP.rm(root, { recursive: true, force: true });
        }
      });
    }
  },
);

NodeTest.test("forwards resolved system names in the finalized upload response", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-speaker-response-"));
  const app = { id: "qa-notes" };
  const baseUrl = "https://notes.example.invalid";
  const finals: unknown[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    if (init.body instanceof FormData)
      return Response.json({
        finalSegments: [{ startMs: 120, text: "Hello", speakerName: "Ari" }],
      });
    if (url.endsWith("/begin-meeting-recording"))
      return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
    return Response.json({ status: "completed" });
  };
  const recording = new MeetingChunkRecording(
    {
      async call(_app, _capability, method, params) {
        if (method === "start") {
          const directory = NodePath.join(
            root,
            "capture-recordings",
            NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
            String(params.recordingId),
          );
          await NodeFSP.writeFile(NodePath.join(directory, "system-0-16000.wav"), wav());
          await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-16000.wav"), wav());
        }
        return { status: "ok" };
      },
    },
    () => ({ app, scope: "qa-personal", baseUrl }),
    fetch,
    root,
    NodeAssert.fail,
    async () => {},
    async () => ({ valid: true, assertValid() {}, fetch }),
    { systemAudio: true },
    undefined,
    {
      onTranscript: (event) => {
        if (event.kind === "final" && event.track === "system") finals.push(...event.segments);
      },
    },
  );
  try {
    await recording.start("note");
    await recording.stop();
    NodeAssert.deepEqual(finals, [{ startMs: 120, text: "Hello", speakerName: "Ari" }]);
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

NodeTest.test("recovery discards held speaker observations with their system audio", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-speaker-hold-"));
  const app = { id: "qa-notes" };
  const id = NodeCrypto.randomUUID();
  const context = { app, scope: "qa-personal", baseUrl: "https://notes.example.invalid" };
  const directory = NodePath.join(
    root,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update(app.id).digest("hex"),
    id,
  );
  const sidecar = (seq: number) => NodePath.join(directory, `system-${seq}.speakers.jsonl`);
  const before = { startOffsetMs: 400, endOffsetMs: 500, participantName: "On record" };
  const uploads: unknown[] = [];
  let heldSidecarExists: boolean | undefined;
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      const metadata = init.body.get("speakerObservations");
      uploads.push([
        init.body.get("seq"),
        init.body.get("durationMs"),
        typeof metadata === "string" ? JSON.parse(metadata) : null,
      ]);
      heldSidecarExists = await NodeFSP.stat(sidecar(1)).then(
        () => true,
        () => false,
      );
      return Response.json({ ok: true });
    },
    root,
    NodeAssert.fail,
    async () => {},
  );
  try {
    await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true });
    const store = await MeetingChunkStore.create(directory, {
      version: 1,
      id,
      appId: app.id,
      scope: context.scope,
      documentId: "note",
      baseUrl: context.baseUrl,
      finalized: false,
      firstChunkDurationMs: 10000,
      chunks: [],
    });
    await NodeFSP.writeFile(NodePath.join(directory, "system-0.part"), wav(8000));
    await store.holdOffRecord();
    await Promise.all([
      NodeFSP.writeFile(
        store.file({ track: "system", seq: 0, samples: 160000, uploaded: false }),
        wav(160000),
      ),
      NodeFSP.unlink(NodePath.join(directory, "system-0.part")),
      NodeFSP.writeFile(NodePath.join(directory, "system-1.part"), wav()),
      NodeFSP.writeFile(
        sidecar(0),
        [before, { startOffsetMs: 500, endOffsetMs: 600, participantName: "Held" }]
          .map((entry) => JSON.stringify(entry) + "\n")
          .join(""),
      ),
      NodeFSP.writeFile(
        sidecar(1),
        JSON.stringify({ startOffsetMs: 10000, endOffsetMs: 10500, participantName: "Held" }) +
          "\n",
      ),
    ]);
    await recording.recover();
    NodeAssert.deepEqual(uploads, [["0", "500", [before]]]);
    NodeAssert.equal(heldSidecarExists, false);
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
