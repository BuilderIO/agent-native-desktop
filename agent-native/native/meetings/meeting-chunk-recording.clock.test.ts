import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MeetingChunkRecording, type CaptureRouter } from "./meeting-chunk-recording.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";

function wav(): Buffer {
  const bytes = Buffer.alloc(44 + 32000);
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
  bytes.writeUInt32LE(32000, 40);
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
