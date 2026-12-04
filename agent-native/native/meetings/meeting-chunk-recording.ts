import { meetingAppEndpoint, meetingJournalMatchesApp } from "./app-endpoint.ts";
import { MeetingIdentityRefusedError, MeetingIdentityUnavailableError } from "./identity.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { MeetingChunkStore, type StoredChunk } from "./meeting-chunk-store.ts";
import { readMeetingRecordingStatus, type RecordingStopReason } from "./live-note.ts";
import {
  authorizeMeetingRecording,
  postRecordingAction,
  readRecordingError,
  transcribingPolicyError,
  TranscribingPolicyRefused,
  type TranscribingPolicyNotice,
} from "./transcribing-policy.ts";
import { assertActiveMeetingRecording, MeetingInterim } from "./meeting-interim.ts";
import type { OpenLocalSpeech } from "./meeting-local-stream.ts";
import type { MeetingFinalSegment, MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";
import {
  DEFAULT_TRANSCRIPTION_LANGUAGE,
  type MeetingTranscriptionLanguage,
} from "./preferences.ts";

type CapabilityApp = { id: string };
type CapabilityResult =
  | { status: "ok"; captureStartedAtUnixMs?: number }
  | { status: "unavailable"; reason: string };
export interface CaptureRouter {
  call(
    app: CapabilityApp,
    capability: string,
    method: string,
    params: Record<string, unknown>,
    revalidate?: () => void,
  ): Promise<CapabilityResult>;
}
export type CaptureFetch = (url: string, init: RequestInit) => Promise<Response>;
type CaptureStartup = {
  isCurrent(): boolean;
  authorize(): Promise<void>;
  presentPolicy?(decision: TranscribingPolicyNotice, retryInMs?: number): Promise<boolean>;
  requirePolicyAuthorization?: boolean;
};
export interface BoundCaptureSession {
  valid: boolean;
  assertValid(): void;
  fetch: CaptureFetch;
}
/** A cancellable sleep that uses the global timer, so tests can drive the retry backoff deterministically. */
function retryPause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const TRANSCRIPT_SYNC_RETRY_MS = 60_000;

export function isMeetingSyncRetryable(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    error instanceof MeetingIdentityUnavailableError ||
    error instanceof MeetingIdentityRefusedError ||
    (error instanceof Error &&
      (error.name === "TimeoutError" || error.message.startsWith("net::ERR_"))) ||
    (error instanceof ChunkUploadError && error.retryable)
  );
}

function captureRecordingDirectory(userData: string, appId: string, recordingId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(recordingId))
    throw new Error("Invalid recording ID");
  return NodePath.join(
    userData,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update(appId).digest("hex"),
    recordingId,
  );
}

type Context = {
  app: CapabilityApp;
  scope: string;
  baseUrl: string;
};
/**
 * Failed upload cycles the widget tolerates before it is told the call failed: `upload` retries each chunk
 * itself first, then this many cycles (~15 s at the backoff below) have to fail before the error state is
 * the truth. Every cycle is logged with its reason, so a blip is never hidden, only not fatal.
 */
const UPLOAD_FAILURES_BEFORE_REPORT = 5;

/** What a failed upload cycle means: keep retrying (and log), or tell the widget the call has failed. */
export function uploadFailureOutcome(
  consecutiveFailures: number,
  fatal: boolean,
): "report" | "retry" {
  return fatal || consecutiveFailures >= UPLOAD_FAILURES_BEFORE_REPORT ? "report" : "retry";
}

/** Backoff between failed upload cycles, capped so a long outage keeps trying every half minute. */
export function uploadRetryDelayMs(consecutiveFailures: number): number {
  return Math.min(30_000, 500 * 2 ** Math.max(0, consecutiveFailures - 1));
}

type Owned = Context & { session?: BoundCaptureSession };
type Active = {
  context: Owned;
  store: MeetingChunkStore;
  interim?: MeetingInterim;
  abort: AbortController;
  running: boolean;
  finalized: boolean;
  checkpoint?: Promise<void>;
  deleted?: true;
  policyAuthorized?: true;
  worker: Promise<unknown> | null;
  timer: ReturnType<typeof setTimeout> | null;
  failures: number;
  warning?: string;
  fatal: ChunkUploadError | null;
  legacyChunkUpload?: true;
  legacySpeakerUpload?: true;
};

export type RecordingFinishIntent = "off_record_requested" | "calendar_policy";
type FinishReason = "document_deleted" | "off_record_requested" | undefined;

export class ChunkUploadError extends Error {
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly errorCode: string | undefined;
  constructor(message: string, retryable: boolean, status?: number, errorCode?: string) {
    super(message);
    this.retryable = retryable;
    this.status = status;
    this.errorCode = errorCode;
  }
}

/**
 * The app's own upload route lives under its base path (e.g. /meeting-notes-2); a
 * leading-slash request would resolve to the server root and 404.
 */
export function meetingRecordingUrl(appBaseUrl: string): string {
  return meetingAppEndpoint(appBaseUrl, "/api/meeting-recording").toString();
}

export function isPermanentChunkConflict(error: unknown): boolean {
  return error instanceof ChunkUploadError && error.status === 409 && !error.retryable;
}

