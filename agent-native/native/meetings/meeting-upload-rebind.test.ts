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

async function storeWithOneChunk() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-rebind-"));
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
  return { root, store };
}

const context = () => ({
  app: { id: "qa-notes" },
  scope: "qa-personal",
  baseUrl: "https://notes.example.invalid/meeting-notes-2",
});

/**
 * The M5's capture had 8 chunks, all `uploaded: false`, against a server that answers 401 to an
 * unauthenticated upload (measured). A rejected session is recoverable — the app binds a fresh one the
 * same way it binds at start — so one rebind and one retry is the behaviour, and a second rejection
 * must be loud rather than a silent "done".
 */
NodeTest.test("an upload rejected by auth rebinds the app session once and retries", async () => {
  const { root } = await storeWithOneChunk();
  let bindings = 0;
  let uploadAttempts = 0;
  const lines: string[] = [];
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    context,
    async () => Response.json({ status: "completed" }),
    root,
    () => {},
    async () => {},
    async () => {
      bindings += 1;
      const stale = bindings === 1;
      return {
        valid: true,
        assertValid: () => {},
        fetch: async (_url: string, init: RequestInit) => {
          if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
          uploadAttempts += 1;
          return stale
            ? Response.json({ error: "Unauthorized" }, { status: 401 })
            : Response.json({ ok: true });
        },
      };
    },
    { systemAudio: false },
    (line) => lines.push(line),
  );
  try {
    await recording.recover();
    NodeAssert.equal(bindings, 2, "the start binding plus exactly one rebind");
    NodeAssert.equal(uploadAttempts, 2, "the chunk is retried once on the fresh session");
    // The run resolving IS the proof that the chunk ended uploaded: finish() refuses to complete while a
    // required chunk is still pending, and a completed recording removes its own directory.
    NodeAssert.ok(
      lines.some((line) => line.includes("capture: upload rejected by auth; rebinding once")),
      "the rebind is in the log: " + JSON.stringify(lines),
    );
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

NodeTest.test("a second auth rejection fails loudly instead of finalizing", async () => {
  const { root } = await storeWithOneChunk();
  let bindings = 0;
  const lines: string[] = [];
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    context,
    async () => Response.json({ status: "completed" }),
    root,
    () => {},
    async () => {},
    async () => {
      bindings += 1;
      return {
        valid: true,
        assertValid: () => {},
        fetch: async (_url: string, init: RequestInit) =>
          init.body instanceof FormData
            ? Response.json({ error: "Unauthorized" }, { status: 401 })
            : Response.json({ status: "completed" }),
      };
    },
    { systemAudio: false },
    (line) => lines.push(line),
  );
  try {
    await NodeAssert.rejects(recording.recover());
    NodeAssert.equal(bindings, 2, "the start binding plus exactly one rebind, never a loop");
    NodeAssert.ok(
      lines.some((line) => line.includes("capture: upload failed after rebinding")),
      "the second rejection is loud: " + JSON.stringify(lines),
    );
    NodeAssert.ok(
      lines.some((line) => line.includes("capture: recovery failed uploaded=0 total=1")),
      "and finalize says the audio never uploaded: " + JSON.stringify(lines),
    );
  } finally {
    await recording.suspend();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
