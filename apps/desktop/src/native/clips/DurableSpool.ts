// oxlint-disable effecttsgo/node-builtin-import -- Main owns the private recording spool.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { ClipUploadCheckpoint } from "./Upload.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxBytes = 512 * 1024 * 1024;
export interface SpoolMetadata {
  id: string;
  localFile: string;
  captureIdentity: string;
  bytes: number;
  mimeType: string;
  durationMs: number;
  title: string;
  savedAt: string;
  phase: "capturing" | "saved" | "uncertain" | "chunks" | "verify" | "completed" | "refused";
  linkedTo?: string;
  checkpoint?: ClipUploadCheckpoint;
}
type AssertCurrent = () => void;
/** Lock scope is this application process. Run only with the desktop app's singleton ownership. */
export function createDurableSpool(dir: string) {
  const locked = new Set<string>();
  function checkId(id: string) {
    if (!uuid.test(id)) throw new Error("Invalid recording identifier");
  }
  async function directory() {
    const s = await NodeFSP.lstat(dir);
    if (!s.isDirectory() || s.isSymbolicLink()) throw new Error("Recording directory unavailable");
  }
  async function syncDirectory() {
    const handle = await NodeFSP.open(dir, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  async function atomic(row: SpoolMetadata, assertCurrent: AssertCurrent) {
    checkId(row.id);
    await directory();
    assertCurrent();
    const tmp = NodePath.join(dir, `.${NodeCrypto.randomUUID()}.tmp`);
    const handle = await NodeFSP.open(
      tmp,
      NodeFSP.constants.O_CREAT |
        NodeFSP.constants.O_EXCL |
        NodeFSP.constants.O_WRONLY |
        NodeFSP.constants.O_NOFOLLOW,
      0o600,
    );
    let renamed = false;
    try {
      await handle.writeFile(JSON.stringify(row));
      await handle.sync();
      await handle.close();
      assertCurrent();
      await NodeFSP.rename(tmp, NodePath.join(dir, `${row.id}.json`));
      renamed = true;
      await syncDirectory();
      assertCurrent();
    } finally {
      await handle.close().catch(() => {});
      if (!renamed) await NodeFSP.unlink(tmp).catch(() => {});
    }
  }
  async function read(id: string, identity: string): Promise<SpoolMetadata> {
    checkId(id);
    await directory();
    const path = NodePath.join(dir, `${id}.json`);
    const before = await NodeFSP.lstat(path);
    if (!before.isFile() || before.size <= 0 || before.size > 65536)
      throw new Error("Recording unavailable");
    const handle = await NodeFSP.open(
      path,
      NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW,
    );
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.dev !== before.dev ||
        stat.ino !== before.ino ||
        stat.size !== before.size
      )
        throw new Error("Recording unavailable");
      const row: unknown = JSON.parse(await handle.readFile("utf8"));
      if (
        !row ||
        typeof row !== "object" ||
        (row as SpoolMetadata).id !== id ||
        (row as SpoolMetadata).captureIdentity !== identity
      )
        throw new Error("Recording unavailable");
      return row as SpoolMetadata;
    } finally {
      await handle.close();
    }
  }
  return {
    async withCaptureLock<T>(captureId: string, work: () => Promise<T>): Promise<T> {
      checkId(captureId);
      if (locked.has(captureId)) throw new Error("Recording operation already running");
      locked.add(captureId);
      try {
        return await work();
      } finally {
        locked.delete(captureId);
      }
    },
    /** Write identity-bearing intent first, then bytes and a durable complete marker. */
    async createCapture(
      input: {
        captureId: string;
        identity: string;
        bytes: ArrayBuffer;
        mimeType: string;
        durationMs: number;
        title: string;
        savedAt: string;
      },
      assertCurrent: AssertCurrent,
    ) {
      const { captureId, identity, bytes, mimeType, durationMs, title, savedAt } = input;
      checkId(captureId);
      await directory();
      assertCurrent();
      if (
        !identity ||
        bytes.byteLength <= 0 ||
        bytes.byteLength > maxBytes ||
        !/^video\/webm(?:;[^\r\n]*)?$/.test(mimeType) ||
        !Number.isFinite(durationMs) ||
        durationMs <= 0 ||
        title.length > 200 ||
        !Number.isFinite(Date.parse(savedAt))
      )
        throw new Error("Invalid recording");
      const row: SpoolMetadata = {
        id: captureId,
        localFile: `${captureId}.webm`,
        captureIdentity: identity,
        bytes: bytes.byteLength,
        mimeType,
        durationMs,
        title,
        savedAt,
        phase: "capturing",
      };
      const existing = await NodeFSP.lstat(NodePath.join(dir, `${captureId}.json`)).catch(
        () => undefined,
      );
      if (existing) throw new Error("Recording identifier already exists");
      const video = NodePath.join(dir, row.localFile);
      // Exclusive create prevents replacing an existing capture.
      const handle = await NodeFSP.open(
        video,
        NodeFSP.constants.O_CREAT |
          NodeFSP.constants.O_EXCL |
          NodeFSP.constants.O_WRONLY |
          NodeFSP.constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await atomic(row, assertCurrent);
        assertCurrent();
        await handle.writeFile(new Uint8Array(bytes));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDirectory();
      assertCurrent();
      await atomic({ ...row, phase: "saved" }, assertCurrent);
    },
    async attachUpload(
      captureId: string,
      id: string,
      identity: string,
      assertCurrent: AssertCurrent,
    ) {
      checkId(id);
      assertCurrent();
      const capture = await read(captureId, identity);
      assertCurrent();
      if (capture.phase !== "saved" || capture.linkedTo) throw new Error("Recording unavailable");
      // Recording is visible as export-only until a durable safe checkpoint exists.
      const row: SpoolMetadata = { ...capture, id, phase: "uncertain" };
      const existing = await NodeFSP.lstat(NodePath.join(dir, `${id}.json`)).catch(() => undefined);
      if (existing) throw new Error("Recording identifier already exists");
      await atomic(row, assertCurrent);
      await atomic({ ...capture, linkedTo: id }, assertCurrent);
    },
    async checkpoint(captureId: string, value: ClipUploadCheckpoint, assertCurrent: AssertCurrent) {
      assertCurrent();
      const row = await read(value.id, value.identity);
      assertCurrent();
      if (
        row.localFile !== `${captureId}.webm` ||
        row.bytes !== value.bytes ||
        row.mimeType !== value.mimeType ||
        row.durationMs !== value.durationMs
      )
        throw new Error("Recording checkpoint mismatch");
      if (row.phase === "refused" && value.state !== "refused")
        throw new Error("Recording upload stopped");
      const phase =
        value.state === "refused"
          ? "refused"
          : value.state === "completed"
            ? "completed"
            : value.state === "boundary"
              ? "chunks"
              : value.state === "verifying"
                ? "verify"
                : "uncertain";
      await atomic({ ...row, checkpoint: value, phase }, assertCurrent);
    },
    read,
  };
}
