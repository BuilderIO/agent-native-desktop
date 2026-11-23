import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MeetingChunkRecording } from "./meeting-chunk-recording.ts";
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

/**
 * A recording whose chunk the server rejects must say so in the log and must not look finished: the
 * M5's failed capture had 8 chunks, all `uploaded: false`, and the desktop log had no line at all for
 * it (orchestrator readback 11-12 08:12), which is why neither failure could be read afterwards.
 */
NodeTest.test("a rejected chunk upload is logged with its status and counts", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-log-"));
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
    chunks: [chunk],
  });
  await NodeFSP.writeFile(store.file(chunk), wav());
  const context = {
    app,
    scope: "qa-personal",
    baseUrl: "https://notes.example.invalid/meeting-notes-2",
  };
  const lines: string[] = [];
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    () => context,
    async (_url, init) => {
      if (init.body instanceof FormData)
        return Response.json({ error: { code: "forbidden", retryable: false } }, { status: 403 });
      return Response.json({ status: "completed" });
    },
    root,
    () => {},
    async () => {},
    undefined,
    { systemAudio: false },
    (line) => lines.push(line),
  );
  try {
    await recording.recover();
    NodeAssert.ok(
      lines.some((line) =>
        line.includes(
          "capture: chunk upload rejected microphone#0 Meeting chunk upload failed (403)",
        ),
      ),
      "the rejected chunk names its track, sequence and status: " + JSON.stringify(lines),
    );
    NodeAssert.ok(
      lines.some((line) => line.includes("retryable=false")),
      "and says whether a retry could ever help",
    );
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

NodeTest.test("a recording whose note is gone is not uploaded again on every start", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-gone-"));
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
    documentId: "qa-deleted-note",
    baseUrl: "https://notes.example.invalid",
    finalized: true,
    systemAudio: false,
    chunks: [chunk],
  });
  await NodeFSP.writeFile(store.file(chunk), wav());
  const context = {
    app,
    scope: "qa-personal",
    baseUrl: "https://notes.example.invalid/meeting-notes-2",
  };
  let uploads = 0;
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      uploads += 1;
      return Response.json({ error: { code: "not_found", retryable: false } }, { status: 404 });
    },
    root,
    () => {},
    async () => {},
    undefined,
    { systemAudio: false },
    () => {},
  );
  try {
    await recording.recover();
    await recording.recover();
    NodeAssert.equal(uploads, 1);
    NodeAssert.ok((await NodeFSP.stat(store.file(chunk))).isFile(), "the audio stays on disk");
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