export class MeetingChunkRecording {
  private active: Active | null = null;
  private pendingContext: Owned | null = null;
  private recovering: Promise<FinishReason> | null = null;
  private recoveryContext: Owned | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastContext: Owned | null = null;
  private lastRecordingId: string | undefined;
  private discarding: Promise<void> | null = null;
  private starting: Promise<void> | null = null;
  private stopping: Promise<FinishReason> | null = null;
  private epoch = 0;
  private cancelling = false;

  private readonly router: CaptureRouter;
  private readonly context: () => Context | null;
  private readonly fetchSession: CaptureFetch;
  private readonly userData: string;
  private readonly report: (error: unknown) => void;
  private readonly terminateCapture: (appId: string) => Promise<void>;
  private readonly captureSystem: boolean;
  private readonly transcriptionLanguage: MeetingTranscriptionLanguage;
  private readonly bindSession: ((context: Context) => Promise<BoundCaptureSession>) | undefined;
  private readonly log: (line: string) => void;
  private readonly onRemoteStop: ((id: string, reason: RecordingStopReason) => void) | undefined;
  private readonly onUploadWarning: ((warning: boolean, error?: unknown) => void) | undefined;
  private readonly onTranscript: ((event: MeetingTranscriptEvent) => void) | undefined;
  private readonly openLocalSpeech: OpenLocalSpeech | undefined;
  constructor(
    router: CaptureRouter,
    context: () => Context | null,
    fetchSession: CaptureFetch,
    userData: string,
    report: (error: unknown) => void,
    terminateCapture: (appId: string) => Promise<void> = async () => {
      throw new Error("Cannot confirm capture helper has stopped");
    },
    bindSession?: (context: Context) => Promise<BoundCaptureSession>,
    sources: { systemAudio: boolean } = { systemAudio: true },
    log: (line: string) => void = () => {},
    options?: {
      transcriptionLanguage?: MeetingTranscriptionLanguage | undefined;
      onRemoteStop?: (id: string, reason: RecordingStopReason) => void;
      onUploadWarning?: (warning: boolean, error?: unknown) => void;
      onTranscript?: (event: MeetingTranscriptEvent) => void;
      openLocalSpeech?: OpenLocalSpeech;
    },
  ) {
    if (typeof sources.systemAudio !== "boolean") throw new Error("Invalid meeting audio source");
    this.captureSystem = sources.systemAudio;
    this.transcriptionLanguage = options?.transcriptionLanguage ?? DEFAULT_TRANSCRIPTION_LANGUAGE;
    this.router = router;
    this.context = context;
    this.fetchSession = fetchSession;
    this.userData = userData;
    this.report = report;
    this.terminateCapture = terminateCapture;
    this.bindSession = bindSession;
    this.log = log;
    this.onRemoteStop = options?.onRemoteStop;
    this.onUploadWarning = options?.onUploadWarning;
    this.onTranscript = options?.onTranscript;
    this.openLocalSpeech = options?.openLocalSpeech;
  }

  private validate(context: Owned): void {
    const current = this.context();
    context.session?.assertValid();
    if (
      this.cancelling ||
      !current ||
      current.scope !== context.scope ||
      current.app.id !== context.app.id ||
      current.baseUrl !== context.baseUrl
    )
      throw new Error("Meeting account changed");
  }

  needsDiscard(): boolean {
    const previous =
      this.active?.context ?? this.pendingContext ?? this.recoveryContext ?? this.lastContext;
    if (!previous) return false;
    if (previous.session && !previous.session.valid) return true;
    const current = this.context();
    return (
      !current ||
      current.scope !== previous.scope ||
      current.app.id !== previous.app.id ||
      current.baseUrl !== previous.baseUrl
    );
  }

  currentRecording(): {
    clientRecordingId: string;
    captureStartedAtUnixMs?: number;
    policyAuthorized?: true;
  } | null {
    const active = this.active;
    if (!active) return null;
    this.validate(active.context);
    return {
      clientRecordingId: active.store.manifest.id,
      ...(active.policyAuthorized && { policyAuthorized: true }),
      ...(active.store.manifest.captureStartedAtUnixMs === undefined
        ? {}
        : { captureStartedAtUnixMs: active.store.manifest.captureStartedAtUnixMs }),
    };
  }

  start(
    documentId: string,
    expectedScope?: string,
    signal?: AbortSignal,
    startup?: CaptureStartup,
  ): Promise<void> {
    if (this.starting || this.discarding)
      return Promise.reject(new Error("Meeting capture is busy"));
    const epoch = this.epoch;
    const starting = this.startCapture(documentId, epoch, expectedScope, signal, startup);
    this.starting = starting;
    void starting.then(
      () => {
        if (this.starting === starting) this.starting = null;
      },
      () => {
        if (this.starting === starting) this.starting = null;
      },
    );
    return starting;
  }

