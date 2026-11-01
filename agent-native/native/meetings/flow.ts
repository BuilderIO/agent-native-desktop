import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import { CaptureHelperHost } from "./host.ts";
import { MeetingChunkRecording, type BoundCaptureSession } from "./meeting-chunk-recording.ts";
import { createMeetingCaptureRouter } from "./router.ts";

export type MeetingState = "ready" | "starting" | "recording" | "stopping" | "error" | "disabled";
type Owner = {
  session: VoiceSession;
  identity: string;
  abort: AbortController;
  recording: MeetingChunkRecording;
  host: CaptureHelperHost;
  poll?: ReturnType<typeof setInterval>;
};

export function createMeetingFlow(options: {
  executable: string;
  stateDir: string;
  origin: string;
  session(): VoiceSession;
  selectedNoteId(): string | null;
  onState(state: MeetingState, message?: string): void;
  /** Test injection: production uses the signed helper. */
  createHost?: (executable: string, stateDir: string) => CaptureHelperHost;
}) {
  const origin = new URL(options.origin).origin;
  const app = { id: "meeting-notes-2" };
  let owner: Owner | undefined;
  let disposed = false;
  let starting = false;
  let epoch = 0;
  const report = (error: unknown) =>
    options.onState("error", error instanceof Error ? error.message : "Meeting capture failed");
  const synchronousCheck = (run: Owner) => {
    if (disposed || run.abort.signal.aborted || owner !== run || options.session() !== run.session)
      throw new Error("Meeting session changed");
  };
  const validate = async (run: Owner) => {
    synchronousCheck(run);
    if ((await sessionIdentity(run.session, origin)) !== run.identity)
      throw new Error("Meeting account changed");
    synchronousCheck(run);
  };
  const cleanup = async (run: Owner, discard: boolean) => {
    if (run.poll) clearInterval(run.poll);
    run.abort.abort();
    try {
      if (discard) await run.recording.discard();
    } finally {
      await run.host.stop();
      if (owner === run) owner = undefined;
    }
  };
  const cancel = async () => {
    epoch++;
    const run = owner;
    if (!run) return;
    await cleanup(run, true);
    if (!disposed) options.onState("ready");
  };
  const start = async (noteId?: string) => {
    if (disposed || starting || owner) throw new Error("Meeting capture is busy");
    const selected = options.selectedNoteId();
    if (!selected || (noteId !== undefined && selected !== noteId) || selected.length > 128)
      throw new Error("Open a meeting note first");
    starting = true;
    const startEpoch = epoch;
    options.onState("starting");
    try {
      const session = options.session();
      const identity = await sessionIdentity(session, origin);
      if (
        disposed ||
        epoch !== startEpoch ||
        options.session() !== session ||
        options.selectedNoteId() !== selected
      )
        throw new Error("Meeting session changed");
      const host =
        options.createHost?.(options.executable, options.stateDir) ??
        new CaptureHelperHost(options.executable, options.stateDir);
      const run = { session, identity, host, abort: new AbortController() } as Owner;
      const context = { app, scope: identity, baseUrl: origin };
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
      run.recording = new MeetingChunkRecording(
        createMeetingCaptureRouter(host, options.stateDir),
        () => (owner === run && !run.abort.signal.aborted ? context : null),
        bound.fetch,
        options.stateDir,
        report,
        async () => host.terminateSession(),
        async () => bound,
      );
      owner = run;
      try {
        await validate(run);
        await run.recording.recover();
        await validate(run);
        await run.recording.start(selected, identity, run.abort.signal);
        await validate(run);
        options.onState("recording");
        run.poll = setInterval(() => {
          void validate(run).catch((error) => {
            if (owner !== run || run.abort.signal.aborted) return;
            run.abort.abort();
            void cleanup(run, true).then(() => report(error), report);
          });
        }, 1000);
      } catch (error) {
        await cleanup(run, false);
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
    options.onState("stopping");
    try {
      await validate(run);
      await run.recording.stop();
      await validate(run);
      options.onState("ready");
    } catch (error) {
      report(error);
      throw error;
    } finally {
      await cleanup(run, false);
    }
  };
  return {
    start,
    stop,
    cancel,
    async dispose() {
      disposed = true;
      await cancel();
      options.onState("disabled");
    },
  };
}
