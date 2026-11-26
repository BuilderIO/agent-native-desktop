import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  captureDataBytes,
  captureHeaderBytes as headerBytes,
  type ChunkTrack,
} from "./meeting-chunk-store.ts";
import type {
  MeetingTranscriptEvent,
  MeetingTranscriptIdentity,
} from "./meeting-widget-transcript.ts";
import type { MeetingTranscriptionLanguage } from "./preferences.ts";

/** 160 ms of 16 kHz PCM16, a whole number of the engine's 512-sample admission blocks. */
const frameBytes = 5120;
/** Under one second, so each Float32 send stays within the socket's 64,000-byte frame limit. */
const maxReadBytes = frameBytes * 6;
const readyTimeoutMs = 30_000;
const warmIdleMs = 120_000;

function startCommand(transcriptionLanguage: MeetingTranscriptionLanguage | undefined): string {
  return JSON.stringify({
    type: "start",
    options: {
      speechLanguage: transcriptionLanguage === "en" ? "en" : "auto",
      speechTranslateToEnglish: false,
      speechCustomWords: [],
      speechRemoveFillerWords: true,
      speechSilenceFiltering: true,
    },
  });
}

export type TailRead =
  | { kind: "audio"; seq: number; offset: number; pcm: Float32Array<ArrayBuffer> }
  | { kind: "end"; seq: number; next: number };

/** Follows one track's growing capture chunks in order, one sample-aligned read at a time. */
export class MeetingPcmTailer {
  private readonly directory: string;
  private readonly pattern: RegExp;
  private seq: number | undefined;
  private offset = 0;
  // Held open so an uploaded chunk that is unlinked mid-read can still be finished.
  private file: NodeFSP.FileHandle | undefined;

  constructor(directory: string, track: ChunkTrack) {
    this.directory = directory;
    this.pattern = new RegExp(`^${track}-(\\d+)(?:\\.part|-(\\d+)\\.wav)$`);
  }

  position(): { seq: number; offset: number } | undefined {
    return this.seq === undefined ? undefined : { seq: this.seq, offset: this.offset };
  }

  async read(): Promise<TailRead | undefined> {
    const chunks = new Map<number, { name: string; samples?: number }>();
    for (const name of await NodeFSP.readdir(this.directory)) {
      const match = this.pattern.exec(name);
      if (!match) continue;
      const seq = Number(match[1]);
      if (match[2] !== undefined) chunks.set(seq, { name, samples: Number(match[2]) });
      else if (!chunks.has(seq)) chunks.set(seq, { name });
    }
    const seqs = [...chunks.keys()].sort((a, b) => a - b);
    this.seq ??= seqs[0];
    const seq = this.seq;
    if (seq === undefined) return;
    const chunk = chunks.get(seq);
    const later = seqs.find((candidate) => candidate > seq);
    if (!this.file) {
      if (!chunk) return later === undefined ? undefined : { kind: "end", seq, next: later };
      try {
        this.file = await NodeFSP.open(NodePath.join(this.directory, chunk.name), "r");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
    }
    const header = Buffer.alloc(headerBytes);
    if ((await this.file.read(header, 0, headerBytes, 0)).bytesRead !== headerBytes) return;
    const declared = captureDataBytes(header);
    if (declared === undefined) throw new Error("Unsupported capture audio format");
    const visible = Math.min(declared, (await this.file.stat()).size - headerBytes);
    // A listed .part is still being written; an unlisted chunk was finalized and uploaded.
    const complete = chunk
      ? chunk.samples !== undefined && visible >= chunk.samples * 2
      : later !== undefined;
    const end = chunk?.samples !== undefined && complete ? chunk.samples * 2 : visible;
    const available = end - this.offset;
    const length =
      complete && available <= maxReadBytes
        ? available - (available % 2)
        : Math.min(available - (available % frameBytes), maxReadBytes);
    if (length > 0) {
      const bytes = Buffer.alloc(length);
      const { bytesRead } = await this.file.read(bytes, 0, length, headerBytes + this.offset);
      if (bytesRead !== length) return;
      const offset = this.offset;
      const pcm = new Float32Array(length / 2);
      for (let index = 0; index < pcm.length; index++)
        pcm[index] = bytes.readInt16LE(index * 2) / 32768;
      return { kind: "audio", seq, offset, pcm };
    }
    if (!complete) return;
    await this.close();
    return { kind: "end", seq, next: later ?? seq + 1 };
  }

  consume(read: TailRead): void {
    if (read.kind === "audio") {
      this.offset = read.offset + read.pcm.length * 2;
    } else {
      this.seq = read.next;
      this.offset = 0;
    }
  }

  async close(): Promise<void> {
    const file = this.file;
    this.file = undefined;
    await file?.close();
  }
}

export type LocalSpeechHandlers = {
  open(): void;
  message(data: string): void;
  closed(): void;
};
export type LocalSpeechSocket = {
  send(data: string | Float32Array<ArrayBuffer>): void;
  close(): void;
};
/** Resolves undefined when the local backend has no compatible streaming model installed. */
export type OpenLocalSpeech = (
  handlers: LocalSpeechHandlers,
  transcriptionLanguage?: MeetingTranscriptionLanguage,
) => Promise<LocalSpeechSocket | undefined>;

export function connectLocalSpeech(url: string, handlers: LocalSpeechHandlers): LocalSpeechSocket {
  const socket = new WebSocket(url);
  socket.onopen = () => handlers.open();
  socket.onmessage = (event) => {
    if (typeof event.data === "string") handlers.message(event.data);
  };
  socket.onclose = () => handlers.closed();
  return { send: (data) => socket.send(data), close: () => socket.close() };
}

/** A stream started before any track needs it; its events wait until a track claims it. */
class WarmLocalSpeech {
  readonly socket: Promise<LocalSpeechSocket | undefined>;
  closed = false;
  private handlers: LocalSpeechHandlers | undefined;
  private readonly messages: string[] = [];

