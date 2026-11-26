import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import {
  isMeetingTranscriptionLanguage,
  type MeetingTranscriptionLanguage,
} from "./preferences.ts";

export type ChunkTrack = "microphone" | "system";
export interface StoredChunk {
  track: ChunkTrack;
  seq: number;
  samples: number;
  uploaded: boolean;
}
type SpeakerObservation = { startOffsetMs: number; endOffsetMs: number; participantName: string };
const maxSpeakerBytes = 48 * 1024;
const speakerSidecarName = /^system-(\d+)\.speakers\.jsonl$/;
export interface ChunkManifest {
  version: 1;
  id: string;
  documentId: string;
  scope: string;
  appId: string;
  baseUrl: string;
  finalized: boolean;
  interrupted?: boolean;
  policyStopped?: true;
  abandoned?: boolean;
  uploadConflict?: string;
  /** Absent in older journals: both tracks remain required. */
  systemAudio?: boolean;
  transcriptionLanguage?: MeetingTranscriptionLanguage;
  /** Absent in older journals, whose first chunk is a full minute. */
  firstChunkDurationMs?: 10000;
  interimRegistration?: "possible" | "discard";
  /** Absent in legacy journals or when the helper could not read its clock. */
  captureStartedAtUnixMs?: number;
  offRecord?: Record<ChunkTrack, number>;
  chunks: StoredChunk[];
}
export const captureHeaderBytes = 44;
const fullSamples = 960_000;
const maxBytes = 4 * 1024 * 1024;
const chunkName = /^(microphone|system)-(0|[1-9]\d*)-([1-9]\d*)\.wav$/;
const partName = /^(microphone|system)-(0|[1-9]\d*)\.part$/;
const tracks = ["microphone", "system"] as const;

/** The flushed PCM byte count a capture WAV header declares, or undefined for any other format. */
export function captureDataBytes(header: Buffer): number | undefined {
  if (
    header.length < captureHeaderBytes ||
    header.toString("ascii", 0, 4) !== "RIFF" ||
    header.toString("ascii", 8, 16) !== "WAVEfmt " ||
    header.readUInt32LE(16) !== 16 ||
    header.readUInt16LE(20) !== 1 ||
    header.readUInt16LE(22) !== 1 ||
    header.readUInt32LE(24) !== 16000 ||
    header.readUInt16LE(34) !== 16 ||
    header.toString("ascii", 36, 40) !== "data"
  )
    return;
  return header.readUInt32LE(40);
}

export class MeetingChunkStore {
  readonly directory: string;
  readonly manifest: ChunkManifest;
  private saving = Promise.resolve();
  private changingChunks = Promise.resolve();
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
      (record.policyStopped !== undefined && record.policyStopped !== true) ||
      (record.abandoned !== undefined && typeof record.abandoned !== "boolean") ||
      (record.uploadConflict !== undefined && typeof record.uploadConflict !== "string") ||
      (record.systemAudio !== undefined && typeof record.systemAudio !== "boolean") ||
      (record.transcriptionLanguage !== undefined &&
        !isMeetingTranscriptionLanguage(record.transcriptionLanguage)) ||
      (record.firstChunkDurationMs !== undefined && record.firstChunkDurationMs !== 10000) ||
      (record.interimRegistration !== undefined &&
        record.interimRegistration !== "possible" &&
        record.interimRegistration !== "discard") ||
      (record.captureStartedAtUnixMs !== undefined &&
        (!Number.isSafeInteger(record.captureStartedAtUnixMs) ||
          (record.captureStartedAtUnixMs as number) <= 0)) ||
      (record.offRecord !== undefined && !validOffRecordBoundary(record.offRecord)) ||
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

  save(): Promise<void> {
    return this.saveManifest(() => this.manifest);
  }

  private saveManifest(manifest: () => ChunkManifest, saved?: () => void): Promise<void> {
    const work = this.saving
      .catch(() => {})
      .then(async () => {
        await this.writeAtomic(
          NodePath.join(this.directory, "manifest.json"),
          JSON.stringify(manifest()),
        );
        saved?.();
      });
    this.saving = work;
    return work;
  }

  private async writeAtomic(destination: string, contents: string | Buffer): Promise<void> {
    const temporary = NodePath.join(this.directory, `.recording-${NodeCrypto.randomUUID()}.tmp`);
    try {
      await NodeFSP.writeFile(temporary, contents, {
        mode: 0o600,
        flag: "wx",
      });
      await NodeFSP.rename(temporary, destination);
    } catch (error) {
      await NodeFSP.rm(temporary, { force: true });
      throw error;
    }
  }

