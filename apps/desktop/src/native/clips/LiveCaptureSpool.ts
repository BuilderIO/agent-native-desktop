// oxlint-disable effecttsgo/node-builtin-import -- Main owns the private recording spool.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";

const MAX = 512 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type FS = typeof NodeFSP;
type AssertCurrent = () => void;
type Fields = { mimeType: string; durationMs: number; title: string };
type Row = Fields & {
  id: string;
  localFile: string;
  captureIdentity: string;
  bytes: number;
  savedAt: string;
  phase: "capturing" | "saved";
  nextSequence: number;
  discarded?: boolean;
};

/** The caller owns the ID and identity for the lifetime of the recording. Singleton process only. */
export function createLiveCaptureSpool(dir: string, fs: FS = NodeFSP) {
  const locks = new Set<string>();
  const path = (name: string) => NodePath.join(dir, name);
  const flags = fs.constants;
  function validate(id: string, identity: string, fields: Fields, size: number) {
    if (
      !uuid.test(id) ||
      !identity ||
      identity.length > 4096 ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MAX ||
      !/^video\/webm(?:;[^\r\n]*)?$/.test(fields.mimeType) ||
      !Number.isFinite(fields.durationMs) ||
      fields.durationMs <= 0 ||
      typeof fields.title !== "string" ||
      fields.title.length > 200
    )
      throw new Error("Invalid recording");
    if (typeof flags.O_NOFOLLOW !== "number") throw new Error("Safe local access unavailable");
  }
  async function directory() {
    const s = await fs.lstat(dir);
    if (!s.isDirectory() || s.isSymbolicLink()) throw new Error("Recording directory unavailable");
  }
  async function syncDir() {
    const h = await fs.open(dir, "r");
    try {
      await h.sync();
    } finally {
      await h.close();
    }
  }
  async function atomic(row: Row, assertCurrent: AssertCurrent) {
    await directory();
    assertCurrent();
    const tmp = path(`.${NodeCrypto.randomUUID()}.tmp`);
    const h = await fs.open(
      tmp,
      flags.O_CREAT | flags.O_EXCL | flags.O_WRONLY | flags.O_NOFOLLOW,
      0o600,
    );
    let renamed = false;
    try {
      await h.writeFile(JSON.stringify(row));
      await h.sync();
      await h.close();
      assertCurrent();
      await fs.rename(tmp, path(`${row.id}.json`));
      renamed = true;
      await syncDir();
      assertCurrent();
    } finally {
      await h.close().catch(() => {});
      if (!renamed) await fs.unlink(tmp).catch(() => {});
    }
  }
  async function read(id: string, identity: string): Promise<Row> {
    if (!uuid.test(id)) throw new Error("Invalid recording identifier");
    await directory();
    const p = path(`${id}.json`);
    const before = await fs.lstat(p);
    if (!before.isFile() || before.size <= 0 || before.size > 65536)
      throw new Error("Recording unavailable");
    const h = await fs.open(p, flags.O_RDONLY | flags.O_NOFOLLOW);
    try {
      const after = await h.stat();
      if (
        !after.isFile() ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size
      )
        throw new Error("Recording unavailable");
      const row = JSON.parse(await h.readFile("utf8")) as Row;
      if (
        row.id !== id ||
        row.captureIdentity !== identity ||
        row.localFile !== `${id}.webm` ||
        row.phase !== "capturing" ||
        row.discarded ||
        !Number.isSafeInteger(row.nextSequence) ||
        row.nextSequence < 0
      )
        throw new Error("Recording unavailable");
      if (row.bytes === 0) validate(id, identity, row, 1);
      else validate(id, identity, row, row.bytes);
      return row;
    } finally {
      await h.close();
    }
  }
  async function locked<T>(id: string, f: () => Promise<T>) {
    if (locks.has(id)) throw new Error("Recording operation already running");
    locks.add(id);
    try {
      return await f();
    } finally {
      locks.delete(id);
    }
  }
  async function openVideo(row: Row, writable: boolean) {
    const p = path(row.localFile);
    const before = await fs.lstat(p);
    if (!before.isFile() || before.size < row.bytes || before.size > MAX)
      throw new Error("Recording unavailable");
    const h = await fs.open(p, (writable ? flags.O_RDWR : flags.O_RDONLY) | flags.O_NOFOLLOW);
    try {
      const s = await h.stat();
      if (!s.isFile() || s.dev !== before.dev || s.ino !== before.ino || s.size !== before.size)
        throw new Error("Recording unavailable");
      return h;
    } catch (e) {
      await h.close();
      throw e;
    }
  }
  async function writeAll(
    h: Awaited<ReturnType<FS["open"]>>,
    data: Uint8Array,
    offset: number,
    assertCurrent: AssertCurrent,
  ) {
    let n = 0;
    while (n < data.byteLength) {
      assertCurrent();
      const result = await h.write(data, n, data.byteLength - n, offset + n);
      assertCurrent();
      if (!result.bytesWritten) throw new Error("Recording write failed");
      n += result.bytesWritten;
    }
  }
  return {
    async append(
      input: Fields & {
        captureId: string;
        identity: string;
        sequence: number;
        bytes: ArrayBuffer;
        savedAt: string;
      },
      assertCurrent: AssertCurrent,
    ) {
      return locked(input.captureId, async () => {
        const { captureId: id, identity, sequence, bytes, savedAt, ...fields } = input;
        validate(id, identity, fields, bytes.byteLength);
        if (
          !Number.isSafeInteger(sequence) ||
          sequence < 0 ||
          !Number.isFinite(Date.parse(savedAt))
        )
          throw new Error("Invalid recording");
        await directory();
        assertCurrent();
        if (sequence === 0) {
          // Metadata existence must never be replaced by an initial append.
          try {
            await fs.lstat(path(`${id}.json`));
            throw new Error("Recording identifier already exists");
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
          const row: Row = {
            ...fields,
            id,
            localFile: `${id}.webm`,
            captureIdentity: identity,
            bytes: 0,
            savedAt,
            phase: "capturing",
            nextSequence: 0,
          };
          await atomic(row, assertCurrent);
          assertCurrent();
          const h = await fs.open(
            path(row.localFile),
            flags.O_CREAT | flags.O_EXCL | flags.O_RDWR | flags.O_NOFOLLOW,
            0o600,
          );
          try {
            await syncDir();
            assertCurrent();
            await writeAll(h, new Uint8Array(bytes), 0, assertCurrent);
            assertCurrent();
            await h.sync();
            assertCurrent();
          } finally {
            await h.close();
          }
          const next = { ...row, bytes: bytes.byteLength, nextSequence: 1 };
          await atomic(next, assertCurrent);
          return { captureId: id, bytes: next.bytes, nextSequence: 1 };
        }
        const row = await read(id, identity);
        if (
          row.nextSequence !== sequence ||
          row.mimeType !== fields.mimeType ||
          row.bytes + bytes.byteLength > MAX
        )
          throw new Error("Recording sequence mismatch");
        const h = await openVideo(row, true);
        try {
          const stat = await h.stat();
          if (stat.size !== row.bytes) throw new Error("Unacknowledged recording bytes");
          assertCurrent();
          await writeAll(h, new Uint8Array(bytes), row.bytes, assertCurrent);
          assertCurrent();
          await h.sync();
          assertCurrent();
        } finally {
          await h.close();
        }
        const next = {
          ...row,
          ...fields,
          bytes: row.bytes + bytes.byteLength,
          nextSequence: sequence + 1,
        };
        assertCurrent();
        await atomic(next, assertCurrent);
        return { captureId: id, bytes: next.bytes, nextSequence: next.nextSequence };
      });
    },
    async finalize(
      input: Fields & { captureId: string; identity: string; bytes: ArrayBuffer },
      assertCurrent: AssertCurrent,
    ) {
      return locked(input.captureId, async () => {
        const { captureId: id, identity, bytes, ...fields } = input;
        validate(id, identity, fields, bytes.byteLength);
        assertCurrent();
        let metadataExists = true;
        try {
          await fs.lstat(path(`${id}.json`));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          metadataExists = false;
        }
        let row: Row;
        if (metadataExists) {
          row = await read(id, identity);
        } else {
          // Only a missing metadata entry and missing video can be initialized anew.
          // Existing unbound files cannot be attributed to this identity.
          try {
            await fs.lstat(path(`${id}.webm`));
            throw new Error("Recording identifier already exists");
          } catch (videoError) {
            if ((videoError as NodeJS.ErrnoException).code !== "ENOENT") throw videoError;
          }
          assertCurrent();
          row = {
            ...fields,
            id,
            localFile: `${id}.webm`,
            captureIdentity: identity,
            bytes: 0,
            savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
            phase: "capturing",
            nextSequence: 0,
          };
          await atomic(row, assertCurrent);
        }
        if (row.mimeType !== fields.mimeType) throw new Error("Recording mismatch");
        let h: Awaited<ReturnType<FS["open"]>>;
        try {
          h = await openVideo(row, true);
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "ENOENT" ||
            row.bytes !== 0 ||
            row.nextSequence !== 0
          )
            throw error;
          assertCurrent();
          h = await fs.open(
            path(row.localFile),
            flags.O_CREAT | flags.O_EXCL | flags.O_RDWR | flags.O_NOFOLLOW,
            0o600,
          );
          try {
            await syncDir();
            assertCurrent();
          } catch (e) {
            await h.close();
            throw e;
          }
        }
        const data = new Uint8Array(bytes);
        try {
          const stat = await h.stat();
          if (stat.size > data.byteLength) throw new Error("Recording prefix mismatch");
          const buffer = new Uint8Array(Math.min(1024 * 1024, stat.size));
          for (let offset = 0; offset < stat.size;) {
            const length = Math.min(buffer.length, stat.size - offset);
            assertCurrent();
            const result = await h.read(buffer, 0, length, offset);
            assertCurrent();
            if (
              result.bytesRead !== length ||
              buffer.subarray(0, length).some((v, i) => v !== data[offset + i])
            )
              throw new Error("Recording prefix mismatch");
            offset += length;
          }
          assertCurrent();
          await writeAll(h, data.subarray(stat.size), stat.size, assertCurrent);
          assertCurrent();
          await h.sync();
          assertCurrent();
        } finally {
          await h.close();
        }
        assertCurrent();
        const saved = { ...row, ...fields, bytes: data.byteLength, phase: "saved" as const };
        await atomic(saved, assertCurrent);
        return {
          captureId: id,
          bytes: saved.bytes,
          mimeType: saved.mimeType,
          durationMs: saved.durationMs,
          title: saved.title,
          phase: saved.phase,
        };
      });
    },
    async discard(id: string, identity: string, assertCurrent: AssertCurrent) {
      return locked(id, async () => {
        assertCurrent();
        const row = await read(id, identity);
        await atomic({ ...row, discarded: true }, assertCurrent);
      });
    },
  };
}
