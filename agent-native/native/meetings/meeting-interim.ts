import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { meetingAppEndpoint } from "./app-endpoint.ts";
import { MeetingIdentityRefusedError, MeetingIdentityRevokedError } from "./identity.ts";
import type { CaptureFetch } from "./meeting-chunk-recording.ts";
import {
  captureDataBytes,
  captureHeaderBytes as headerBytes,
  type ChunkTrack,
} from "./meeting-chunk-store.ts";
import { MeetingLocalTrack, type OpenLocalSpeech } from "./meeting-local-stream.ts";
import type {
  MeetingFinalSegment,
  MeetingTranscriptEvent,
  MeetingTranscriptIdentity,
} from "./meeting-widget-transcript.ts";
import type { MeetingTranscriptionLanguage } from "./preferences.ts";

const windowBytes = 3000 * 16 * 2;
/** The recording's first window is shorter so its first words show sooner. */
const firstWindowBytes = 1000 * 16 * 2;
const unavailableStatuses = new Set([404, 409, 502]);

type Options = MeetingTranscriptIdentity & {
  directory: string;
  baseUrl: string;
  transcriptionLanguage?: MeetingTranscriptionLanguage;
  tracks: ChunkTrack[];
  startOffsetMs(seq: number): number;
  isCurrent(): boolean;
  previewAllowed?(): boolean;
  fetch: CaptureFetch;
  emit(event: MeetingTranscriptEvent): void;
  report(error: unknown): void;
  openLocalSpeech?: OpenLocalSpeech | undefined;
};

async function readCaptureWindow(filePath: string, offset: number, size: number) {
  const file = await NodeFSP.open(filePath, "r");
  try {
    const wav = Buffer.alloc(headerBytes + size);
    if ((await file.read(wav, 0, headerBytes, 0)).bytesRead !== headerBytes) return;
    const declared = captureDataBytes(wav);
    if (declared === undefined || offset + size > declared) return;
    const { bytesRead } = await file.read(wav, headerBytes, size, headerBytes + offset);
    if (bytesRead !== size) return;
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(size, 40);
    return wav;
  } finally {
    await file.close();
  }
}

export async function assertActiveMeetingRecording(response: Response) {
  const result: unknown = await response.json();
  const recording =
    result && typeof result === "object" && "recording" in result ? result.recording : null;
  if (
    !recording ||
    typeof recording !== "object" ||
    !("status" in recording) ||
    recording.status !== "processing" ||
    !("captureStoppedAt" in recording) ||
    recording.captureStoppedAt !== null
  )
    throw new Error("Preview recording is no longer active");
}

export class MeetingInterim {
  private readonly abort = new AbortController();
  private readonly options: Options;
  private readonly identity: MeetingTranscriptIdentity;
  private readonly busy = new Set<ChunkTrack>();
  private readonly unavailable = new Set<ChunkTrack>();
  private readonly next = new Map<string, number>();
  private readonly finalized = new Set<string>();
  private readonly local = new Map<ChunkTrack, MeetingLocalTrack>();
  private readonly localSpeaking = new Set<ChunkTrack>();
  /** Where a failed on-device track stopped, so cloud preview picks up from there. */
  private readonly resume = new Map<ChunkTrack, { seq: number; offset: number }>();
  private registration?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(options: Options) {
    this.options = options;
    this.identity = {
      documentId: options.documentId,
      clientRecordingId: options.clientRecordingId,
    };
  }

