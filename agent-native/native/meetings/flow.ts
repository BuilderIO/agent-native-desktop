import { meetingAppEndpoint } from "./app-endpoint.ts";
import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import { readMeetingIdentity, MeetingIdentityRevokedError } from "./identity.ts";
import { CaptureHelperHost } from "./host.ts";
import { MeetingChunkRecording, type BoundCaptureSession } from "./meeting-chunk-recording.ts";
import { createMeetingCaptureRouter } from "./router.ts";
import { createMeetingAudioLevels, type MeetingAudioLevels } from "./audio-levels.ts";

export type MeetingState = "ready" | "starting" | "recording" | "stopping" | "error" | "disabled";
const MeetingOwnerChangedError = MeetingIdentityRevokedError;

type Owner = {
  session: VoiceSession;
  identity: string;
  abort: AbortController;
  recording: MeetingChunkRecording;
  host: CaptureHelperHost;
  audioLevels?: ReturnType<typeof createMeetingAudioLevels>;
  poll?: ReturnType<typeof setInterval>;
};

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
  onAudioLevelsCleared?: (recording: { documentId: string; clientRecordingId: string }) => void;
  onRecoveryNeeded?: () => void;
  /** Test injection: production uses the signed helper. */
  createHost?: (executable: string, stateDir: string) => CaptureHelperHost;
}) {
  const appBase = new URL(options.origin).href.replace(/\/$/, "");
  const origin = new URL(appBase).origin;
  const app = { id: "meeting-notes-2" };
  let owner: Owner | undefined;
  let disposed = false;
  let starting = false;
  let epoch = 0;
  const report = (error: unknown) =>
    options.onState("error", error instanceof Error ? error.message : "Meeting capture failed");
  const synchronousCheck = (run: Owner) => {
    if (disposed || run.abort.signal.aborted || owner !== run || options.session() !== run.session)
      throw new MeetingOwnerChangedError();
  };
  const validate = async (run: Owner) => {
    synchronousCheck(run);
    const identity = await readMeetingIdentity(run.session, origin, run.abort.signal);
    if (identity !== run.identity) throw new MeetingOwnerChangedError();
    synchronousCheck(run);
  };
  const cleanup = async (run: Owner, discard: boolean) => {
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
  const pause = async (run: Owner) => {
    if (run.poll) clearInterval(run.poll);
    delete run.poll;
    run.audioLevels?.stop();
    await run.recording.suspend();
    await run.host.stop();
    if (owner === run && !run.abort.signal.aborted) options.onRecoveryNeeded?.();
  };
  const cancel = async () => {
    epoch++;
    const run = owner;
    if (!run) return;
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
  ) => {
    const assertStartupCurrent = () => {
      let current: boolean;
      try {
        current = startupCurrent();
      } catch {
        current = false;
      }
      if (!current) throw new Error("Meeting session changed");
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
        const url = meetingAppEndpoint(appBase, "/_agent-native/actions/get-meeting-note");
        url.searchParams.set("id", selected!);
        const response = await session.fetch(url.href, {
          credentials: "include",
          redirect: "error",
          cache: "no-store",
        });
        assertStartupCurrent();
        const data: unknown = response.ok ? await response.json() : null;
        assertStartupCurrent();
        const verifiedIdentity = await sessionIdentity(session, origin);
        assertStartupCurrent();
        if (
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session ||
          verifiedIdentity !== identity ||
          disposed ||
          epoch !== startEpoch ||
          options.session() !== session
        )
          throw new Error("Meeting session changed");
        if (!response.ok || (data as { note?: { id?: unknown } } | null)?.note?.id !== selected)
          throw new Error("Meeting note unavailable");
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
      const bound: BoundCaptureSession = {
        get valid() {
          return (
            !run.abort.signal.aborted && owner === run && options.session() === session && !disposed
          );
        },
        assertValid: () => synchronousCheck(run),
        fetch: async (url, init) => {
          if (new URL(url).origin !== origin) throw new Error("Invalid meeting server");
          await validate(run);
          const response = await session.fetch(url, {
            ...init,
            signal: AbortSignal.any([run.abort.signal, ...(init.signal ? [init.signal] : [])]),
          });
          await validate(run);
          return response;
        },
      };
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
      );
      owner = run;
      if (options.onAudioLevels) {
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
          onLevels: options.onAudioLevels,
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
        options.onState("recording");
        synchronousCheck(run);
        run.poll = setInterval(() => {
          void validate(run).catch((error) => {
            if (owner !== run || run.abort.signal.aborted) return;
            const work =
              error instanceof MeetingOwnerChangedError ? cleanup(run, true) : pause(run);
            void work.then(() => report(error), report);
          });
        }, 1000);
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
    run.audioLevels?.stop();
    options.onState("stopping");
    try {
      await validate(run);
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
  return {
    start: (noteId?: string) => begin(noteId, false),
    startNew: (title = "", expectedIdentity?: string) =>
      begin(undefined, true, title, false, expectedIdentity),
    startForNote: (id: string, expectedIdentity?: string, startupCurrent?: () => boolean) =>
      begin(id, false, "", true, expectedIdentity, startupCurrent),
    stop,
    cancel,
    async dispose() {
      if (disposed) return;
      const run = owner;
      if (run) {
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
      options.onState("disabled");
    },
  };
}