  private async startCapture(
    documentId: string,
    epoch: number,
    expectedScope?: string,
    signal?: AbortSignal,
    startup?: CaptureStartup,
  ): Promise<void> {
    if (this.active || this.pendingContext || this.recovering)
      throw new Error("Meeting capture is busy");
    if (!documentId || documentId.length > 128) throw new Error("Invalid meeting note");
    const current = this.context();
    if (!current?.scope) throw new Error("Meeting account unavailable");
    if (expectedScope !== undefined && current.scope !== expectedScope)
      throw new Error("Meeting account changed");
    const context: Owned = { ...current };
    this.pendingContext = context;
    this.lastContext = context;
    const id = NodeCrypto.randomUUID();
    const directory = captureRecordingDirectory(this.userData, context.app.id, id);
    let store: MeetingChunkStore | null = null;
    let recoverFailedStart = false;
    let nativeStartAttempted = false;
    try {
      if (this.bindSession) context.session = await this.bindSession(current);
      const validate = () => {
        if (this.epoch !== epoch) throw new Error("Meeting capture cancelled");
        if (signal?.aborted) throw new Error("The listening indicator closed");
        this.validate(context);
      };
      const validateStartup = () => {
        validate();
        if (startup?.isCurrent() === false) throw new Error("Meeting session changed");
      };
      validateStartup();
      const fetch = context.session?.fetch ?? this.fetchSession;
      const attempt = { documentId, clientRecordingId: id };
      const authorization =
        startup?.presentPolicy && signal
          ? await authorizeMeetingRecording({
              fetch,
              baseUrl: context.baseUrl,
              attempt,
              signal,
              isCurrent: startup.isCurrent,
              present: startup.presentPolicy,
              allowLegacy: !startup.requirePolicyAuthorization,
            })
          : undefined;
      validateStartup();
      const emit = context.session ? this.onTranscript : undefined;
      await NodeFSP.mkdir(NodePath.dirname(directory), { recursive: true, mode: 0o700 });
      store = await MeetingChunkStore.create(directory, {
        version: 1,
        id,
        documentId,
        scope: context.scope,
        appId: context.app.id,
        baseUrl: context.baseUrl,
        finalized: false,
        systemAudio: this.captureSystem,
        transcriptionLanguage: this.transcriptionLanguage,
        firstChunkDurationMs: 10000,
        ...(emit || authorization ? { interimRegistration: "possible" } : {}),
        ...(authorization && { abandoned: true }),
        chunks: [],
      });
      if (authorization) await startup?.authorize();
      validateStartup();
      nativeStartAttempted = true;
      const result = await this.router.call(
        context.app,
        "capture.audio@1",
        "start",
        { recordingId: id },
        authorization ? validateStartup : validate,
      );
      if (result.status !== "ok") throw new Error(result.reason);
      if (result.captureStartedAtUnixMs !== undefined) {
        if (
          !Number.isSafeInteger(result.captureStartedAtUnixMs) ||
          result.captureStartedAtUnixMs <= 0
        )
          throw new Error("Invalid capture helper start time");
        store.manifest.captureStartedAtUnixMs = result.captureStartedAtUnixMs;
        validate();
        await store.save();
        validate();
      }
      if (authorization && signal) {
        const registration = {
          ...attempt,
          policyAuthorization: authorization,
          captureStartedAtUnixMs: store.manifest.captureStartedAtUnixMs,
        };
        const response = await postRecordingAction(
          fetch,
          context.baseUrl,
          "begin-meeting-recording",
          registration,
          signal,
        );
        validateStartup();
        if (!response.ok) {
          const decision = transcribingPolicyError(
            response.status,
            await readRecordingError(response),
          );
          validateStartup();
          if (decision) throw new TranscribingPolicyRefused(decision, documentId);
          throw new Error(`Meeting recording registration failed (${response.status})`);
        }
        await assertActiveMeetingRecording(response);
        validateStartup();
        delete store.manifest.abandoned;
        await store.save();
      }
      const active: Active = {
        context,
        store,
        ...(authorization && { policyAuthorized: true }),
        abort: new AbortController(),
        running: true,
        finalized: false,
        worker: null,
        timer: null,
        failures: 0,
        fatal: null,
      };
      this.active = active;
      validateStartup();
      if (startup && !authorization) await startup.authorize();
      validateStartup();
      this.lastRecordingId = store.manifest.id;
      this.schedule(active, 0);
      if (emit) {
        active.interim = new MeetingInterim({
          directory,
          baseUrl: context.baseUrl,
          documentId,
          clientRecordingId: id,
          transcriptionLanguage: this.transcriptionLanguage,
          tracks: this.captureSystem ? ["microphone", "system"] : ["microphone"],
          startOffsetMs: (seq) => active.store.startOffsetMs({ seq }),
          previewAllowed: () => active.store.manifest.offRecord === undefined,
          isCurrent: () => {
            try {
              this.validate(context);
              return this.active === active;
            } catch {
              return false;
            }
          },
          fetch: this.send(active),
          emit,
          report: (error) =>
            this.log(`capture: ${error instanceof Error ? error.message : "Preview unavailable"}`),
          openLocalSpeech: this.openLocalSpeech,
        });
        active.interim.start(store.manifest.captureStartedAtUnixMs, authorization !== undefined);
      }
    } catch (error) {
      const stale = signal?.aborted || startup?.isCurrent() === false;
      if (store && nativeStartAttempted && stale) {
        store.manifest.abandoned = true;
        await store.save().catch(() => this.log("capture: could not mark stale recording journal"));
      }
      if (this.active) {
        const active = this.active;
        active.interim?.close();
        active.running = false;
        try {
          await this.stopNative(active);
        } catch (stopError) {
          throw new Error(
            "Native capture could not be confirmed stopped after start failed; recording journal preserved",
            { cause: stopError },
          );
        }
        this.active = null;
      } else if (store && nativeStartAttempted) {
        try {
          await this.terminateCapture(context.app.id);
          await MeetingChunkStore.waitForLease(directory);
        } catch (stopError) {
          throw new Error(
            "Native capture could not be confirmed stopped after start failed; recording journal preserved",
            { cause: stopError },
          );
        }
      }
      if (store) {
        const names = await NodeFSP.readdir(directory);
        const hasAudio = names.some((name) =>
          /^(microphone|system)-\d+(?:\.part|-\d+\.wav)$/.test(name),
        );
        if (
          hasAudio &&
          !store.manifest.abandoned &&
          !stale &&
          this.epoch === epoch &&
          !this.cancelling
        ) {
          recoverFailedStart = true;
        } else await NodeFSP.rm(directory, { recursive: true, force: true });
      }
      throw error;
    } finally {
      this.pendingContext = null;
      if (recoverFailedStart) void this.recover().catch(this.report);
    }
  }