  file(chunk: StoredChunk): string {
    return NodePath.join(this.directory, `${chunk.track}-${chunk.seq}-${chunk.samples}.wav`);
  }

  private speakerFile(seq: number): string {
    return NodePath.join(this.directory, `system-${seq}.speakers.jsonl`);
  }

  async speakerObservations(chunk: StoredChunk): Promise<SpeakerObservation[]> {
    if (chunk.track !== "system" || !this.allows(chunk)) return [];
    const start = this.startOffsetMs(chunk);
    const end = start + Math.floor(chunk.samples / 16);
    const observations: SpeakerObservation[] = [];
    try {
      const file = await NodeFSP.open(
        this.speakerFile(chunk.seq),
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
      );
      const buffer = Buffer.alloc(maxSpeakerBytes + 1);
      let bytesRead: number;
      try {
        if (!(await file.stat()).isFile()) return [];
        ({ bytesRead } = await file.read(buffer));
      } finally {
        await file.close();
      }
      if (bytesRead > maxSpeakerBytes) return [];
      for (const line of buffer.toString("utf8", 0, bytesRead).split("\n").slice(0, -1)) {
        let entry: unknown;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (!entry || typeof entry !== "object") continue;
        const { startOffsetMs, endOffsetMs, participantName } =
          entry as Partial<SpeakerObservation>;
        if (
          typeof startOffsetMs !== "number" ||
          typeof endOffsetMs !== "number" ||
          !Number.isSafeInteger(startOffsetMs) ||
          !Number.isSafeInteger(endOffsetMs) ||
          startOffsetMs < start ||
          endOffsetMs <= startOffsetMs ||
          endOffsetMs - startOffsetMs > 750 ||
          startOffsetMs >= end ||
          typeof participantName !== "string" ||
          !participantName.trim() ||
          /\p{Cc}/u.test(participantName) ||
          Buffer.byteLength(participantName) > 160
        )
          continue;
        observations.push({
          startOffsetMs,
          endOffsetMs: Math.min(endOffsetMs, end),
          participantName: participantName.trim(),
        });
        if (observations.length > 150) return [];
      }
      return observations;
    } catch {
      return [];
    }
  }

