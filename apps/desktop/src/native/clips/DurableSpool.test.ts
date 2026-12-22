// oxlint-disable effecttsgo/node-builtin-import -- Private local recovery fixtures.
import { test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createDurableSpool } from "./DurableSpool.ts";
import type { ClipUploadCheckpoint } from "./Upload.ts";
const captureId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const id = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const identity = JSON.stringify(["qa@example.test", "user", "org"]);
const input = {
  captureId,
  identity,
  bytes: new Uint8Array([1, 2, 3]).buffer,
  mimeType: "video/webm",
  durationMs: 1000,
  title: "Recording",
  savedAt: "2026-01-01T00:00:00Z",
};
const checkpoint: ClipUploadCheckpoint = {
  id,
  identity,
  bytes: 3,
  mimeType: "video/webm",
  durationMs: 1000,
  sha256: "a".repeat(64),
  state: "boundary",
  mode: "buffered",
  offset: 0,
  index: 0,
};
async function fixture(run: (dir: string) => Promise<void>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "spool-test-"));
  try {
    await run(dir);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}
test("binds durable capture, original server id, checkpoint and refusal", async () =>
  fixture(async (dir) => {
    const store = createDurableSpool(dir),
      current = () => {};
    await store.withCaptureLock(captureId, async () => {
      await store.createCapture(input, current);
      await store.attachUpload(captureId, id, identity, current);
      await store.checkpoint(captureId, checkpoint, current);
    });
    NodeAssert.deepEqual(
      [...(await NodeFSP.readFile(NodePath.join(dir, `${captureId}.webm`)))],
      [1, 2, 3],
    );
    NodeAssert.equal((await store.read(captureId, identity)).linkedTo, id);
    NodeAssert.equal((await store.read(id, identity)).checkpoint?.state, "boundary");
    await store.checkpoint(captureId, { ...checkpoint, state: "refused" }, current);
    await NodeAssert.rejects(store.checkpoint(captureId, checkpoint, current), /stopped/);
    await NodeAssert.rejects(store.read(id, JSON.stringify(["other@example.test", "user", "org"])));
  }));
test("exclusive capture operation lock prevents simultaneous recovery", async () =>
  fixture(async (dir) => {
    const store = createDurableSpool(dir);
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const first = store.withCaptureLock(captureId, async () => wait);
    await NodeAssert.rejects(
      store.withCaptureLock(captureId, async () => {}),
      /already running/,
    );
    release();
    await first;
    await store.withCaptureLock(captureId, async () => {});
  }));
test("revocation after durable intent prevents marking partial bytes complete", async () =>
  fixture(async (dir) => {
    const store = createDurableSpool(dir);
    let calls = 0;
    await NodeAssert.rejects(
      store.createCapture(input, () => {
        if (++calls === 4) throw Error("revoked");
      }),
      /revoked/,
    );
    const row = await store.read(captureId, identity);
    NodeAssert.equal(row.phase, "capturing");
  }));
test("rejects symlink metadata and prevents overwriting a prior capture", async () =>
  fixture(async (dir) => {
    const store = createDurableSpool(dir),
      current = () => {};
    await store.createCapture(input, current);
    await NodeAssert.rejects(store.createCapture(input, current), /already exists/);
    const file = NodePath.join(dir, `${captureId}.json`);
    await NodeFSP.rename(file, NodePath.join(dir, "retained"));
    await NodeFSP.symlink(NodePath.join(dir, "retained"), file);
    await NodeAssert.rejects(store.read(captureId, identity));
  }));
