import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

export type ChunkTrack = "microphone" | "system";
export interface StoredChunk {
  track: ChunkTrack;
  seq: number;
  samples: number;
  uploaded: boolean;
}
export interface ChunkManifest {
  version: 1;
  id: string;
  documentId: string;
  scope: string;
  appId: string;
  baseUrl: string;
  finalized: boolean;
  interrupted?: boolean;
  /** Its note is gone from the server; the audio stays on disk but is never re-sent. */
  abandoned?: boolean;
  uploadConflict?: string;
  /** Absent in older journals: both tracks remain required. */
  systemAudio?: boolean;
  /** Absent in older journals, whose first chunk is a full minute. */
  firstChunkDurationMs?: 10000;
  interimRegistration?: "possible" | "discard";
  /** Absent in legacy journals or when the helper could not read its clock. */
  captureStartedAtUnixMs?: number;
  chunks: StoredChunk[];
}
const fullSamples = 960_000;
const maxBytes = 4 * 1024 * 1024;
const chunkName = /^(microphone|system)-(0|[1-9]\d*)-([1-9]\d*)\.wav$/;
const partName = /^(microphone|system)-(0|[1-9]\d*)\.part$/;

export class MeetingChunkStore {
  readonly directory: string;
  readonly manifest: ChunkManifest;
  constructor(directory: string, manifest: ChunkManifest) {
    this.directory = directory;
    this.manifest = manifest;
  }

  static async waitForLease(directory: string, check: () => void = () => {}): Promise<void> {
    const file = NodePath.join(directory, "capture-helper.pid");
    const deadline = Date.now() + 30_000;
    for (;;) {
      check();
      let text: string;
      try {
        text = await NodeFSP.readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      const pid = Number(text.trim());
      if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid meeting capture lease");
      try {
        process.kill(pid, 0);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ESRCH") {
          await NodeFSP.rm(file, { force: true });
          return;
        }
        if (code !== "EPERM") throw error;
      }
      if (Date.now() >= deadline) throw new Error("Previous meeting capture is still stopping");
      await NodeTimersPromises.setTimeout(100);
    }
  }

