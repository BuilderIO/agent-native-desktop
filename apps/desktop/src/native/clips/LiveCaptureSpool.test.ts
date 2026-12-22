// oxlint-disable effecttsgo/node-builtin-import -- Private local recovery fixtures.
import { expect, it } from "vite-plus/test";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createLiveCaptureSpool } from "./LiveCaptureSpool.ts";

function fakeFs() {
  const nodes = new Map<string, { data: Buffer; ino: number; link?: boolean }>();
  let ino = 1;
  let failSync = false;
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const stat = (n: { data: Buffer; ino: number; link?: boolean }, directory = false) => ({
    isFile: () => !directory && !n.link,
    isDirectory: () => directory,
    isSymbolicLink: () => !!n.link,
    size: n.data.length,
    dev: 1,
    ino: n.ino,
  });
  const fs = {
    constants: NodeFSP.constants,
    async lstat(p: string) {
      if (p === "/spool") return stat({ data: Buffer.alloc(0), ino: 0 }, true);
      const n = nodes.get(p);
      if (!n) throw missing();
      return stat(n);
    },
    async open(p: string, flags: number | string) {
      if (p === "/spool") return { sync: async () => {}, close: async () => {} };
      let n = nodes.get(p);
      if (typeof flags === "number" && flags & NodeFSP.constants.O_CREAT) {
        if (n) throw new Error("exists");
        n = { data: Buffer.alloc(0), ino: ++ino };
        nodes.set(p, n);
      }
      if (!n || n.link) throw missing();
      const node = n;
      return {
        stat: async () => stat(node),
        close: async () => {},
        sync: async () => {
          if (failSync) {
            failSync = false;
            throw new Error("sync failed");
          }
        },
        readFile: async () => node.data.toString(),
        writeFile: async (s: string) => {
          node.data = Buffer.from(s);
        },
        write: async (b: Uint8Array, start: number, length: number, position: number) => {
          const next = Buffer.alloc(Math.max(node.data.length, position + length));
          node.data.copy(next);
          Buffer.from(b.subarray(start, start + length)).copy(next, position);
          node.data = next;
          return { bytesWritten: length };
        },
        read: async (b: Uint8Array, start: number, length: number, position: number) => ({
          bytesRead: node.data.copy(b, start, position, position + length),
        }),
      };
    },
    async rename(a: string, b: string) {
      const n = nodes.get(a);
      if (!n) throw missing();
      nodes.set(b, n);
      nodes.delete(a);
    },
    async unlink(p: string) {
      nodes.delete(p);
    },
  };
  return {
    fs: fs as unknown as typeof NodeFSP,
    nodes,
    failNextSync: () => {
      failSync = true;
    },
  };
}
const id = "11111111-1111-4111-8111-111111111111",
  identity = '["a@example.com",null,null]';
const fields = { mimeType: "video/webm", durationMs: 1000, title: "Test" };
const bytes = (s: string) => new TextEncoder().encode(s).buffer;
const append = (sequence: number, value: string) => ({
  captureId: id,
  identity,
  sequence,
  bytes: bytes(value),
  savedAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});