  async interrupt(): Promise<void> {
    this.stopInterim();
    const context = this.active?.context ?? this.pendingContext;
    if (context) await this.terminateCapture(context.app.id);
  }

  stopInterim(): void {
    this.active?.interim?.stop();
  }

  holdOffRecord(recordingId: string): Promise<void> {
    const active = this.active;
    if (!active?.running || active.store.manifest.id !== recordingId)
      throw new Error("This note is not recording");
    this.validate(active.context);
    return active.store.holdOffRecord();
  }

  async releaseOffRecord(recordingId: string): Promise<void> {
    const active = this.active;
    if (!active?.running || active.store.manifest.id !== recordingId) return;
    this.validate(active.context);
    await active.store.releaseOffRecord();
  }

  abortUploads(): void {
    this.active?.abort.abort();
  }

  private schedule(active: Active, delay: number): void {
    if (!active.running || active.abort.signal.aborted) return;
    active.timer = setTimeout(() => {
      active.timer = null;
      const work = this.uploadPending(active);
      active.worker = work;
      void work.then(
        () => {
          if (active.failures > 0) {
            this.log(
              `meetings: the audio upload recovered after ${active.failures} failed attempts`,
            );
          }
          if (active.warning !== undefined) {
            if (active.running) this.onUploadWarning?.(false);
            delete active.warning;
          }
          active.failures = 0;
          if (active.worker === work) active.worker = null;
          this.schedule(active, 1000);
        },
        (error: unknown) => {
          if (active.worker === work) active.worker = null;
          if (active.abort.signal.aborted) return;
          const fatal = error instanceof ChunkUploadError && !error.retryable;
          if (fatal) active.fatal = error;
          if (!active.running) return;
          active.failures += 1;
          if (uploadFailureOutcome(active.failures, fatal) === "report") {
            if (!fatal && this.onUploadWarning) {
              this.log(
                `meetings: the audio upload is still failing (attempt ${active.failures}); keeping recording alive and retrying: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
              const warning = (error instanceof ChunkUploadError && error.errorCode) || "";
              if (active.warning !== warning) {
                active.warning = warning;
                this.onUploadWarning(true, error);
              }
            } else {
              this.report(error);
            }
          } else
            this.log(
              `meetings: the audio upload failed (attempt ${active.failures}); retrying: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          if (!fatal) this.schedule(active, uploadRetryDelayMs(active.failures));
        },
      );
    }, delay);
  }

  private logPending(active: Active, stage: string): void {
    const chunks = active.store.manifest.chunks;
    const uploaded = chunks.filter((chunk) => chunk.uploaded).length;
    this.log(`capture: ${stage} uploaded=${uploaded} total=${chunks.length}`);
    if (chunks.length > 0 && uploaded < chunks.length)
      this.log(`capture: ${stage} incomplete; the audio that did not upload is still on disk`);
  }

  private async uploadPending(active: Active): Promise<void> {
    this.validate(active.context);
    active.abort.signal.throwIfAborted();
    await active.store.discover();
    active.abort.signal.throwIfAborted();
    const pending = active.store.manifest.chunks
      .filter((chunk) => !chunk.uploaded && active.store.allows(chunk))
      .sort((a, b) => a.seq - b.seq || a.track.localeCompare(b.track));
    for (const chunk of pending) await this.upload(active, chunk);
  }

  private async upload(active: Active, chunk: StoredChunk): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.uploadOnce(active, chunk);
        return;
      } catch (error) {
        // Re-binding the session here would change nothing: the flow's bindSession re-reads the same
        // Electron session it already holds, so a retry would carry the same credentials. Say exactly
        // what the server refused and stop, instead of pretending a renewal happened.
        if (
          active.abort.signal.aborted ||
          (error instanceof ChunkUploadError && !error.retryable) ||
          attempt >= 3
        ) {
          if (error instanceof ChunkUploadError)
            this.log(
              `capture: chunk upload rejected ${chunk.track}#${chunk.seq} ${error.message} retryable=${error.retryable}`,
            );
          throw error;
        }
        await retryPause(250 * 2 ** attempt, active.abort.signal);
      }
    }
  }

