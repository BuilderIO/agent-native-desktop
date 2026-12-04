import { meetingAppEndpoint } from "./app-endpoint.ts";
import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import {
  readMeetingIdentity,
  MeetingIdentityRevokedError,
  MeetingIdentityRefusedError,
  MeetingIdentityUnavailableError,
} from "./identity.ts";
import { TranscribingPolicyRefused, type TranscribingPolicyNotice } from "./transcribing-policy.ts";
import type { RecordingStopReason } from "./live-note.ts";
import { CaptureHelperHost } from "./host.ts";
import {
  isMeetingSyncRetryable,
  isPermanentChunkConflict,
  MeetingChunkRecording,
  type BoundCaptureSession,
  type RecordingFinishIntent,
} from "./meeting-chunk-recording.ts";
import type { ChunkTrack } from "./meeting-chunk-store.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";
import type { OpenLocalSpeech } from "./meeting-local-stream.ts";
import { createMeetingCaptureRouter, type MicrophoneTarget, type SpeakerTarget } from "./router.ts";
import { createMeetingAudioLevels, type MeetingAudioLevels } from "./audio-levels.ts";
import type { MeetingTranscriptionLanguage } from "./preferences.ts";

export type MeetingState = "ready" | "starting" | "recording" | "stopping" | "error" | "disabled";
const MeetingOwnerChangedError = MeetingIdentityRevokedError;
const confirmedOwnerChange = (error: unknown) =>
  error instanceof MeetingOwnerChangedError && !(error instanceof MeetingIdentityRefusedError);
/**
 * How often the recording re-checks that the session still belongs to the same person, and how many
 * consecutive failures it tolerates before pausing. The original keeps a call recording through a
 * refused or failed status check; only a run of them stops it.
 */
const IDENTITY_POLL_MS = 30_000;
const IDENTITY_FAILURES_BEFORE_PAUSE = 3;
const SHUTDOWN_FLUSH_MS = 2_000;
const SHUTDOWN_CHECKPOINT_MS = 8_000;
const SHUTDOWN_HELPER_MS = 6_000;

export async function waitForQuitWork<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type CaptureFailure =
  | { reason: "helper_disconnected" }
  | { reason: "audio_stalled"; source?: ChunkTrack };

type Owner = {
  session: VoiceSession;
  identity: string;
  abort: AbortController;
  recording: MeetingChunkRecording;
  host: CaptureHelperHost;
  audioLevels?: ReturnType<typeof createMeetingAudioLevels>;
  poll?: ReturnType<typeof setInterval>;
  unwatchCapture?: () => void;
  identityFailures?: number;
  finishing?: Promise<void>;
  discarding?: Promise<void>;
  stoppingHost?: Promise<void>;
  shuttingDown?: true;
  deleted?: true;
};
type Binding = Pick<Owner, "session" | "identity" | "abort">;
type Recovery = Binding & { recording: MeetingChunkRecording };

export async function verifyMeetingNote(
  session: VoiceSession,
  base: string,
  id: string,
  requireOwner: boolean,
  isCurrent: () => boolean,
) {
  if (!id || id.length > 128) throw new Error("Meeting note unavailable");
  const url = meetingAppEndpoint(base, "/_agent-native/actions/get-meeting-note");
  url.searchParams.set("id", id);
  const controller = new AbortController();
  const checkCurrent = () => {
    try {
      if (isCurrent()) return;
    } catch {}
    controller.abort(new Error("Meeting session changed"));
  };
  const check = () => {
    checkCurrent();
    controller.signal.throwIfAborted();
  };
  check();
  const watch = setInterval(checkCurrent, 100);
  watch.unref();
  try {
    const response = await session.fetch(url.href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    });
    check();
    const data = response.ok
      ? ((await response.json()) as {
          note?: { id?: unknown };
          role?: unknown;
          trashed?: unknown;
        } | null)
      : null;
    check();
    if (data?.note?.id !== id || (requireOwner && (data.role !== "owner" || data.trashed === true)))
      throw new Error("Meeting note unavailable");
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearInterval(watch);
  }
}

