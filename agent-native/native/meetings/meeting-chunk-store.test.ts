import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { MeetingChunkStore, type ChunkManifest } from "./meeting-chunk-store.ts";

NodeTest.test(
  "only an explicit microphone-only journal allows an absent system track after recovery",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-journal-"));
    try {
      const manifest: ChunkManifest = {
        version: 1,
        id: NodePath.basename(directory),
        documentId: "qa-note",
        scope: "owner",
        appId: "notes",
        baseUrl: "https://example.invalid",
        finalized: false,
        chunks: [{ track: "microphone", seq: 0, samples: 16000, uploaded: true }],
      };
      NodeAssert.throws(
        () => new MeetingChunkStore(directory, structuredClone(manifest)).counts(),
        /Incomplete system recording/,
      );
      const store = new MeetingChunkStore(directory, { ...manifest, systemAudio: false });
      await store.save();
      const recovered = await MeetingChunkStore.load(directory);
      NodeAssert.deepEqual(recovered.counts(), { microphone: 1, system: 0 });
      recovered.manifest.chunks.push({ track: "system", seq: 0, samples: 16000, uploaded: true });
      NodeAssert.throws(() => recovered.counts(), /Unexpected system recording/);
      recovered.manifest.systemAudio = true;
      recovered.manifest.chunks[1]!.uploaded = false;
      NodeAssert.throws(() => recovered.counts(), /Incomplete system recording/);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);