const final = (value: string, who = identity) => ({
  captureId: id,
  identity: who,
  bytes: bytes(value),
  ...fields,
});
const current = () => {};
it("durably records a prefix and verifies final bytes after a fresh process", async () => {
  const f = fakeFs();
  await createLiveCaptureSpool("/spool", f.fs).append(append(0, "abc"), current);
  const row = JSON.parse(f.nodes.get(`/spool/${id}.json`)!.data.toString());
  expect(row.phase).toBe("capturing");
  expect(row.bytes).toBe(3);
  expect(f.nodes.get(`/spool/${id}.webm`)!.data.toString()).toBe("abc");
  const fresh = createLiveCaptureSpool("/spool", f.fs);
  await expect(fresh.finalize(final("abx"), current)).rejects.toThrow();
  await expect(fresh.finalize(final("abcdef", "other"), current)).rejects.toThrow();
  expect((await fresh.finalize(final("abcdef"), current)).phase).toBe("saved");
  expect(f.nodes.get(`/spool/${id}.webm`)!.data.toString()).toBe("abcdef");
});
it("rejects changed sequences and unsafe file replacement", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  await spool.append(append(0, "abc"), current);
  await expect(spool.append(append(0, "changed"), current)).rejects.toThrow();
  await expect(spool.append(append(2, "d"), current)).rejects.toThrow();
  f.nodes.get(`/spool/${id}.webm`)!.link = true;
  await expect(spool.append(append(1, "d"), current)).rejects.toThrow();
});
it("does not mark saved when the data fsync fails", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  await spool.append(append(0, "abc"), current);
  f.failNextSync();
  await expect(spool.finalize(final("abcdef"), current)).rejects.toThrow();
  expect(JSON.parse(f.nodes.get(`/spool/${id}.json`)!.data.toString()).phase).toBe("capturing");
});

it("reopens a real filesystem prefix after process recreation", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-live-spool-"));
  try {
    await createLiveCaptureSpool(dir).append(append(0, "abc"), current);
    const metadata = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, `${id}.json`), "utf8"));
    expect(metadata.phase).toBe("capturing");
    expect(await NodeFSP.readFile(NodePath.join(dir, `${id}.webm`), "utf8")).toBe("abc");
    await createLiveCaptureSpool(dir).finalize(final("abcdef"), current);
    expect(await NodeFSP.readFile(NodePath.join(dir, `${id}.webm`), "utf8")).toBe("abcdef");
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

it("repairs a first append that wrote bytes but never acknowledged metadata", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  await spool.append(append(0, "abc"), current);
  const metadata = f.nodes.get(`/spool/${id}.json`)!;
  const intent = JSON.parse(metadata.data.toString());
  intent.bytes = 0;
  intent.nextSequence = 0;
  metadata.data = Buffer.from(JSON.stringify(intent));
  const fresh = createLiveCaptureSpool("/spool", f.fs);
  await expect(fresh.finalize(final("bad"), current)).rejects.toThrow();
  expect((await fresh.finalize(final("abcdef"), current)).bytes).toBe(6);
});

it("does not create an unbound video when initial intent fsync fails", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  f.failNextSync();
  await expect(spool.append(append(0, "abc"), current)).rejects.toThrow("sync failed");
  expect(f.nodes.has(`/spool/${id}.webm`)).toBe(false);
  expect(f.nodes.has(`/spool/${id}.json`)).toBe(false);
  expect((await spool.finalize(final("abcdef"), current)).bytes).toBe(6);
  expect(f.nodes.get(`/spool/${id}.webm`)!.data.toString()).toBe("abcdef");
});

it("finalizes an identity-bound intent after a crash before video creation", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  await spool.append(append(0, "abc"), current);
  const metadata = f.nodes.get(`/spool/${id}.json`)!;
  const intent = JSON.parse(metadata.data.toString());
  intent.bytes = 0;
  intent.nextSequence = 0;
  metadata.data = Buffer.from(JSON.stringify(intent));
  f.nodes.delete(`/spool/${id}.webm`);
  await expect(spool.finalize(final("abcdef", "other"), current)).rejects.toThrow();
  expect((await spool.finalize(final("abcdef"), current)).bytes).toBe(6);
});

it("refuses to bind an orphan video when metadata is missing", async () => {
  const f = fakeFs();
  const spool = createLiveCaptureSpool("/spool", f.fs);
  f.nodes.set(`/spool/${id}.webm`, { data: Buffer.from("orphan"), ino: 42 });
  await expect(spool.finalize(final("abcdef"), current)).rejects.toThrow();
  expect(f.nodes.get(`/spool/${id}.webm`)!.data.toString()).toBe("orphan");
  expect(f.nodes.has(`/spool/${id}.json`)).toBe(false);
});