export function createMeetingFlow(options: {
  executable: string;
  stateDir: string;
  origin: string;
  session(): VoiceSession;
  selectedNoteId(): string | null;
  captureSources?(): { systemAudio: boolean };
  speakerTarget?(): SpeakerTarget | undefined;
  microphoneTarget?(): MicrophoneTarget | undefined;
  transcriptionLanguage?(): MeetingTranscriptionLanguage;
  onState(state: MeetingState, message?: string): void;
  onRevoked?(): void;
  onNoteCreated?: (noteId: string) => void;
  onRecordingNote?: (noteId: string) => void;
  onRecordingSession?: (session: {
    documentId: string;
    clientRecordingId: string;
    captureStartedAtUnixMs?: number;
    policyAuthorized?: true;
  }) => void;
  onAudioLevels?: (levels: MeetingAudioLevels) => void;
  onSilence?: (recordingId: string) => void;
  onRemoteSilence?: (recordingId: string) => void;
  /** Local audio capture has closed; the stop is still uploading and finishing the note. */
  onCaptureClosed?: () => void;
  onRemoteStop?: (recordingId: string, reason: RecordingStopReason) => void;
  presentTranscribingPolicy?(
    documentId: string,
    decision: TranscribingPolicyNotice,
    signal: AbortSignal,
    retryInMs?: number,
  ): Promise<boolean>;
  onUploadWarning?: (warning: boolean, error?: unknown) => void;
  onTranscript?: (event: MeetingTranscriptEvent) => void;
  /** Streams live preview to on-device recognition; tracks without it use cloud preview. */
  openLocalSpeech?: OpenLocalSpeech;
  onAudioLevelsCleared?: (recording: { documentId: string; clientRecordingId: string }) => void;
  onRecoveryNeeded?: (failure?: CaptureFailure & { recordingId: string }) => void;
  /** One line per lifecycle decision, so a vanished widget always says why. */
  log?(line: string): void;
  /** Test injection: production uses the signed helper. */
  createHost?: (executable: string, stateDir: string) => CaptureHelperHost;
}) {
  const appBase = new URL(options.origin).href.replace(/\/$/, "");
  const origin = new URL(appBase).origin;
  const app = { id: "meeting-notes-2" };
  let owner: Owner | undefined;
  let recovery: Recovery | undefined;
  let recoveryStopped = Promise.resolve();
  let disposed = false;
  let forcedQuit: Promise<void> | undefined;
  let cancelling: Promise<void> | undefined;
  let starting = false;
  let startupAbort: AbortController | undefined;
  let epoch = 0;
  const log = (line: string) => options.log?.(line);
  const report = (error: unknown) =>
    options.onState("error", error instanceof Error ? error.message : "Meeting capture failed");
  const logRecovery = (error: unknown) =>
    log(`recovery: ${error instanceof Error ? error.message : String(error)}`);
  const held = (run: Binding) =>
    !disposed &&
    !run.abort.signal.aborted &&
    (owner === run || recovery === run) &&
    options.session() === run.session;
  const synchronousCheck = (run: Binding) => {
    if (!held(run)) throw new MeetingOwnerChangedError();
  };
  const validate = async (run: Binding, signal = run.abort.signal) => {
    synchronousCheck(run);
    const identity = await readMeetingIdentity(
      run.session,
      origin,
      AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    );
    if (identity !== run.identity) throw new MeetingOwnerChangedError();
    synchronousCheck(run);
  };
  const bind = (run: Binding): BoundCaptureSession => ({
    get valid() {
      return held(run);
    },
    assertValid: () => synchronousCheck(run),
    fetch: async (url, init) => {
      if (new URL(url).origin !== origin) throw new Error("Invalid meeting server");
      const signal = init.signal
        ? AbortSignal.any([run.abort.signal, init.signal])
        : run.abort.signal;
      signal.throwIfAborted();
      const aborted = Promise.withResolvers<never>();
      const onAbort = () => aborted.reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      const request = async () => {
        await validate(run, signal);
        signal.throwIfAborted();
        const response = await run.session.fetch(url, { ...init, signal });
        signal.throwIfAborted();
        await validate(run, signal);
        return response;
      };
      try {
        return await Promise.race([request(), aborted.promise]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  });
  const stopRecovery = () => {
    const run = recovery;
    recovery = undefined;
    if (run) {
      run.abort.abort();
      recoveryStopped = run.recording.suspend().catch(logRecovery);
    }
    return recoveryStopped;
  };
  const stopWatchingCapture = (run: Owner) => {
    const unwatch = run.unwatchCapture;
    delete run.unwatchCapture;
    unwatch?.();
  };
  const stopHost = (run: Owner) => (run.stoppingHost ??= run.host.stop());
  const release = async (run: Owner) => {
    run.abort.abort();
    run.recording.abortUploads();
    try {
      await stopHost(run);
    } finally {
      if (owner === run) owner = undefined;
    }
  };
  const releaseForQuit = async (run: Owner) => {
    try {
      await waitForQuitWork(release(run), SHUTDOWN_HELPER_MS);
    } finally {
      if (owner === run) owner = undefined;
    }
  };
  const quiesce = (run: Owner) => {
    stopWatchingCapture(run);
    if (run.poll) clearInterval(run.poll);
    delete run.poll;
    run.audioLevels?.stop();
  };
  const cleanup = async (run: Owner, discard: boolean) => {
    quiesce(run);
    log(discard ? "cleanup: discarding the recording" : "cleanup: suspending the recording");
    run.abort.abort();
    try {
      if (discard) await run.recording.discard();
      else await run.recording.suspend();
    } finally {
      await release(run);
    }
  };
  const discardOwner = (run: Owner) => (run.discarding ??= cleanup(run, true));
  const revokeOwner = (run: Owner, error: unknown) => {
    const revokedAt = epoch;
    const discarding = discardOwner(run);
    options.onRevoked?.();
    void discarding.then(() => {
      if (!disposed && epoch === revokedAt) report(error);
    }, logRecovery);
  };
  const pause = async (
    run: Owner,
    captureFailure?: Parameters<NonNullable<typeof options.onRecoveryNeeded>>[0],
  ) => {
    run.recording.stopInterim();
    quiesce(run);
    if (captureFailure) {
      const failure =
        captureFailure.reason === "helper_disconnected"
          ? "the capture helper disconnected"
          : "the audio stream stopped delivering frames";
      log(`capture: ${failure}; keeping the recording for recovery`);
    }
    log("pause: keeping the widget in its recovery state");
    if (captureFailure?.reason === "helper_disconnected") await stopHost(run);
    try {
      await run.recording.suspend();
    } finally {
      if (captureFailure?.reason !== "helper_disconnected") await stopHost(run);
    }
    if (held(run) && !run.shuttingDown) options.onRecoveryNeeded?.(captureFailure);
  };
  const cancel = () => {
    if (cancelling) return cancelling;
    epoch++;
    const run = owner;
    if (!run) return stopRecovery();
    cancelling = discardOwner(run)
      .then(() => {
        if (!disposed) options.onState("ready");
      })
      .finally(() => {
        cancelling = undefined;
      });
    return cancelling;
  };
  const begin = async (
    noteId: string | undefined,
    createNew: boolean,
    title = "",
    verified = false,
    expectedIdentity?: string,
    startupCurrent: () => boolean = () => true,
    requireOwner = false,
    creation?: { clientCaptureId: string; onCreated(noteId: string): void },
    verifyForeground?: () => Promise<void>,
    policyToResume?: TranscribingPolicyNotice,
  ) => {
    const startEpoch = epoch;
    const isStartupCurrent = () => {
      try {
        return !forcedQuit && epoch === startEpoch && startupCurrent();
      } catch {
        return false;
      }
    };
    const assertStartupCurrent = () => {
      if (!isStartupCurrent()) throw new Error("Meeting session changed");
    };
    assertStartupCurrent();
    if (disposed || starting || owner) throw new Error("Meeting capture is busy");
    let selected = createNew ? null : verified ? noteId : options.selectedNoteId();
    if (
      !createNew &&
      (!selected || (noteId !== undefined && selected !== noteId) || selected.length > 128)
    )
      throw new Error("Open a meeting note first");
    starting = true;
    options.onState("starting");
    try {
      await stopRecovery();
      const session = options.session();
      const identity = await sessionIdentity(session, origin);
      assertStartupCurrent();
      if (expectedIdentity !== undefined && identity !== expectedIdentity)
        throw new MeetingOwnerChangedError();
      if (
        disposed ||
        epoch !== startEpoch ||
        options.session() !== session ||
        (!createNew && !verified && options.selectedNoteId() !== selected)
      )
        throw new Error("Meeting session changed");
      if (verified) {
        await verifyMeetingNote(
          session,
          appBase,
          selected!,
          requireOwner,
          () =>
            !disposed &&
            epoch === startEpoch &&
            options.session() === session &&
            isStartupCurrent(),
        );
        const verifiedIdentity = await sessionIdentity(session, origin);
        assertStartupCurrent();
        if (
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session ||
          verifiedIdentity !== identity
        )
          throw new Error("Meeting session changed");
      }
      if (createNew) {
        const response = await session.fetch(
          meetingAppEndpoint(appBase, "/_agent-native/actions/create-meeting-note").href,
          {
            method: "POST",
            credentials: "include",
            redirect: "error",
            headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
            body: JSON.stringify({ title, clientCaptureId: creation?.clientCaptureId }),
          },
        );
        assertStartupCurrent();
        if (
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session ||
          (await sessionIdentity(session, origin)) !== identity ||
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session
        )
          throw new Error("Meeting session changed");
        if (!response.ok) throw new Error("Could not create meeting note");
        const data: unknown = await response.json();
        assertStartupCurrent();
        if (
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session ||
          (await sessionIdentity(session, origin)) !== identity ||
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session
        )
          throw new Error("Meeting session changed");
        const id = (data as { note?: { id?: unknown } } | null)?.note?.id;
        if (typeof id !== "string" || !id || id.length > 128)
          throw new Error("Invalid meeting note response");
        selected = id;
        creation?.onCreated(id);
        options.onNoteCreated?.(id);
      }
      if (!selected) throw new Error("Open a meeting note first");
      const host =
        options.createHost?.(options.executable, options.stateDir) ??
        new CaptureHelperHost(options.executable, options.stateDir);
      const run = { session, identity, host, abort: new AbortController() } as Owner;
      const context = { app, scope: identity, baseUrl: appBase };
      const bound = bind(run);
      const sources = options.captureSources?.() ?? { systemAudio: true };
      let recording = false;
      let remoteStop: { id: string; reason: RecordingStopReason } | undefined;
      run.recording = new MeetingChunkRecording(
        createMeetingCaptureRouter(
          host,
          options.stateDir,
          sources,
          options.speakerTarget?.(),
          options.microphoneTarget?.(),
        ),
        () => (owner === run && !run.abort.signal.aborted ? context : null),
        bound.fetch,
        options.stateDir,
        (error) => {
          if (disposed || run.shuttingDown || run.discarding) return;
          if (isPermanentChunkConflict(error) && options.onUploadWarning)
            options.onUploadWarning(true, error);
          else report(error);
        },
        async () => host.terminateSession(),
        async () => bound,
        sources,
        log,
        {
          transcriptionLanguage: options.transcriptionLanguage?.(),
          onRemoteStop: (id, reason) => {
            if (!held(run)) return;
            if (recording) options.onRemoteStop?.(id, reason);
            else remoteStop = { id, reason };
          },
          ...(options.onUploadWarning ? { onUploadWarning: options.onUploadWarning } : {}),
          ...(options.onTranscript ? { onTranscript: options.onTranscript } : {}),
          ...(options.openLocalSpeech ? { openLocalSpeech: options.openLocalSpeech } : {}),
        },
      );
      owner = run;
      if (options.onAudioLevels || options.onSilence || options.onRemoteSilence) {
        run.audioLevels = createMeetingAudioLevels({
          host,
          documentId: selected,
          isCurrent: (recordingId) => {
            if (
              disposed ||
              run.abort.signal.aborted ||
              owner !== run ||
              options.session() !== session
            )
              return false;
            try {
              return run.recording.currentRecording()?.clientRecordingId === recordingId;
            } catch {
              return false;
            }
          },
          onLevels: (levels) => options.onAudioLevels?.(levels),
          ...(options.onSilence ? { onSilence: options.onSilence } : {}),
          ...(options.onRemoteSilence ? { onRemoteSilence: options.onRemoteSilence } : {}),
          onClear: (recordingId) => {
            if (
              disposed ||
              run.abort.signal.aborted ||
              owner !== run ||
              options.session() !== session
            )
              return;
            try {
              if (run.recording.currentRecording()?.clientRecordingId !== recordingId) return;
            } catch {
              return;
            }
            options.onAudioLevelsCleared?.({
              documentId: selected!,
              clientRecordingId: recordingId,
            });
          },
        });
      }
      try {
        await validate(run);
        assertStartupCurrent();
        await run.recording.recover();
        assertStartupCurrent();
        await validate(run);
        assertStartupCurrent();
        let startupFailure: CaptureFailure | undefined;
        const handleCaptureFailure = async (failure: CaptureFailure, recordingId: string) => {
          await pause(run, { ...failure, recordingId });
          if (held(run) && !run.shuttingDown)
            report(
              new Error(
                failure.reason === "helper_disconnected"
                  ? "Meeting capture helper disconnected"
                  : "Meeting capture stopped delivering audio",
              ),
            );
        };
        const onCaptureFailure = (failure: CaptureFailure) => {
          if (!run.unwatchCapture || !held(run)) return;
          if (!recording) {
            if (failure.reason === "helper_disconnected" || !startupFailure)
              startupFailure = failure;
            return;
          }
          const capture = run.recording.currentRecording();
          if (capture)
            void handleCaptureFailure(failure, capture.clientRecordingId).catch((error) => {
              if (held(run) && !run.shuttingDown) report(error);
            });
        };
        const onStalled = (params?: { source?: unknown }) => {
          const source = params?.source;
          onCaptureFailure({
            reason: "audio_stalled",
            ...(source === "microphone" || source === "system" ? { source } : {}),
          });
        };
        const onDisconnected = () => onCaptureFailure({ reason: "helper_disconnected" });
        if (typeof run.host.on === "function") {
          run.unwatchCapture = () => {
            // A partial host in a caller's fixture may expose only request/stop; never fail a cleanup on it.
            run.host.removeListener?.("capture.audio.stalled", onStalled);
            run.host.removeListener?.("disconnected", onDisconnected);
          };
          run.host.on("capture.audio.stalled", onStalled);
          run.host.on("disconnected", onDisconnected);
        }
        if (verifyForeground) {
          await verifyForeground();
          synchronousCheck(run);
          assertStartupCurrent();
        }
        startupAbort = new AbortController();
        const startupSignal = AbortSignal.any([run.abort.signal, startupAbort.signal]);
        const documentId = selected;
        const presentPolicy = options.presentTranscribingPolicy;
        let approval = policyToResume;
        await run.recording.start(selected, identity, startupSignal, {
          isCurrent: isStartupCurrent,
          authorize: () => validate(run, startupSignal),
          ...(presentPolicy && {
            presentPolicy: (decision, retryInMs) => {
              const previous = approval;
              approval = undefined;
              if (
                previous?.ruleKey &&
                (decision.outcome === "confirm" || decision.outcome === "override") &&
                JSON.stringify(previous) === JSON.stringify(decision)
              )
                return Promise.resolve(true);
              return presentPolicy(documentId, decision, startupSignal, retryInMs);
            },
          }),
          ...(policyToResume && { requirePolicyAuthorization: true }),
        });
        assertStartupCurrent();
        options.onRecordingNote?.(selected);
        synchronousCheck(run);
        const currentRecording = run.recording.currentRecording?.() ?? null;
        synchronousCheck(run);
        if (currentRecording) {
          run.audioLevels?.start(currentRecording.clientRecordingId);
          synchronousCheck(run);
          options.onRecordingSession?.({
            documentId: selected,
            ...currentRecording,
          });
          synchronousCheck(run);
        }
        if (startupFailure && currentRecording) {
          await handleCaptureFailure(startupFailure, currentRecording.clientRecordingId);
          return;
        }
        run.poll = setInterval(() => {
          void validate(run).then(
            () => {
              if (run.poll && owner === run && run.identityFailures) {
                run.identityFailures = 0;
                log("identity: check recovered");
              }
            },
            (error) => {
              if (!run.poll || owner !== run || run.abort.signal.aborted) return;
              // The session answering with someone else, or a sign-out, ends this recording now.
              // A refused or failed check is retried: a call must not die on one bad request.
              if (confirmedOwnerChange(error)) {
                log("identity: the session changed owner; discarding the recording");
                revokeOwner(run, error);
                return;
              }
              if (error instanceof MeetingIdentityUnavailableError) {
                log("identity: check unavailable; keeping the recording");
                return;
              }
              run.identityFailures = (run.identityFailures ?? 0) + 1;
              const failures = run.identityFailures;
              log(
                `identity: check failed ${failures}/${IDENTITY_FAILURES_BEFORE_PAUSE}; keeping the recording`,
              );
              if (failures < IDENTITY_FAILURES_BEFORE_PAUSE) return;
              const reportIfHeld = (failure: unknown) => {
                if (held(run) && !run.shuttingDown) report(failure);
              };
              void pause(run).then(() => reportIfHeld(error), reportIfHeld);
            },
          );
        }, IDENTITY_POLL_MS);
        run.poll.unref();
        recording = true;
        options.onState("recording");
        synchronousCheck(run);
        if (remoteStop?.id === currentRecording?.clientRecordingId && remoteStop)
          options.onRemoteStop?.(remoteStop.id, remoteStop.reason);
      } catch (error) {
        if (run.discarding) await run.discarding;
        else if (!run.shuttingDown) {
          if (confirmedOwnerChange(error)) await discardOwner(run);
          else await cleanup(run, false);
        }
        throw error;
      }
    } catch (error) {
      if (!disposed && startEpoch === epoch) {
        if (error instanceof TranscribingPolicyRefused) options.onState("ready");
        else report(error);
      }
      throw error;
    } finally {
      startupAbort = undefined;
      starting = false;
    }
  };
  const finish = async (
    run: Owner,
    work: (closed: () => void) => ReturnType<MeetingChunkRecording["stop"]>,
  ) => {
    const finishEpoch = epoch;
    quiesce(run);
    if (!run.deleted) options.onState("stopping");
    try {
      // Stop local audio before network checks; uploads still validate the bound owner.
      const reason = await work(() => {
        if (finishEpoch === epoch && !run.deleted && !run.shuttingDown) options.onCaptureClosed?.();
      });
      if (finishEpoch !== epoch || run.shuttingDown) return;
      if (!run.deleted && reason !== "document_deleted") synchronousCheck(run);
      await cleanup(run, false);
      if (!disposed && finishEpoch === epoch)
        options.onState("ready", run.deleted ? "document_deleted" : reason);
    } catch (error) {
      if (finishEpoch !== epoch || run.shuttingDown) throw error;
      try {
        if (isPermanentChunkConflict(error)) await cleanup(run, false);
        else if (confirmedOwnerChange(error)) await discardOwner(run);
        else {
          if (isMeetingSyncRetryable(error)) synchronousCheck(run);
          else await validate(run);
          await stopHost(run);
        }
      } catch (validationError) {
        if (finishEpoch !== epoch || run.shuttingDown) throw error;
        if (confirmedOwnerChange(validationError)) await discardOwner(run);
        else await pause(run);
      }
      if (!disposed && finishEpoch === epoch && !run.shuttingDown) report(error);
      throw error;
    }
  };
  const stop = async (intent?: RecordingFinishIntent) => {
    const run = owner;
    if (!run) return;
    synchronousCheck(run);
    return (run.finishing ??= finish(run, (closed) => run.recording.stop(intent, closed)).finally(
      () => {
        delete run.finishing;
      },
    ));
  };
  const prepareForcedQuit = (intent?: RecordingFinishIntent) =>
    (forcedQuit ??= (async () => {
      epoch++;
      const stoppingRecovery = stopRecovery();
      const run = owner;
      if (!run) {
        await waitForQuitWork(stoppingRecovery, SHUTDOWN_CHECKPOINT_MS);
        return;
      }
      if (run.discarding) {
        await waitForQuitWork(run.discarding, SHUTDOWN_CHECKPOINT_MS);
        return;
      }
      run.shuttingDown = true;
      quiesce(run);
      try {
        const checkpointed = await waitForQuitWork(
          run.recording.checkpoint(intent).then(() => true),
          SHUTDOWN_CHECKPOINT_MS,
        );
        if (run.discarding) {
          await waitForQuitWork(run.discarding, SHUTDOWN_CHECKPOINT_MS);
        } else if (checkpointed) {
          const flush: Promise<unknown> = run.finishing ?? run.recording.stop();
          await waitForQuitWork(flush, SHUTDOWN_FLUSH_MS);
        } else {
          log("quit: local audio checkpoint timed out");
        }
      } catch (error) {
        if (confirmedOwnerChange(error))
          await waitForQuitWork(discardOwner(run), SHUTDOWN_CHECKPOINT_MS);
        else logRecovery(error);
      } finally {
        await releaseForQuit(run);
      }
    })());
  const discardRecording = async (recordingId: string) => {
    const run = owner;
    if (!run || !held(run)) return;
    const work = run.recording.discardRecording(recordingId);
    if (!work) return;
    run.deleted = true;
    return (run.finishing ??= finish(run, () => work).finally(() => {
      delete run.finishing;
    }));
  };
  const recover = async (expectedIdentity: string) => {
    if (disposed || forcedQuit || starting || owner || recovery) return;
    try {
      const session = options.session();
      const identity = await sessionIdentity(session, origin);
      if (
        identity !== expectedIdentity ||
        disposed ||
        forcedQuit ||
        starting ||
        owner ||
        recovery ||
        options.session() !== session
      )
        return;
      const run = { session, identity, abort: new AbortController() } as Recovery;
      const context = { app, scope: identity, baseUrl: appBase };
      const bound = bind(run);
      run.recording = new MeetingChunkRecording(
        {
          call: async () => {
            throw new Error("Meeting capture is not running");
          },
        },
        () => (recovery === run && !run.abort.signal.aborted ? context : null),
        bound.fetch,
        options.stateDir,
        logRecovery,
        undefined,
        async () => bound,
        undefined,
        log,
      );
      recovery = run;
      const reason = await run.recording.recover();
      if (held(run)) return reason;
    } catch (error) {
      logRecovery(error);
    }
  };
  return {
    start: (noteId?: string) => begin(noteId, false),
    startNew: (
      title = "",
      expectedIdentity?: string,
      startupCurrent?: () => boolean,
      creation?: { clientCaptureId: string; onCreated(noteId: string): void },
    ) => begin(undefined, true, title, false, expectedIdentity, startupCurrent, false, creation),
    startForNote: (
      id: string,
      expectedIdentity?: string,
      startupCurrent?: () => boolean,
      requireOwner?: boolean,
      verifyForeground?: () => Promise<void>,
      policyToResume?: TranscribingPolicyNotice,
    ) =>
      begin(
        id,
        false,
        "",
        true,
        expectedIdentity,
        startupCurrent,
        requireOwner,
        undefined,
        verifyForeground,
        policyToResume,
      ),
    recover,
    stop,
    async interruptStartup() {
      if (!startupAbort) return;
      startupAbort.abort();
      await owner?.recording.interrupt();
    },
    holdOffRecord(recordingId: string) {
      const run = owner;
      if (!run || run.finishing || run.shuttingDown) throw new Error("This note is not recording");
      synchronousCheck(run);
      return run.recording.holdOffRecord(recordingId);
    },
    async releaseOffRecord(recordingId: string) {
      const run = owner;
      if (!run || run.finishing || run.shuttingDown) return;
      synchronousCheck(run);
      await run.recording.releaseOffRecord(recordingId);
    },
    prepareForcedQuit,
    cancelForcedQuit() {
      forcedQuit = undefined;
    },
    discardRecording,
    cancel,
    async dispose() {
      if (disposed) return;
      if (forcedQuit) await forcedQuit.catch(logRecovery);
      disposed = true;
      epoch++;
      const run = owner;
      const stoppingRecovery = stopRecovery();
      try {
        if (run?.discarding) await waitForQuitWork(run.discarding, SHUTDOWN_CHECKPOINT_MS);
        else if (run) {
          run.shuttingDown = true;
          quiesce(run);
          run.abort.abort();
          run.recording.abortUploads();
          try {
            await waitForQuitWork(run.recording.checkpoint(), SHUTDOWN_CHECKPOINT_MS);
          } finally {
            await releaseForQuit(run);
          }
        }
      } finally {
        await waitForQuitWork(stoppingRecovery, SHUTDOWN_HELPER_MS);
        options.onState("disabled");
      }
    },
  };
}
