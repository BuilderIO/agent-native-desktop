import { meetingAppEndpoint } from "./app-endpoint.ts";
import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import {
  readMeetingIdentity,
  MeetingIdentityRevokedError,
  MeetingIdentityRefusedError,
  MeetingIdentityUnavailableError,
} from "./identity.ts";
import { CaptureHelperHost } from "./host.ts";
import { MeetingChunkRecording, type BoundCaptureSession } from "./meeting-chunk-recording.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";
import type { OpenLocalSpeech } from "./meeting-local-stream.ts";
import { createMeetingCaptureRouter } from "./router.ts";
import { createMeetingAudioLevels, type MeetingAudioLevels } from "./audio-levels.ts";

export type MeetingState = "ready" | "starting" | "recording" | "stopping" | "error" | "disabled";
const MeetingOwnerChangedError = MeetingIdentityRevokedError;
/**
 * How often the recording re-checks that the session still belongs to the same person, and how many
 * consecutive failures it tolerates before pausing. The original keeps a call recording through a
 * refused or failed status check; only a run of them stops it.
 */
const IDENTITY_POLL_MS = 30_000;
const IDENTITY_FAILURES_BEFORE_PAUSE = 3;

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
  onState(state: MeetingState, message?: string): void;
  onNoteCreated?: (noteId: string) => void;
  onRecordingNote?: (noteId: string) => void;
  onRecordingSession?: (session: {
    documentId: string;
    clientRecordingId: string;
    captureStartedAtUnixMs?: number;
  }) => void;
  onAudioLevels?: (levels: MeetingAudioLevels) => void;
  onAudioActivity?: (recordingId: string) => void;
  onSilence?: (recordingId: string) => void;
  onRemoteStop?: (recordingId: string) => void;
  onUploadWarning?: (warning: boolean, error?: unknown) => void;
  onTranscript?: (event: MeetingTranscriptEvent) => void;
  /** Streams live preview to on-device recognition; tracks without it use cloud preview. */
  openLocalSpeech?: OpenLocalSpeech;
  onAudioLevelsCleared?: (recording: { documentId: string; clientRecordingId: string }) => void;
  onRecoveryNeeded?: () => void;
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
  let starting = false;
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
    const identity = await readMeetingIdentity(run.session, origin, signal);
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
      await validate(run, signal);
      const response = await run.session.fetch(url, { ...init, signal });
      await validate(run, signal);
      return response;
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
  const cleanup = async (run: Owner, discard: boolean) => {
    stopWatchingCapture(run);
    log(discard ? "cleanup: discarding the recording" : "cleanup: suspending the recording");
    if (run.poll) clearInterval(run.poll);
    run.audioLevels?.stop();
    try {
      if (discard) {
        run.abort.abort();
        await run.recording.discard();
      } else {
        run.abort.abort();
        await run.recording.suspend();
      }
    } finally {
      run.abort.abort();
      await run.host.stop();
      if (owner === run) owner = undefined;
    }
  };
  const pause = async (
    run: Owner,
    captureFailure?: { reason: string; helperDisconnected: boolean },
  ) => {
    run.recording.stopInterim();
    stopWatchingCapture(run);
    if (captureFailure)
      log(`capture: ${captureFailure.reason}; keeping the recording for recovery`);
    log("pause: keeping the widget in its recovery state");
    if (run.poll) clearInterval(run.poll);
    delete run.poll;
    run.audioLevels?.stop();
    if (captureFailure?.helperDisconnected) await run.host.stop();
    await run.recording.suspend();
    if (!captureFailure?.helperDisconnected) await run.host.stop();
    if (owner === run && !run.abort.signal.aborted) options.onRecoveryNeeded?.();
  };
  const cancel = async () => {
    epoch++;
    const run = owner;
    if (!run) return stopRecovery();
    await cleanup(run, true);
    if (!disposed) options.onState("ready");
  };
  const begin = async (
    noteId: string | undefined,
    createNew: boolean,
    title = "",
    verified = false,
    expectedIdentity?: string,
    startupCurrent: () => boolean = () => true,
    requireOwner = false,
  ) => {
    const isStartupCurrent = () => {
      try {
        return startupCurrent();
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
    const startEpoch = epoch;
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
            body: JSON.stringify({ title }),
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
      run.recording = new MeetingChunkRecording(
        createMeetingCaptureRouter(host, options.stateDir, sources),
        () => (owner === run && !run.abort.signal.aborted ? context : null),
        bound.fetch,
        options.stateDir,
        report,
        async () => host.terminateSession(),
        async () => bound,
        sources,
        log,
        {
          onRemoteStop: () => {
            if (owner !== run || run.abort.signal.aborted) return;
            const current = run.recording.currentRecording?.();
            if (current) options.onRemoteStop?.(current.clientRecordingId);
          },
          ...(options.onUploadWarning ? { onUploadWarning: options.onUploadWarning } : {}),
          ...(options.onTranscript ? { onTranscript: options.onTranscript } : {}),
          ...(options.openLocalSpeech ? { openLocalSpeech: options.openLocalSpeech } : {}),
        },
      );
      owner = run;
      if (options.onAudioLevels || options.onSilence) {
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
          ...(options.onAudioActivity ? { onActivity: options.onAudioActivity } : {}),
          ...(options.onSilence ? { onSilence: options.onSilence } : {}),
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
        let recording = false;
        let disconnected = false;
        const onCaptureFailure = (reason: string, message: string, helperDisconnected = false) => {
          if (!recording || !run.unwatchCapture || owner !== run || run.abort.signal.aborted)
            return;
          void pause(run, { reason, helperDisconnected }).then(
            () => report(new Error(message)),
            report,
          );
        };
        // A capture stream that stops delivering frames is a dead capture, not a quiet room: macOS
        // stops SCStream without an error the app can see (system sleep, display or device changes).
        // The helper reports it once; take the existing recovery path so the dock offers Retry
        // instead of freezing forever with no reason.
        const onStalled = () =>
          onCaptureFailure(
            "the audio stream stopped delivering frames",
            "Meeting capture stopped delivering audio",
          );
        const onDisconnected = () => {
          disconnected = true;
          onCaptureFailure(
            "the capture helper disconnected",
            "Meeting capture helper disconnected",
            true,
          );
        };
        if (typeof run.host.on === "function") {
          run.unwatchCapture = () => {
            // A partial host in a caller's fixture may expose only request/stop; never fail a cleanup on it.
            run.host.removeListener?.("capture.audio.stalled", onStalled);
            run.host.removeListener?.("disconnected", onDisconnected);
          };
          run.host.on("capture.audio.stalled", onStalled);
          run.host.on("disconnected", onDisconnected);
        }
        await run.recording.start(selected, identity, run.abort.signal);
        assertStartupCurrent();
        await validate(run);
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
            clientRecordingId: currentRecording.clientRecordingId,
            ...(currentRecording.captureStartedAtUnixMs === undefined
              ? {}
              : { captureStartedAtUnixMs: currentRecording.captureStartedAtUnixMs }),
          });
          synchronousCheck(run);
        }
        run.poll = setInterval(() => {
          void validate(run).then(
            () => {
              if (owner === run && run.identityFailures) {
                run.identityFailures = 0;
                log("identity: check recovered");
              }
            },
            (error) => {
              if (owner !== run || run.abort.signal.aborted) return;
              // The session answering with someone else, or a sign-out, ends this recording now.
              // A refused or failed check is retried: a call must not die on one bad request.
              if (
                error instanceof MeetingOwnerChangedError &&
                !(error instanceof MeetingIdentityRefusedError)
              ) {
                log("identity: the session changed owner; discarding the recording");
                void cleanup(run, true).then(() => report(error), report);
                return;
              }
              // A check nobody answered is not a failed call. The capture is local and healthy, so
              // the recording keeps running and the check is retried on its own interval: a laptop
              // that sleeps, roams Wi-Fi or loses its VPN must not lose the rest of the meeting.
              // Only a definite answer from the session (a refusal, or another owner) can end a call.
              if (error instanceof MeetingIdentityUnavailableError) {
                log("identity: check unavailable; keeping the recording");
                return;
              }
              run.identityFailures = (run.identityFailures ?? 0) + 1;
              const failures = run.identityFailures;
              log(
                `identity: check failed ${failures}/${IDENTITY_FAILURES_BEFORE_PAUSE}; keeping the recording`,
              );
              if (failures < IDENTITY_FAILURES_BEFORE_PAUSE || !run.poll) return;
              void pause(run).then(() => report(error), report);
            },
          );
        }, IDENTITY_POLL_MS);
        run.poll.unref();
        recording = true;
        options.onState("recording");
        synchronousCheck(run);
        if (disconnected) onDisconnected();
      } catch (error) {
        await cleanup(run, error instanceof MeetingOwnerChangedError);
        throw error;
      }
    } catch (error) {
      report(error);
      throw error;
    } finally {
      starting = false;
    }
  };
  const stop = async () => {
    const run = owner;
    if (!run) return;
    synchronousCheck(run);
    stopWatchingCapture(run);
    if (run.poll) clearInterval(run.poll);
    run.audioLevels?.stop();
    options.onState("stopping");
    try {
      // Stop local audio before network checks; uploads still validate the bound owner.
      await run.recording.stop();
      await validate(run);
      options.onState("ready");
      await cleanup(run, false);
    } catch (error) {
      try {
        await validate(run);
        await run.host.stop();
      } catch (validationError) {
        if (validationError instanceof MeetingOwnerChangedError) await cleanup(run, true);
        else await pause(run);
      }
      report(error);
      throw error;
    }
  };
  const recover = async (expectedIdentity: string) => {
    if (disposed || starting || owner || recovery) return;
    try {
      const session = options.session();
      const identity = await sessionIdentity(session, origin);
      if (
        identity !== expectedIdentity ||
        disposed ||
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
      await run.recording.recover();
    } catch (error) {
      logRecovery(error);
    }
  };
  return {
    start: (noteId?: string) => begin(noteId, false),
    startNew: (title = "", expectedIdentity?: string, startupCurrent?: () => boolean) =>
      begin(undefined, true, title, false, expectedIdentity, startupCurrent),
    startForNote: (
      id: string,
      expectedIdentity?: string,
      startupCurrent?: () => boolean,
      requireOwner?: boolean,
    ) => begin(id, false, "", true, expectedIdentity, startupCurrent, requireOwner),
    recover,
    stop,
    cancel,
    async dispose() {
      if (disposed) return;
      const run = owner;
      if (run) {
        run.recording.stopInterim();
        stopWatchingCapture(run);
        try {
          await validate(run);
          await stop();
        } catch {
          if (owner === run) {
            try {
              await validate(run);
              await cleanup(run, false);
            } catch (validationError) {
              await cleanup(run, validationError instanceof MeetingOwnerChangedError);
            }
          }
        }
      }
      disposed = true;
      epoch++;
      await stopRecovery();
      options.onState("disabled");
    },
  };
}