  start(captureStartedAtUnixMs: number | undefined, registered = false): void {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]);
    this.registration = (
      registered ? Promise.resolve() : this.register(captureStartedAtUnixMs, signal)
    ).catch((error: unknown) => {
      this.handleError(error);
      for (const track of this.options.tracks) this.unavailable.add(track);
      if (this.timer) clearInterval(this.timer);
    });
    this.timer = setInterval(() => void this.poll(), 250);
    this.timer.unref();
    const open = this.options.openLocalSpeech;
    if (open)
      for (const track of this.options.tracks)
        void this.startLocal(track, open).catch((error: unknown) => this.handleError(error));
  }

  private async startLocal(track: ChunkTrack, open: OpenLocalSpeech) {
    const local: MeetingLocalTrack = new MeetingLocalTrack({
      ...this.identity,
      directory: this.options.directory,
      track,
      transcriptionLanguage: this.options.transcriptionLanguage,
      startOffsetMs: this.options.startOffsetMs,
      isCurrent: () => this.current() && !this.abort.signal.aborted,
      previewAllowed: () => this.previewAllowed(),
      emit: (event) => {
        if (this.local.get(track) === local) this.localSpeaking.add(track);
        this.options.emit(event);
      },
      onEnd: (error, position) => {
        if (this.local.get(track) !== local) return;
        this.local.delete(track);
        this.localSpeaking.delete(track);
        if (position) this.resume.set(track, position);
        this.handleError(error);
      },
    });
    this.local.set(track, local);
    if (!(await local.start(open)) && this.local.get(track) === local) this.local.delete(track);
  }

  private async register(captureStartedAtUnixMs: number | undefined, signal: AbortSignal) {
    const url = meetingAppEndpoint(
      this.options.baseUrl,
      "/_agent-native/actions/begin-meeting-recording",
    ).href;
    const begin = (transcriptionLanguage?: MeetingTranscriptionLanguage) => {
      signal.throwIfAborted();
      return this.options.fetch(url, {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
        body: JSON.stringify({ ...this.identity, captureStartedAtUnixMs, transcriptionLanguage }),
        signal,
      });
    };
    const { transcriptionLanguage } = this.options;
    let response = await begin(transcriptionLanguage);
    if (response.status === 400 && transcriptionLanguage) {
      const failure: unknown = await response.json().catch(() => null);
      if (
        failure &&
        typeof failure === "object" &&
        ("errorCode" in failure
          ? failure.errorCode === "action_invalid_parameters"
          : "error" in failure &&
            typeof failure.error === "string" &&
            failure.error.startsWith("Invalid action parameters"))
      )
        response = await begin();
    }
    if (!response.ok) throw new Error(`Preview registration failed (${response.status})`);
    await assertActiveMeetingRecording(response);
  }

  private current(): boolean {
    if (this.closed) return false;
    if (!this.options.isCurrent()) this.close();
    return !this.closed;
  }

  private previewAllowed(): boolean {
    return this.options.previewAllowed?.() ?? true;
  }

  private handleError(error: unknown) {
    if (this.abort.signal.aborted || !this.current()) return;
    if (
      error instanceof MeetingIdentityRevokedError &&
      !(error instanceof MeetingIdentityRefusedError)
    )
      this.close();
    else this.options.report(error);
  }

  async poll(): Promise<void> {
    if (!this.current() || this.abort.signal.aborted || !this.previewAllowed()) return;
    await this.registration;
    if (!this.current() || this.abort.signal.aborted) return;
    // Cloud keeps a track covered while its on-device model is still loading.
    const tracks = this.options.tracks.filter(
      (track) =>
        !this.busy.has(track) && !this.unavailable.has(track) && !this.localSpeaking.has(track),
    );
    if (!tracks.length) return;
    const names = NodeFSP.readdir(this.options.directory);
    await Promise.all(tracks.map((track) => this.pollTrack(track, names)));
  }

  private async pollTrack(track: ChunkTrack, names: Promise<string[]>) {
    this.busy.add(track);
    try {
      const pattern = new RegExp(`^${track}-(\\d+)(?:\\.part|-\\d+\\.wav)$`);
      const files = (await names)
        .flatMap((name) => {
          const match = pattern.exec(name);
          return match ? [{ name, seq: Number(match[1]) }] : [];
        })
        .sort((a, b) => a.seq - b.seq);
      for (const { name, seq } of files) {
        if (!this.current() || this.abort.signal.aborted || !this.previewAllowed()) return;
        const key = `${track}:${seq}`;
        const resume = this.resume.get(track);
        if (this.finalized.has(key) || (resume && seq < resume.seq)) continue;
        const offset = Math.max(this.next.get(key) ?? 0, resume?.seq === seq ? resume.offset : 0);
        const size = seq === 0 && offset === 0 ? firstWindowBytes : windowBytes;
        let audio;
        try {
          audio = await readCaptureWindow(
            NodePath.join(this.options.directory, name),
            offset,
            size,
          );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        if (!audio || this.finalized.has(key)) continue;
        if (!this.current() || this.abort.signal.aborted || !this.previewAllowed()) return;
        const response = await this.options.fetch(
          meetingAppEndpoint(this.options.baseUrl, "/api/meeting-recording-interim").href,
          {
            method: "POST",
            credentials: "include",
            redirect: "error",
            headers: { "X-Agent-Native-CSRF": "1" },
            body: this.form(track, audio),
            signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15000)]),
          },
        );
        if (!response.ok) {
          if (unavailableStatuses.has(response.status)) {
            this.unavailable.add(track);
            if (this.options.tracks.every((source) => this.unavailable.has(source)) && this.timer)
              clearInterval(this.timer);
          }
          throw new Error(`Preview transcription failed (${response.status})`);
        }
        const result: unknown = await response.json();
        if (!this.current() || this.abort.signal.aborted || this.finalized.has(key)) return;
        if (
          !result ||
          typeof result !== "object" ||
          !("text" in result) ||
          typeof result.text !== "string"
        )
          throw new Error("Invalid preview transcription response");
        this.next.set(key, offset + size);
        const text = result.text.trim().slice(0, 2000);
        if (text)
          this.options.emit({
            ...this.identity,
            kind: "interim",
            track,
            seq,
            startMs: this.options.startOffsetMs(seq) + offset / 32,
            text,
          });
        return;
      }
    } catch (error) {
      this.handleError(error);
    } finally {
      this.busy.delete(track);
    }
  }

  private form(track: ChunkTrack, audio: Uint8Array<ArrayBuffer>): FormData {
    const body = new FormData();
    body.set("documentId", this.identity.documentId);
    body.set("clientRecordingId", this.identity.clientRecordingId);
    body.set("track", track);
    body.set("file", new Blob([audio], { type: "audio/wav" }), `${track}.wav`);
    return body;
  }

  final(track: ChunkTrack, seq: number, segments: MeetingFinalSegment[]): void {
    if (!this.current()) return;
    const key = `${track}:${seq}`;
    if (this.finalized.has(key)) return;
    this.finalized.add(key);
    this.next.delete(key);
    this.options.emit({ ...this.identity, kind: "final", track, seq, segments });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.abort.abort();
    for (const local of this.local.values()) local.close();
    this.local.clear();
    this.localSpeaking.clear();
  }

  close(): void {
    this.closed = true;
    this.stop();
  }
}