  static async create(directory: string, manifest: ChunkManifest): Promise<MeetingChunkStore> {
    await NodeFSP.mkdir(directory, { recursive: false, mode: 0o700 });
    const store = new MeetingChunkStore(directory, manifest);
    try {
      await store.save();
      return store;
    } catch (error) {
      await NodeFSP.rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  static async load(directory: string): Promise<MeetingChunkStore> {
    const text = await NodeFSP.readFile(NodePath.join(directory, "manifest.json"), "utf8");
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid meeting recording manifest");
    const record = value as Record<string, unknown>;
    if (
      record.version !== 1 ||
      typeof record.id !== "string" ||
      NodePath.basename(directory) !== record.id ||
      typeof record.documentId !== "string" ||
      !record.documentId ||
      typeof record.scope !== "string" ||
      !record.scope ||
      typeof record.appId !== "string" ||
      !record.appId ||
      typeof record.baseUrl !== "string" ||
      typeof record.finalized !== "boolean" ||
      (record.interrupted !== undefined && typeof record.interrupted !== "boolean") ||
      (record.abandoned !== undefined && typeof record.abandoned !== "boolean") ||
      (record.uploadConflict !== undefined && typeof record.uploadConflict !== "string") ||
      (record.systemAudio !== undefined && typeof record.systemAudio !== "boolean") ||
      (record.firstChunkDurationMs !== undefined && record.firstChunkDurationMs !== 10000) ||
      (record.interimRegistration !== undefined &&
        record.interimRegistration !== "possible" &&
        record.interimRegistration !== "discard") ||
      (record.captureStartedAtUnixMs !== undefined &&
        (!Number.isSafeInteger(record.captureStartedAtUnixMs) ||
          (record.captureStartedAtUnixMs as number) <= 0)) ||
      !Array.isArray(record.chunks)
    )
      throw new Error("Invalid meeting recording manifest");
    const seen = new Set<string>();
    for (const value of record.chunks) {
      if (!value || typeof value !== "object") throw new Error("Invalid meeting recording chunk");
      const chunk = value as Record<string, unknown>;
      if (
        (chunk.track !== "microphone" && chunk.track !== "system") ||
        !Number.isSafeInteger(chunk.seq) ||
        (chunk.seq as number) < 0 ||
        !Number.isSafeInteger(chunk.samples) ||
        (chunk.samples as number) < 1 ||
        (chunk.samples as number) >
          (chunk.seq === 0
            ? ((record.firstChunkDurationMs as number | undefined) ?? 60000) * 16
            : fullSamples) ||
        typeof chunk.uploaded !== "boolean"
      )
        throw new Error("Invalid meeting recording chunk");
      const key = `${chunk.track}:${chunk.seq}`;
      if (seen.has(key)) throw new Error("Duplicate meeting recording chunk");
      seen.add(key);
    }
    return new MeetingChunkStore(directory, record as unknown as ChunkManifest);
  }

  async save(): Promise<void> {
    const temporary = NodePath.join(this.directory, `.manifest-${NodeCrypto.randomUUID()}.tmp`);
    try {
      await NodeFSP.writeFile(temporary, JSON.stringify(this.manifest), {
        mode: 0o600,
        flag: "wx",
      });
      await NodeFSP.rename(temporary, NodePath.join(this.directory, "manifest.json"));
    } catch (error) {
      await NodeFSP.rm(temporary, { force: true });
      throw error;
    }
  }

  file(chunk: StoredChunk): string {
    return NodePath.join(this.directory, `${chunk.track}-${chunk.seq}-${chunk.samples}.wav`);
  }

  async discover(recoverParts = false): Promise<void> {
    let names = await NodeFSP.readdir(this.directory);
    if (recoverParts) {
      for (const name of names) {
        const match = partName.exec(name);
        if (!match) continue;
        const file = NodePath.join(this.directory, name);
        if (!(await NodeFSP.lstat(file)).isFile())
          throw new Error("Invalid meeting chunk checkpoint");
        const bytes = await NodeFSP.readFile(file);
        const { samples, dataEnd } = wavDetails(bytes);
        if (samples === 0) {
          await NodeFSP.unlink(file);
          continue;
        }
        const output = NodePath.join(this.directory, `${match[1]}-${match[2]}-${samples}.wav`);
        if (dataEnd !== bytes.length) await NodeFSP.truncate(file, dataEnd);
        try {
          await NodeFSP.link(file, output);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const [source, destination] = await Promise.all([
            NodeFSP.lstat(file),
            NodeFSP.lstat(output),
          ]);
          if (
            !destination.isFile() ||
            source.dev !== destination.dev ||
            source.ino !== destination.ino
          )
            throw error;
        }
        await NodeFSP.unlink(file);
      }
      names = await NodeFSP.readdir(this.directory);
    }
    let changed = false;
    for (const name of names) {
      const match = chunkName.exec(name);
      if (!match) continue;
      const track = match[1] as ChunkTrack;
      if (track === "system" && this.manifest.systemAudio === false)
        throw new Error("Unexpected system recording");
      const seq = Number(match[2]);
      const samples = Number(match[3]);
      if (
        !Number.isSafeInteger(seq) ||
        !Number.isSafeInteger(samples) ||
        samples > (seq === 0 ? (this.manifest.firstChunkDurationMs ?? 60000) * 16 : fullSamples)
      )
        throw new Error("Invalid meeting chunk name");
      const existing = this.manifest.chunks.find(
        (chunk) => chunk.track === track && chunk.seq === seq,
      );
      if (existing) {
        if (existing.samples !== samples) throw new Error("Conflicting meeting chunks");
        if (existing.uploaded) await NodeFSP.unlink(NodePath.join(this.directory, name));
        continue;
      }
      const stat = await NodeFSP.lstat(NodePath.join(this.directory, name));
      if (!stat.isFile() || stat.size > maxBytes) throw new Error("Invalid meeting chunk file");
      const data = await NodeFSP.readFile(NodePath.join(this.directory, name));
      if (wavDetails(data).samples !== samples) throw new Error("Invalid meeting chunk duration");
      this.manifest.chunks.push({ track, seq, samples, uploaded: false });
      changed = true;
    }
    if (changed) await this.save();
  }

  async uploaded(chunk: StoredChunk): Promise<void> {
    chunk.uploaded = true;
    try {
      await this.save();
    } catch (error) {
      chunk.uploaded = false;
      throw error;
    }
    await NodeFSP.unlink(this.file(chunk));
  }

  startOffsetMs(chunk: Pick<StoredChunk, "seq">): number {
    return chunk.seq === 0
      ? 0
      : (this.manifest.firstChunkDurationMs ?? 60000) + (chunk.seq - 1) * 60000;
  }

  counts(allowEmptyTracks = false): Record<ChunkTrack, number> {
    const counts = { microphone: 0, system: 0 };
    for (const track of ["microphone", "system"] as const) {
      const chunks = this.manifest.chunks
        .filter((chunk) => chunk.track === track)
        .sort((a, b) => a.seq - b.seq);
      if (track === "system" && this.manifest.systemAudio === false && chunks.length)
        throw new Error("Unexpected system recording");
      const required = track === "microphone" || this.manifest.systemAudio !== false;
      if (
        (!chunks.length && required && !allowEmptyTracks) ||
        chunks.some(
          (chunk, index) =>
            chunk.seq !== index ||
            !chunk.uploaded ||
            (index < chunks.length - 1 &&
              chunk.samples !==
                (index === 0 ? (this.manifest.firstChunkDurationMs ?? 60000) * 16 : fullSamples)),
        )
      )
        throw new Error(`Incomplete ${track} recording`);
      counts[track] = chunks.length;
    }
    if (counts.microphone + counts.system === 0) throw new Error("No meeting audio recorded");
    return counts;
  }
}

function wavDetails(bytes: Buffer): { samples: number; dataEnd: number } {
  if (
    bytes.length < 44 ||
    bytes.length > maxBytes ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE"
  )
    throw new Error("Invalid meeting audio WAV");
  let offset = 12;
  let format = false;
  while (offset + 8 <= bytes.length) {
    const name = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > bytes.length) throw new Error("Incomplete meeting audio WAV");
    if (name === "fmt ") {
      if (
        size < 16 ||
        bytes.readUInt16LE(start) !== 1 ||
        bytes.readUInt16LE(start + 2) !== 1 ||
        bytes.readUInt32LE(start + 4) !== 16000 ||
        bytes.readUInt16LE(start + 14) !== 16
      )
        throw new Error("Invalid meeting audio format");
      format = true;
    }
    if (name === "data") {
      if (!format || size % 2 !== 0 || size / 2 > fullSamples)
        throw new Error("Invalid meeting audio data");
      return { samples: size / 2, dataEnd: start + size };
    }
    offset = start + size + (size % 2);
  }
  throw new Error("Missing meeting audio data");
}