  constructor(
    open: OpenLocalSpeech,
    transcriptionLanguage: MeetingTranscriptionLanguage,
    onClosed: () => void,
  ) {
    this.socket = open({
      open: () =>
        void this.socket.then((socket) => socket?.send(startCommand(transcriptionLanguage))),
      message: (data) => {
        if (this.handlers) this.handlers.message(data);
        else this.messages.push(data);
      },
      closed: () => {
        if (this.handlers) return this.handlers.closed();
        this.closed = true;
        onClosed();
      },
    }).catch(() => undefined);
  }

  claim(handlers: LocalSpeechHandlers): void {
    // The claiming track only holds the socket once open() resolves, so it must see "ready" after that.
    setImmediate(() => {
      this.handlers = handlers;
      for (const message of this.messages.splice(0)) handlers.message(message);
      if (this.closed) handlers.closed();
    });
  }
}

/**
 * Loads on-device models before a recording asks for them: `warm` starts streams, and `open` hands
 * one out when it is waiting, else connects a fresh one. Unclaimed streams close after two minutes.
 */
export function createLocalSpeechPool(open: OpenLocalSpeech) {
  let waiting: WarmLocalSpeech[] = [];
  let waitingLanguage: MeetingTranscriptionLanguage = "multi";
  let idle: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    for (const stream of waiting.splice(0)) void stream.socket.then((socket) => socket?.close());
  };
  return {
    warm(count: number, transcriptionLanguage: MeetingTranscriptionLanguage): void {
      if (waitingLanguage !== transcriptionLanguage) release();
      waitingLanguage = transcriptionLanguage;
      if (waiting.length >= count) return;
      clearTimeout(idle);
      idle = setTimeout(release, warmIdleMs);
      idle.unref();
      while (waiting.length < count) {
        const stream: WarmLocalSpeech = new WarmLocalSpeech(open, transcriptionLanguage, () => {
          waiting = waiting.filter((candidate) => candidate !== stream);
        });
        waiting.push(stream);
      }
    },
    open: (async (handlers, transcriptionLanguage = "multi") => {
      if (waitingLanguage !== transcriptionLanguage) release();
      const stream = waiting.shift();
      const socket = await stream?.socket;
      if (!stream || !socket || stream.closed) return open(handlers);
      stream.claim(handlers);
      return socket;
    }) satisfies OpenLocalSpeech,
  };
}

type TrackOptions = MeetingTranscriptIdentity & {
  directory: string;
  track: ChunkTrack;
  transcriptionLanguage?: MeetingTranscriptionLanguage | undefined;
  startOffsetMs(seq: number): number;
  isCurrent(): boolean;
  previewAllowed?(): boolean;
  emit(event: MeetingTranscriptEvent): void;
  /** Called at most once, when connecting or streaming fails; never after close(). */
  onEnd(error: Error, position: { seq: number; offset: number } | undefined): void;
};

