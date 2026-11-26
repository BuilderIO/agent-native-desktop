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

NodeTest.test(
  "new journals finalize a short first chunk while legacy recordings retain minute chunks",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-timing-"));
    try {
      const manifest: ChunkManifest = {
        version: 1,
        id: NodePath.basename(directory),
        documentId: "qa-note",
        scope: "owner",
        appId: "notes",
        baseUrl: "https://example.invalid",
        finalized: true,
        systemAudio: false,
        firstChunkDurationMs: 10000,
        captureStartedAtUnixMs: 1_800_000_000_123,
        transcriptionLanguage: "multi",
        chunks: [
          { track: "microphone", seq: 0, samples: 160000, uploaded: true },
          { track: "microphone", seq: 1, samples: 960000, uploaded: true },
          { track: "microphone", seq: 2, samples: 16000, uploaded: true },
        ],
      };
      const store = new MeetingChunkStore(directory, manifest);
      await store.save();
      const loaded = await MeetingChunkStore.load(directory);
      NodeAssert.equal(loaded.manifest.captureStartedAtUnixMs, 1_800_000_000_123);
      NodeAssert.equal(loaded.manifest.transcriptionLanguage, "multi");
      NodeAssert.deepEqual(loaded.counts(), { microphone: 3, system: 0 });
      NodeAssert.deepEqual(
        loaded.manifest.chunks.map((chunk) => loaded.startOffsetMs(chunk)),
        [0, 10000, 70000],
      );
      delete manifest.firstChunkDurationMs;
      delete manifest.transcriptionLanguage;
      manifest.chunks[0]!.samples = 960000;
      const legacy = new MeetingChunkStore(directory, manifest);
      await legacy.save();
      const old = await MeetingChunkStore.load(directory);
      NodeAssert.equal(old.manifest.transcriptionLanguage, undefined);
      NodeAssert.deepEqual(old.counts(), { microphone: 3, system: 0 });
      NodeAssert.deepEqual(
        old.manifest.chunks.map((chunk) => old.startOffsetMs(chunk)),
        [0, 60000, 120000],
      );
      for (const invalid of [0, -1, 1.5, 60000, "10000"]) {
        await NodeFSP.writeFile(
          NodePath.join(directory, "manifest.json"),
          JSON.stringify({ ...manifest, firstChunkDurationMs: invalid }),
        );
        await NodeAssert.rejects(
          MeetingChunkStore.load(directory),
          /Invalid meeting recording manifest/,
        );
      }
      for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1800000000123"]) {
        await NodeFSP.writeFile(
          NodePath.join(directory, "manifest.json"),
          JSON.stringify({ ...manifest, captureStartedAtUnixMs: invalid }),
        );
        await NodeAssert.rejects(
          MeetingChunkStore.load(directory),
          /Invalid meeting recording manifest/,
        );
      }
      for (const invalid of [null, "auto", "fr"]) {
        await NodeFSP.writeFile(
          NodePath.join(directory, "manifest.json"),
          JSON.stringify({ ...manifest, transcriptionLanguage: invalid }),
        );
        await NodeAssert.rejects(
          MeetingChunkStore.load(directory),
          /Invalid meeting recording manifest/,
        );
      }
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);