  async holdOffRecord(): Promise<void> {
    if (this.manifest.offRecord) return this.save();
    const boundary = { microphone: 0, system: 0 };
    this.manifest.offRecord = boundary;
    for (const chunk of this.manifest.chunks)
      boundary[chunk.track] = Math.max(boundary[chunk.track], this.endSample(chunk));
    try {
      for (const name of NodeFS.readdirSync(this.directory)) {
        const complete = chunkName.exec(name);
        const match = complete ?? partName.exec(name);
        if (!match) continue;
        const track = match[1] as ChunkTrack;
        const seq = Number(match[2]);
        let samples = complete ? Number(complete[3]) : 0;
        if (!complete) {
          try {
            const fd = NodeFS.openSync(NodePath.join(this.directory, name), "r");
            try {
              const header = Buffer.alloc(captureHeaderBytes);
              const read = NodeFS.readSync(fd, header, 0, header.length, 0);
              if (read === header.length) {
                const declared = captureDataBytes(header) ?? 0;
                const size = NodeFS.fstatSync(fd).size;
                samples = Math.floor(Math.min(declared, Math.max(0, size - read)) / 2);
              }
            } finally {
              NodeFS.closeSync(fd);
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        if (samples) boundary[track] = Math.max(boundary[track], this.endSample({ seq, samples }));
      }
    } finally {
      await this.save();
    }
  }

  releaseOffRecord(): Promise<void> {
    return this.changeChunks(async () => {
      if (!this.manifest.offRecord) return;
      await this.saveManifest(
        () => {
          const { offRecord: _, ...manifest } = this.manifest;
          return manifest;
        },
        () => delete this.manifest.offRecord,
      );
    });
  }

  allows(chunk: StoredChunk): boolean {
    const boundary = this.manifest.offRecord;
    return !boundary || this.endSample(chunk) <= boundary[chunk.track];
  }

  private endSample(chunk: Pick<StoredChunk, "seq" | "samples">): number {
    return this.startOffsetMs(chunk) * 16 + chunk.samples;
  }

  private keptSamples(track: ChunkTrack, seq: number, samples: number): number {
    const boundary = this.manifest.offRecord;
    return boundary
      ? Math.max(0, Math.min(samples, boundary[track] - this.startOffsetMs({ seq }) * 16))
      : samples;
  }

  private async discardOffRecordTail(names: string[]): Promise<string[]> {
    if (this.manifest.chunks.some((chunk) => chunk.uploaded && !this.allows(chunk)))
      throw new Error("Uploaded meeting audio crosses the off-record boundary");
    const kept = new Set<string>();
    for (const name of names) {
      const match = chunkName.exec(name);
      if (!match) continue;
      const track = match[1] as ChunkTrack;
      const seq = Number(match[2]);
      const originalSamples = Number(match[3]);
      const samples = this.keptSamples(track, seq, originalSamples);
      if (samples === originalSamples) {
        kept.add(name);
        continue;
      }
      const file = NodePath.join(this.directory, name);
      if (samples) {
        const audio = await NodeFSP.readFile(file);
        const { samples: verified, dataEnd } = wavDetails(audio);
        if (verified !== originalSamples) throw new Error("Invalid meeting chunk duration");
        const end = dataEnd - (originalSamples - samples) * 2;
        audio.writeUInt32LE(end - 8, 4);
        audio.writeUInt32LE(samples * 2, dataEnd - originalSamples * 2 - 4);
        const clipped = `${track}-${seq}-${samples}.wav`;
        await this.writeAtomic(NodePath.join(this.directory, clipped), audio.subarray(0, end));
        kept.add(clipped);
      }
      await NodeFSP.unlink(file);
    }
    for (const name of names) {
      const sidecar = speakerSidecarName.exec(name);
      if (sidecar && !this.keptSamples("system", Number(sidecar[1]), fullSamples))
        await NodeFSP.unlink(NodePath.join(this.directory, name)).catch(() => {});
    }
    this.manifest.chunks = this.manifest.chunks.filter((chunk) => this.allows(chunk));
    return [...kept];
  }

  private changeChunks(change: () => Promise<void>): Promise<void> {
    const work = this.changingChunks.then(change);
    this.changingChunks = work.catch(() => {});
    return work;
  }

  discover(recoverParts = false): Promise<void> {
    return this.changeChunks(() => this.discoverChunks(recoverParts));
  }

  private async discoverChunks(recoverParts: boolean): Promise<void> {
    let names = await NodeFSP.readdir(this.directory);
    if (recoverParts) {
      for (const name of names) {
        const match = partName.exec(name);
        if (!match) continue;
        const file = NodePath.join(this.directory, name);
        if (!this.keptSamples(match[1] as ChunkTrack, Number(match[2]), fullSamples)) {
          await NodeFSP.unlink(file);
          continue;
        }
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
      if (this.manifest.offRecord) names = await this.discardOffRecordTail(names);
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
      const chunk = { track, seq, samples, uploaded: false };
      if (!this.allows(chunk)) continue;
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
      if (!this.allows(chunk)) continue;
      this.manifest.chunks.push(chunk);
      changed = true;
    }
    if (changed) await this.save();
  }

  uploaded(chunk: StoredChunk): Promise<void> {
    return this.changeChunks(async () => {
      chunk.uploaded = true;
      try {
        await this.save();
      } catch (error) {
        chunk.uploaded = false;
        throw error;
      }
      await NodeFSP.unlink(this.file(chunk));
    });
  }

  discardAudio(): Promise<void> {
    return this.changeChunks(async () => {
      if (!this.manifest.interimRegistration) {
        await NodeFSP.rm(this.directory, { recursive: true, force: true });
        return;
      }
      if (this.manifest.interimRegistration !== "discard") {
        this.manifest.interimRegistration = "discard";
        this.manifest.chunks = [];
        await this.save();
      }
      const names = await NodeFSP.readdir(this.directory);
      await Promise.all(
        names
          .filter((name) => name !== "manifest.json")
          .map((name) =>
            NodeFSP.rm(NodePath.join(this.directory, name), { recursive: true, force: true }),
          ),
      );
    });
  }

  startOffsetMs(chunk: Pick<StoredChunk, "seq">): number {
    return chunk.seq === 0
      ? 0
      : (this.manifest.firstChunkDurationMs ?? 60000) + (chunk.seq - 1) * 60000;
  }

  counts(allowEmptyTracks = false): Record<ChunkTrack, number> {
    const counts = { microphone: 0, system: 0 };
    for (const track of tracks) {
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
    if (
      counts.microphone + counts.system === 0 &&
      !this.manifest.offRecord &&
      !this.manifest.policyStopped
    )
      throw new Error("No meeting audio recorded");
    return counts;
  }
}

function validOffRecordBoundary(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    tracks.every((track) => {
      const samples = (value as Record<string, unknown>)[track];
      return typeof samples === "number" && Number.isSafeInteger(samples) && samples >= 0;
    })
  );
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