/** Streams one track's capture to on-device recognition, one recognition segment per capture chunk. */
export class MeetingLocalTrack {
  private readonly options: TrackOptions;
  private readonly tailer: MeetingPcmTailer;
  private socket: LocalSpeechSocket | undefined;
  private timer?: ReturnType<typeof setInterval>;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private reading: Promise<void> | undefined;
  private closed = false;
  private sentSeq: number | undefined;
  /** Chunks whose segment the backend has not closed yet, oldest first. */
  private readonly segments: number[] = [];
  private readonly sentMs = new Map<number, number>();
  private revision = 0;

  constructor(options: TrackOptions) {
    this.options = options;
    this.tailer = new MeetingPcmTailer(options.directory, options.track);
  }

  /** False when no compatible model is installed; failures to connect end the track instead. */
  async start(open: OpenLocalSpeech): Promise<boolean> {
    let socket;
    try {
      socket = await open(
        {
          open: () => this.socket?.send(startCommand(this.options.transcriptionLanguage)),
          message: (data) => this.receive(data),
          closed: () => this.fail(new Error("On-device transcription closed")),
        },
        this.options.transcriptionLanguage,
      );
    } catch (error) {
      this.fail(error);
      return true;
    }
    if (!socket) return false;
    if (this.closed) {
      socket.close();
      return true;
    }
    this.socket = socket;
    this.readyTimer = setTimeout(
      () => this.fail(new Error("On-device transcription did not start")),
      readyTimeoutMs,
    );
    this.readyTimer.unref();
    return true;
  }

  private receive(data: string): void {
    if (this.closed) return;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return this.fail(new Error("Invalid on-device transcription event"));
    }
    if (!event || typeof event !== "object" || !("type" in event)) return;
    if (event.type === "ready") {
      clearTimeout(this.readyTimer);
      this.timer = setInterval(() => void this.tick(), 100);
      this.timer.unref();
      void this.tick();
    } else if (event.type === "update") {
      const text = "text" in event ? event.text : null;
      if (
        text &&
        typeof text === "object" &&
        "committed" in text &&
        typeof text.committed === "string" &&
        "tentative" in text &&
        typeof text.tentative === "string"
      )
        this.publish(text.committed, text.tentative);
    } else if (event.type === "segment") {
      if ("text" in event && typeof event.text === "string") this.publish(event.text, "");
      const seq = this.segments.shift();
      if (seq !== undefined) this.sentMs.delete(seq);
    } else if (event.type === "error") {
      this.fail(
        new Error("message" in event && typeof event.message === "string" ? event.message : ""),
      );
    }
  }

  private publish(committed: string, tentative: string): void {
    const seq = this.segments[0];
    if (seq === undefined) return;
    if (!this.options.isCurrent()) return this.close();
    this.options.emit({
      documentId: this.options.documentId,
      clientRecordingId: this.options.clientRecordingId,
      kind: "local",
      track: this.options.track,
      seq,
      revision: ++this.revision,
      startMs: this.sentMs.get(seq) ?? this.options.startOffsetMs(seq),
      committed,
      tentative,
    });
  }

  /** Sends all audio captured since the last tick; overlapping calls share one pass. */
  tick(): Promise<void> {
    this.reading ??= this.send().finally(() => {
      this.reading = undefined;
    });
    return this.reading;
  }

  private async send(): Promise<void> {
    const socket = this.socket;
    if (this.closed || !socket) return;
    if (!this.options.isCurrent()) return this.close();
    const allowed = () => !this.closed && (this.options.previewAllowed?.() ?? true);
    if (!allowed()) return;
    try {
      for (
        let read = await this.tailer.read();
        read && allowed();
        read = await this.tailer.read()
      ) {
        if (!this.options.isCurrent()) return this.close();
        if (read.kind === "end") {
          if (this.sentSeq === read.seq) socket.send(JSON.stringify({ type: "segment" }));
          this.tailer.consume(read);
          this.sentSeq = undefined;
          continue;
        }
        if (this.sentSeq !== read.seq) {
          this.segments.push(read.seq);
          this.sentSeq = read.seq;
        }
        this.sentMs.set(
          read.seq,
          this.options.startOffsetMs(read.seq) + (read.offset + read.pcm.length * 2) / 32,
        );
        socket.send(read.pcm);
        this.tailer.consume(read);
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    const position = this.tailer.position();
    this.close();
    this.options.onEnd(
      error instanceof Error ? error : new Error("On-device transcription failed"),
      position,
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.readyTimer);
    this.socket?.close();
    void this.tailer.close().catch(() => {});
  }
}
