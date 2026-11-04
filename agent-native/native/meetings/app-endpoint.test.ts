import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { createMeetingFlow } from "./flow.ts";
import { MeetingChunkRecording } from "./meeting-chunk-recording.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";

const appBase = "https://capture.example.invalid/notes";
const identity = () =>
  Response.json({ email: "qa@example.invalid", userId: "qa", orgId: "personal" });

NodeTest.test("new note creation preserves the configured app base path", async () => {
  const requests: string[] = [];
  const session = {
    async fetch(url: string) {
      requests.push(url);
      if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
      NodeAssert.equal(url, `${appBase}/_agent-native/actions/create-meeting-note`);
      return Response.json({ note: { id: "qa-note" } });
    },
  };
  const flow = createMeetingFlow({
    executable: "",
    stateDir: "",
    origin: appBase,
    session: () => session,
    selectedNoteId: () => null,
    onState() {},
    createHost() {
      throw new Error("helper boundary reached");
    },
  });
  await NodeAssert.rejects(flow.startNew("QA test"), /helper boundary reached/);
  NodeAssert.ok(requests.includes(`${appBase}/_agent-native/actions/create-meeting-note`));
});

NodeTest.test("page note lookup preserves the configured app base path", async () => {
  const session = {
    async fetch(url: string) {
      if (new URL(url).pathname === "/_agent-native/auth/session") return identity();
      NodeAssert.equal(new URL(url).pathname, "/notes/_agent-native/actions/get-meeting-note");
      return Response.json({ note: { id: "qa-note" } });
    },
  };
  const flow = createMeetingFlow({
    executable: "",
    stateDir: "",
    origin: appBase,
    session: () => session,
    selectedNoteId: () => null,
    onState() {},
    createHost() {
      throw new Error("helper boundary reached");
    },
  });
  await NodeAssert.rejects(flow.startForNote("qa-note"), /helper boundary reached/);
});

async function recoverAtAppPath(journalBase: string, refused = false) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-base-test-"));
  const id = NodeCrypto.randomUUID();
  const app = { id: "qa-notes" };
  const storeDir = NodePath.join(
    directory,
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
    baseUrl: journalBase,
    finalized: true,
    systemAudio: false,
    chunks: [chunk],
  });
  const wav = Buffer.alloc(44 + 32000);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(32000, 40);
  wav.writeInt16LE(100, 44);
  await NodeFSP.writeFile(store.file(chunk), wav);
  const requests: string[] = [];
  const context = { app, scope: "qa-personal", baseUrl: appBase };
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) },
    () => context,
    async (url, init) => {
      requests.push(url);
      NodeAssert.equal(init.credentials, "include");
      NodeAssert.equal(init.redirect, "error");
      NodeAssert.equal(new Headers(init.headers).get("X-Agent-Native-CSRF"), "1");
      if (init.body instanceof FormData) {
        NodeAssert.equal(url, `${appBase}/api/meeting-recording`);
        NodeAssert.equal(init.body.get("documentId"), "qa-note");
        NodeAssert.equal((init.body.get("file") as Blob).size, wav.length);
        return Response.json({ ok: true });
      }
      NodeAssert.equal(url, `${appBase}/_agent-native/actions/finish-meeting-recording`);
      return Response.json({ status: "completed" });
    },
    directory,
    () => {},
    async () => {},
    undefined,
    { systemAudio: false },
  );
  try {
    if (refused) {
      await NodeAssert.rejects(recording.recover(), /Meeting recording server changed/);
      NodeAssert.deepEqual(requests, []);
      NodeAssert.ok(await NodeFSP.stat(NodePath.join(storeDir, "manifest.json")));
      return;
    }
    await recording.recover();
    NodeAssert.deepEqual(requests, [
      `${appBase}/api/meeting-recording`,
      `${appBase}/_agent-native/actions/finish-meeting-recording`,
    ]);
  } finally {
    await recording.suspend();
    // This is a unique synthetic test directory, never an app's recovery journal.
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
}

NodeTest.test("audio upload and finish preserve the configured app base path", async () => {
  await recoverAtAppPath(appBase);
});

NodeTest.test("legacy same-origin journals recover through the current app base path", async () => {
  await recoverAtAppPath(new URL(appBase).origin);
});

NodeTest.test(
  "recovery refuses foreign origins and other app paths without removing the journal",
  async () => {
    await recoverAtAppPath("https://other.example.invalid", true);
    await recoverAtAppPath("https://capture.example.invalid/other-app", true);
  },
);
