// oxlint-disable effecttsgo/node-builtin-import -- Private local recovery fixtures.
import { test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createRecoveryStore, exportRecordingFile } from "./RecoveryStore.ts";

const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const capture = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const identity = JSON.stringify(["a@example.test", "user-a", "org-a"]);
async function fixture(run: (dir: string, row: Record<string, unknown>) => Promise<void>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "recording-recovery-test-"));
  const row = {
    id,
    localFile: `${capture}.webm`,
    captureIdentity: identity,
    bytes: 3,
    mimeType: "video/webm",
    durationMs: 10,
    title: "Recording",
    savedAt: "2026-01-01T00:00:00.000Z",
    phase: "uncertain",
  };
  try {
    await NodeFSP.writeFile(NodePath.join(dir, `${capture}.webm`), Buffer.from([1, 2, 3]));
    await NodeFSP.writeFile(NodePath.join(dir, `${id}.json`), JSON.stringify(row));
    await run(dir, row);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}
test("lists and opens only the matching capture identity; never restores an ambiguous upload", async () => {
  await fixture(async (dir) => {
    const store = createRecoveryStore(dir);
    NodeAssert.equal((await store.list(identity))[0]?.recovery, "needs-local-export");
    NodeAssert.deepEqual(
      await store.list(JSON.stringify(["a@example.test", "user-b", "org-a"])),
      [],
    );
    await NodeAssert.rejects(
      store.openExport(id, JSON.stringify(["a@example.test", "user-a", "org-b"])),
    );
    const file = await store.openExport(id, identity);
    try {
      NodeAssert.deepEqual(await file.handle.readFile(), Buffer.from([1, 2, 3]));
    } finally {
      await file.handle.close();
    }
  });
});
test("rejects traversal, wrong lengths, missing identity, and oversize declarations", async () => {
  await fixture(async (dir, row) => {
    const store = createRecoveryStore(dir);
    for (const changed of [
      { localFile: "../outside.webm" },
      { bytes: 2 },
      { captureIdentity: undefined },
      { bytes: 512 * 1024 * 1024 + 1 },
    ]) {
      await NodeFSP.writeFile(
        NodePath.join(dir, `${id}.json`),
        JSON.stringify({ ...row, ...changed }),
      );
      NodeAssert.deepEqual(await store.list(identity), []);
      await NodeAssert.rejects(store.openExport(id, identity));
    }
    await NodeAssert.rejects(store.openExport("../outside", identity));
  });
});
test("rejects symlink metadata and spool files", async () => {
  await fixture(async (dir) => {
    const store = createRecoveryStore(dir);
    const metadata = NodePath.join(dir, `${id}.json`);
    const original = NodePath.join(dir, "saved.json");
    await NodeFSP.rename(metadata, original);
    await NodeFSP.symlink(original, metadata);
    NodeAssert.deepEqual(await store.list(identity), []);
    await NodeFSP.unlink(metadata);
    await NodeFSP.rename(original, metadata);
    const video = NodePath.join(dir, `${capture}.webm`);
    await NodeFSP.rename(video, NodePath.join(dir, "saved.webm"));
    await NodeFSP.symlink(NodePath.join(dir, "saved.webm"), video);
    NodeAssert.deepEqual(await store.list(identity), []);
    await NodeAssert.rejects(store.openExport(id, identity));
  });
});
test("retains completed and refused phases distinctly", async () => {
  await fixture(async (dir, row) => {
    const store = createRecoveryStore(dir);
    for (const phase of ["completed", "refused"]) {
      await NodeFSP.writeFile(NodePath.join(dir, `${id}.json`), JSON.stringify({ ...row, phase }));
      const entry = (await store.list(identity))[0]!;
      NodeAssert.equal(entry.phase, phase);
      NodeAssert.equal(entry.recovery, phase === "completed" ? "completed" : "needs-local-export");
    }
  });
});