  private send(active: Active): CaptureFetch {
    return active.context.session ? active.context.session.fetch : this.fetchSession;
  }

  private async uploadOnce(active: Active, chunk: StoredChunk): Promise<void> {
    this.validate(active.context);
    if (!active.store.allows(chunk)) return;
    const file = await NodeFSP.readFile(active.store.file(chunk));
    if (!active.store.allows(chunk)) return;
    if (!file.length || file.length > 4 * 1024 * 1024)
      throw new Error("Invalid meeting audio chunk");
    const { documentId, id, captureStartedAtUnixMs, transcriptionLanguage } = active.store.manifest;
    const audio = new Blob([file], { type: "audio/wav" });
    const observations = active.legacySpeakerUpload
      ? []
      : await active.store.speakerObservations(chunk);
    const speakers = observations.length ? JSON.stringify(observations) : undefined;
    const upload = async (
      language?: MeetingTranscriptionLanguage,
      speakerObservations?: string,
    ) => {
      this.validate(active.context);
      active.abort.signal.throwIfAborted();
      if (!active.store.allows(chunk)) return;
      const body = new FormData();
      body.set("documentId", documentId);
      body.set("clientRecordingId", id);
      body.set("track", chunk.track);
      body.set("seq", String(chunk.seq));
      body.set("startOffsetMs", String(active.store.startOffsetMs(chunk)));
      body.set("durationMs", String(Math.max(1, Math.round(chunk.samples / 16))));
      if (captureStartedAtUnixMs !== undefined)
        body.set("captureStartedAtUnixMs", String(captureStartedAtUnixMs));
      if (language) body.set("transcriptionLanguage", language);
      if (speakerObservations) body.set("speakerObservations", speakerObservations);
      body.set("file", audio, `${chunk.track}-${chunk.seq}.wav`);
      const response = await this.send(active)(meetingRecordingUrl(active.context.baseUrl), {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { "X-Agent-Native-CSRF": "1" },
        body,
        // Synchronous chunk transcription on the server allows up to 180s; a 30s client timeout
        // aborted slow 60s chunks mid-transcription and tripped the server's 409 in-progress lease.
        signal: AbortSignal.any([active.abort.signal, AbortSignal.timeout(180_000)]),
      });
      active.abort.signal.throwIfAborted();
      return response;
    };
    const language = active.legacyChunkUpload ? undefined : transcriptionLanguage;
    let response = await upload(language, speakers);
    if (!response) return;
    let failure = response.ok ? undefined : await readRecordingError(response);
    const rejectedUploadFields = () =>
      response?.status === 400 &&
      failure?.code === "invalid_upload" &&
      failure.detail &&
      "error" in failure.detail &&
      failure.detail.error === "Invalid recording upload fields";
    if (speakers && response.status === 400 && failure?.code === "invalid_upload") {
      const rejectedFields = rejectedUploadFields();
      response = await upload(language);
      if (!response) return;
      failure = response.ok ? undefined : await readRecordingError(response);
      if (response.ok || rejectedFields) active.legacySpeakerUpload = true;
    }
    if (language && rejectedUploadFields()) {
      active.legacyChunkUpload = true;
      response = await upload();
      if (!response) return;
      failure = response.ok ? undefined : await readRecordingError(response);
    }
    active.abort.signal.throwIfAborted();
    if (failure) {
      let message = `Meeting chunk upload failed (${response.status})`;
      const { code: errorCode, detail } = failure;
      if (
        (response.status === 404 || response.status === 409) &&
        errorCode === "document_deleted"
      ) {
        this.validate(active.context);
        active.abort.signal.throwIfAborted();
        this.markDeleted(active);
        this.onRemoteStop?.(active.store.manifest.id, errorCode);
        active.abort.signal.throwIfAborted();
      }
      if (response.status === 409 && errorCode === "recording_stopped") {
        // The server already recorded this post-stop chunk as completed so finish() balances counts.
        this.log(`capture: server requested stop on ${chunk.track}#${chunk.seq}; stopping capture`);
        this.validate(active.context);
        active.abort.signal.throwIfAborted();
        await active.store.uploaded(chunk);
        active.abort.signal.throwIfAborted();
        active.interim?.stop();
        this.publishFinal(active, chunk, []);
        this.onRemoteStop?.(active.store.manifest.id, errorCode);
        return;
      }
      if (errorCode) message += `: ${errorCode}`;
      if (
        detail &&
        typeof detail === "object" &&
        "message" in detail &&
        typeof detail.message === "string"
      )
        message += `: ${detail.message}`;
      const retryable =
        (response.status === 409 && errorCode === "recording_in_progress") ||
        response.status === 401 ||
        (detail &&
        typeof detail === "object" &&
        "retryable" in detail &&
        typeof detail.retryable === "boolean"
          ? detail.retryable
          : response.status === 403 ||
            response.status === 408 ||
            response.status === 429 ||
            response.status >= 500);
      const error = new ChunkUploadError(message, retryable, response.status, errorCode);
      if (isPermanentChunkConflict(error)) {
        this.validate(active.context);
        active.abort.signal.throwIfAborted();
        active.store.manifest.uploadConflict = message;
        await active.store.save();
      }
      throw error;
    }
    const bodyBytes = await response.arrayBuffer();
    this.validate(active.context);
    active.abort.signal.throwIfAborted();
    await active.store.uploaded(chunk);
    active.abort.signal.throwIfAborted();
    if (active.interim) this.publishFinal(active, chunk, readFinalSegments(bodyBytes));
  }

  private publishFinal(active: Active, chunk: StoredChunk, segments: MeetingFinalSegment[]): void {
    try {
      active.interim?.final(chunk.track, chunk.seq, segments);
    } catch (error) {
      this.log(`capture: ${error instanceof Error ? error.message : "Final preview unavailable"}`);
    }
  }

  private async finish(active: Active): Promise<FinishReason> {
    this.validate(active.context);
    const { offRecord, interrupted, policyStopped } = active.store.manifest;
    const chunkCounts = active.store.counts(
      !!offRecord || interrupted === true || policyStopped === true,
    );
    const reason = offRecord ? "off_record_requested" : undefined;
    active.abort.signal.throwIfAborted();
    const response = await this.send(active)(
      meetingAppEndpoint(
        active.context.baseUrl,
        "/_agent-native/actions/finish-meeting-recording",
      ).toString(),
      {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          "X-Agent-Native-CSRF": "1",
        },
        body: JSON.stringify({
          documentId: active.store.manifest.documentId,
          clientRecordingId: active.store.manifest.id,
          chunkCounts,
          ...(reason ? { reason } : {}),
        }),
        signal: AbortSignal.any([active.abort.signal, AbortSignal.timeout(60_000)]),
      },
    );
    active.abort.signal.throwIfAborted();
    if (
      (response.status === 404 || response.status === 409) &&
      (await readRecordingError(response)).code === "document_deleted"
    ) {
      this.validate(active.context);
      active.abort.signal.throwIfAborted();
      this.markDeleted(active);
      return "document_deleted";
    }
    if (!response.ok)
      throw new ChunkUploadError(
        `Meeting recording finish failed (${response.status})`,
        response.status === 401 ||
          response.status === 403 ||
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500,
      );
    const result: unknown = await response.json();
    const status =
      result && typeof result === "object" && "status" in result
        ? result.status
        : result &&
            typeof result === "object" &&
            "recording" in result &&
            result.recording &&
            typeof result.recording === "object" &&
            "status" in result.recording
          ? result.recording.status
          : null;
    if (status !== "complete" && status !== "completed")
      throw new ChunkUploadError("Meeting recording is incomplete", status === "processing");
    this.validate(active.context);
    active.abort.signal.throwIfAborted();
    await NodeFSP.rm(active.store.directory, { recursive: true, force: true });
    return reason;
  }

  private async stopNative(active: Active): Promise<boolean> {
    try {
      const result = await this.router.call(active.context.app, "capture.audio@1", "stop", {});
      if (result.status !== "ok") throw new Error(result.reason);
      return false;
    } catch (error) {
      await this.terminateCapture(active.context.app.id);
      await MeetingChunkStore.waitForLease(active.store.directory);
      this.report(error);
      return true;
    }
  }

  private markDeleted(active: Active): void {
    active.deleted = true;
    active.running = false;
    if (active.timer) clearTimeout(active.timer);
    active.timer = null;
    active.abort.abort();
    active.interim?.close();
  }

  discardRecording(recordingId: string): Promise<FinishReason> | undefined {
    const active = this.active;
    if (!active || active.store.manifest.id !== recordingId) return;
    this.validate(active.context);
    this.markDeleted(active);
    return this.stop();
  }

  stop(intent?: RecordingFinishIntent, captureClosed?: () => void): Promise<FinishReason> {
    if (this.stopping) return this.stopping;
    if (this.recovering) return this.recovering;
    const work = this.stopCapture(intent, captureClosed);
    this.stopping = work
      .then((reason) => {
        this.lastRecordingId = undefined;
        return reason;
      })
      .finally(() => {
        this.stopping = null;
      });
    return this.stopping;
  }

  async checkpoint(intent?: RecordingFinishIntent): Promise<void> {
    if (this.starting) await this.starting.catch(() => {});
    const active = this.active;
    if (active) await this.checkpointCapture(active, { intent });
  }

  private checkpointCapture(
    active: Active,
    {
      intent,
      interrupted,
    }: { intent?: RecordingFinishIntent | undefined; interrupted?: boolean } = {},
  ): Promise<void> {
    return (active.checkpoint ??= (async () => {
      active.interim?.stop();
      active.running = false;
      if (active.timer) clearTimeout(active.timer);
      active.timer = null;
      if (intent === "off_record_requested" && !active.store.manifest.offRecord) {
        active.store.manifest.offRecord = { microphone: 0, system: 0 };
        await active.store.save();
      }
      if (intent === "calendar_policy" && !active.store.manifest.policyStopped) {
        active.store.manifest.policyStopped = true;
        await active.store.save();
      }
      if (!active.finalized) {
        const forced = await this.stopNative(active);
        if (forced && !interrupted)
          this.log("capture: helper did not stop; recording marked interrupted");
        if (forced) active.store.manifest.interrupted = true;
        active.finalized = true;
      }
      if (active.deleted) return;
      if (interrupted && !active.store.manifest.finalized) active.store.manifest.interrupted = true;
      await active.store.discover(true);
      active.store.manifest.finalized = true;
      await active.store.save();
    })().catch((error: unknown) => {
      delete active.checkpoint;
      throw error;
    }));
  }

  private async stopCapture(
    intent?: RecordingFinishIntent,
    captureClosed?: () => void,
  ): Promise<FinishReason> {
    const active = this.active;
    if (!active) {
      if (this.lastContext && this.lastRecordingId)
        return this.recoverJournal(this.lastContext, this.epoch, this.lastRecordingId);
      return undefined;
    }
    this.validate(active.context);
    let checkpointed = false;
    try {
      const worker = active.worker;
      await this.checkpointCapture(active, { intent });
      checkpointed = true;
      captureClosed?.();
      const workerFailure = await worker?.then(
        () => undefined,
        (error: unknown) => ({ error }),
      );
      if (active.deleted) return "document_deleted";
      if (active.fatal) throw active.fatal;
      if (workerFailure) throw workerFailure.error;
      try {
        await this.uploadPending(active);
      } catch (error) {
        this.logPending(active, "finalize failed");
        throw error;
      }
      this.logPending(active, "finalize");
      return await this.finish(active);
    } catch (error) {
      if (!active.deleted) throw error;
      return "document_deleted";
    } finally {
      active.interim?.close();
      if (this.active === active && (checkpointed || active.deleted)) this.active = null;
      if (active.deleted)
        await NodeFSP.rm(active.store.directory, { recursive: true, force: true });
    }
  }

  /** Stop local capture and background work while retaining recoverable audio. */
  async suspend(): Promise<void> {
    this.active?.interim?.close();
    this.abortUploads();
    this.epoch++;
    this.cancelling = true;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    try {
      if (this.starting) await this.starting.catch(() => {});
      const active = this.active;
      if (active) {
        active.abort.abort();
        await this.checkpointCapture(active, { interrupted: true });
        if (this.active === active) this.active = null;
      }
    } finally {
      this.cancelling = false;
    }
  }

  discard(): Promise<void> {
    if (this.discarding) return this.discarding;
    this.active?.interim?.close();
    const owner =
      this.active?.context ?? this.pendingContext ?? this.recoveryContext ?? this.lastContext;
    const work = this.discardFor(owner);
    this.discarding = work.finally(() => {
      this.discarding = null;
    });
    return this.discarding;
  }

  private async discardFor(owner: Context | null): Promise<void> {
    this.epoch++;
    this.abortUploads();
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    this.cancelling = true;
    try {
      if (this.starting) await this.starting.catch(() => {});
      const active = this.active;
      if (active) {
        active.running = false;
        if (active.timer) clearTimeout(active.timer);
        active.abort.abort();
        if (active.checkpoint) await active.checkpoint.catch(() => {});
        if (!active.finalized) await this.stopNative(active);
        await active.store.discardAudio().catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
        if (this.active === active) this.active = null;
      }
      if (owner) await this.removeAccountRecordings(owner);
      if (this.lastContext === owner) {
        this.lastContext = null;
        this.lastRecordingId = undefined;
      }
    } finally {
      this.cancelling = false;
    }
  }

  private async removeAccountRecordings(owner: Context): Promise<void> {
    const appDir = NodeCrypto.createHash("sha256").update(owner.app.id).digest("hex");
    const root = NodePath.join(this.userData, "capture-recordings", appDir);
    let entries;
    try {
      entries = await NodeFSP.readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const directory = captureRecordingDirectory(this.userData, owner.app.id, entry.name);
      try {
        const store = await MeetingChunkStore.load(directory);
        if (store.manifest.scope === owner.scope && store.manifest.appId === owner.app.id) {
          await MeetingChunkStore.waitForLease(directory);
          await store.discardAudio();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  private async finishDiscard(active: Active): Promise<void> {
    const { documentId, id: clientRecordingId } = active.store.manifest;
    const response = await this.send(active)(
      meetingAppEndpoint(active.context.baseUrl, "/_agent-native/actions/discard-meeting-recording")
        .href,
      {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
        body: JSON.stringify({ documentId, clientRecordingId }),
        signal: AbortSignal.any([active.abort.signal, AbortSignal.timeout(15000)]),
      },
    );
    if (!response.ok && response.status !== 404)
      throw new ChunkUploadError(
        `Meeting recording discard failed (${response.status})`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    this.validate(active.context);
    active.abort.signal.throwIfAborted();
    await NodeFSP.rm(active.store.directory, { recursive: true, force: true });
  }

  recover(): Promise<FinishReason> {
    if (this.recovering) return this.recovering;
    if (this.active || this.pendingContext || this.discarding) return Promise.resolve(undefined);
    const context = this.context();
    if (!context?.scope) return Promise.resolve(undefined);
    this.recoveryContext = context;
    this.lastContext = context;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    const epoch = this.epoch;
    const work = this.recoverFor(context, epoch).catch((error: unknown) => {
      if (this.epoch === epoch && isMeetingSyncRetryable(error)) {
        this.recoveryTimer = setTimeout(() => {
          this.recoveryTimer = null;
          void this.recover().catch((retryError) => this.report(retryError));
        }, TRANSCRIPT_SYNC_RETRY_MS);
        this.recoveryTimer.unref();
      }
      throw error;
    });
    this.recovering = work.finally(() => {
      this.recovering = null;
      this.recoveryContext = null;
    });
    return this.recovering;
  }

  private async recoverFor(context: Context, epoch: number): Promise<FinishReason> {
    const appDir = NodeCrypto.createHash("sha256").update(context.app.id).digest("hex");
    const root = NodePath.join(this.userData, "capture-recordings", appDir);
    let entries;
    try {
      entries = await NodeFSP.readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    let reason: FinishReason;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (this.epoch !== epoch) throw new Error("Meeting recovery cancelled");
      this.validate(context);
      try {
        const outcome = await this.recoverJournal(context, epoch, entry.name);
        if (outcome && (!this.lastRecordingId || entry.name === this.lastRecordingId))
          reason = outcome;
      } catch (error) {
        if (this.epoch !== epoch || isMeetingSyncRetryable(error)) throw error;
        this.validate(context);
        // A journal that can never be recovered stays on disk; it must not block every later recording.
        this.log(
          `capture: an earlier recording could not be recovered; keeping it on disk: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return reason;
  }

  private async recoverJournal(
    context: Context,
    epoch: number,
    name: string,
  ): Promise<FinishReason> {
    const directory = captureRecordingDirectory(this.userData, context.app.id, name);
    const candidate = await MeetingChunkStore.load(directory);
    if (candidate.manifest.scope !== context.scope) return;
    await MeetingChunkStore.waitForLease(directory, () => {
      if (this.epoch !== epoch) throw new Error("Meeting recovery cancelled");
      this.validate(context);
    });
    const store = await MeetingChunkStore.load(directory);
    if (this.epoch !== epoch) throw new Error("Meeting recovery cancelled");
    this.validate(context);
    if (store.manifest.appId !== context.app.id) throw new Error("Invalid meeting recording owner");
    if (
      store.manifest.scope !== context.scope ||
      (store.manifest.abandoned && store.manifest.interimRegistration !== "discard")
    )
      return;
    if (!meetingJournalMatchesApp(store.manifest.baseUrl, context.baseUrl))
      throw new Error("Meeting recording server changed");
    if (store.manifest.uploadConflict && store.manifest.interimRegistration !== "discard")
      throw new ChunkUploadError(store.manifest.uploadConflict, false, 409);
    const owned: Owned = { ...context };
    if (this.bindSession) owned.session = await this.bindSession(context);
    if (this.epoch !== epoch) throw new Error("Meeting recovery cancelled");
    this.validate(owned);
    const active: Active = {
      context: owned,
      store,
      abort: new AbortController(),
      running: false,
      finalized: true,
      worker: null,
      timer: null,
      failures: 0,
      fatal: null,
    };
    this.active = active;
    const work = (async () => {
      if (store.manifest.interimRegistration === "discard") {
        await store.discardAudio();
        await this.finishDiscard(active);
        return;
      }
      if (name === this.lastRecordingId) {
        const status = await readMeetingRecordingStatus({
          origin: owned.baseUrl,
          noteId: store.manifest.documentId,
          recordingId: name,
          session: { fetch: this.send(active) },
          signal: AbortSignal.any([active.abort.signal, AbortSignal.timeout(15_000)]),
        });
        if (status === "document_deleted") {
          this.markDeleted(active);
          return status;
        }
      }
      active.abort.signal.throwIfAborted();
      await this.checkpointCapture(active, { interrupted: true });
      try {
        await this.uploadPending(active);
      } catch (error) {
        // Recovery is where a failed recording is retried after a relaunch; if it fails again the log
        // must say so, never a silent done.
        if (active.deleted) return "document_deleted";
        active.abort.signal.throwIfAborted();
        this.logPending(active, "recovery failed");
        if (error instanceof ChunkUploadError && error.status === 404) {
          store.manifest.abandoned = true;
          await store.save();
        }
        throw error;
      }
      this.logPending(active, "recovery");
      return this.finish(active);
    })();
    active.worker = work;
    try {
      return await work;
    } finally {
      if (this.active === active) this.active = null;
      if (active.deleted) await NodeFSP.rm(store.directory, { recursive: true, force: true });
    }
  }
}

function readFinalSegments(bytes: ArrayBuffer): MeetingFinalSegment[] {
  try {
    const data: unknown = JSON.parse(Buffer.from(bytes).toString());
    if (
      !data ||
      typeof data !== "object" ||
      !("finalSegments" in data) ||
      !Array.isArray(data.finalSegments)
    )
      return [];
    return data.finalSegments.flatMap((segment: unknown) =>
      segment &&
      typeof segment === "object" &&
      "startMs" in segment &&
      typeof segment.startMs === "number" &&
      Number.isFinite(segment.startMs) &&
      segment.startMs >= 0 &&
      "text" in segment &&
      typeof segment.text === "string" &&
      segment.text.trim()
        ? [
            {
              startMs: segment.startMs,
              text: segment.text.slice(0, 2000),
              ...("speakerName" in segment &&
              typeof segment.speakerName === "string" &&
              segment.speakerName.trim() &&
              segment.speakerName.length <= 160
                ? { speakerName: segment.speakerName.trim() }
                : {}),
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}