test("prunes only the backups whose upload already completed, and never the one in flight", async () => {
  await fixture(async (dir, row) => {
    const store = createRecoveryStore(dir);
    const doneId = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
    const doneCapture = "dddddddd-dddd-4ddd-dddd-dddddddddddd";
    await NodeFSP.writeFile(NodePath.join(dir, `${doneCapture}.webm`), Buffer.from([7, 7, 7]));
    await NodeFSP.writeFile(
      NodePath.join(dir, `${doneId}.json`),
      JSON.stringify({ ...row, id: doneId, localFile: `${doneCapture}.webm`, phase: "completed" }),
    );
    // The in-flight capture keeps its backup, and so does the one the caller protects.
    NodeAssert.equal(await store.pruneCompleted(identity, id), 1);
    await NodeAssert.rejects(NodeFSP.stat(NodePath.join(dir, `${doneId}.json`)));
    await NodeAssert.rejects(NodeFSP.stat(NodePath.join(dir, `${doneCapture}.webm`)));
    await NodeFSP.stat(NodePath.join(dir, `${id}.json`));
    await NodeFSP.stat(NodePath.join(dir, `${capture}.webm`));
    NodeAssert.equal((await store.list(identity)).length, 1);

    // Turning the remaining one into a completed upload lets it be pruned too, with nothing kept.
    await NodeFSP.writeFile(
      NodePath.join(dir, `${id}.json`),
      JSON.stringify({ ...row, phase: "completed" }),
    );
    NodeAssert.equal(await store.pruneCompleted(identity), 1);
    NodeAssert.deepEqual(await store.list(identity), []);

    // Another identity's backups are not touched, and a missing directory is not an error.
    NodeAssert.equal(
      await store.pruneCompleted(JSON.stringify(["a@example.test", "user-b", "org-a"])),
      0,
    );
  });
  const missing = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "recording-recovery-gone-"));
  await NodeFSP.rm(missing, { recursive: true, force: true });
  await NodeAssert.rejects(createRecoveryStore(missing).pruneCompleted(identity));
});

test("publishes exact export bytes after short writes without replacing an existing destination", async () => {
  await fixture(async (dir) => {
    const source = await createRecoveryStore(dir).openExport(id, identity);
    const destination = NodePath.join(dir, "export.webm");
    const open: typeof NodeFSP.open = async (...args) => {
      const handle = await NodeFSP.open(...args);
      if (String(args[0]).endsWith(".partial")) {
        const write = handle.write.bind(handle);
        handle.write = (async (
          bytes: Uint8Array,
          offset: number,
          length: number,
          position: number,
        ) => write(bytes, offset, Math.min(1, length), position)) as typeof handle.write;
      }
      return handle;
    };
    try {
      await exportRecordingFile(destination, source, () => {}, { ...NodeFSP, open });
      NodeAssert.deepEqual(await NodeFSP.readFile(destination), Buffer.from([1, 2, 3]));
      NodeAssert.deepEqual(
        await NodeFSP.readFile(NodePath.join(dir, `${capture}.webm`)),
        Buffer.from([1, 2, 3]),
      );
      await NodeFSP.writeFile(destination, Buffer.from([9, 9]));
      await NodeAssert.rejects(exportRecordingFile(destination, source, () => {}));
      NodeAssert.deepEqual(await NodeFSP.readFile(destination), Buffer.from([9, 9]));
      NodeAssert.equal(
        (await NodeFSP.readdir(dir)).some((name) => name.endsWith(".partial")),
        false,
      );
    } finally {
      await source.handle.close();
    }
  });
});

test.each(["write", "sync", "close", "revoke"] as const)(
  "keeps the final export absent after %s failure and permits same-path retry",
  async (failure) => {
    await fixture(async (dir) => {
      const source = await createRecoveryStore(dir).openExport(id, identity);
      const destination = NodePath.join(dir, "retry.webm");
      let current = true;
      const assertCurrent = () => {
        if (!current) throw new Error("workspace changed");
      };
      const open: typeof NodeFSP.open = async (...args) => {
        const handle = await NodeFSP.open(...args);
        if (String(args[0]).endsWith(".partial")) {
          if (failure === "write") {
            const write = handle.write.bind(handle);
            let writes = 0;
            handle.write = (async (
              bytes: Uint8Array,
              offset: number,
              length: number,
              position: number,
            ) => {
              if (++writes > 1) throw new Error("write failed");
              return write(bytes, offset, Math.min(1, length), position);
            }) as typeof handle.write;
          }
          if (failure === "sync")
            handle.sync = async () => {
              throw new Error("sync failed");
            };
          if (failure === "close") {
            const close = handle.close.bind(handle);
            handle.close = async () => {
              await close();
              throw new Error("close failed");
            };
          }
          if (failure === "revoke") {
            const sync = handle.sync.bind(handle);
            handle.sync = async () => {
              await sync();
              current = false;
            };
          }
        }
        return handle;
      };
      try {
        await NodeAssert.rejects(
          exportRecordingFile(destination, source, assertCurrent, { ...NodeFSP, open }),
        );
        await NodeAssert.rejects(NodeFSP.stat(destination));
        NodeAssert.equal(
          (await NodeFSP.readdir(dir)).some((name) => name.endsWith(".partial")),
          false,
        );
        NodeAssert.deepEqual(
          await NodeFSP.readFile(NodePath.join(dir, `${capture}.webm`)),
          Buffer.from([1, 2, 3]),
        );
        current = true;
        await exportRecordingFile(destination, source, assertCurrent);
        NodeAssert.deepEqual(await NodeFSP.readFile(destination), Buffer.from([1, 2, 3]));
      } finally {
        await source.handle.close();
      }
    });
  },
);
