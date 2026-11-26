import type { VoiceSession } from "../dictation/flow.ts";
import {
  readTranscribingPolicyNotice,
  type TranscribingPolicyNotice,
} from "./transcribing-policy.ts";
import { meetingAppEndpoint } from "./app-endpoint.ts";

export type RecordingTiming = {
  clientRecordingId: string;
  captureStartedAtUnixMs: number | null;
  firstSystemStartMs: number | null;
  firstSystemTranscriptAtUnixMs: number | null;
  basis: "native-capture-start-acknowledged" | "unknown";
};

export class RecordingTimingUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordingTimingUnavailableError";
  }
}

export class RecordingTimingAccessDeniedError extends RecordingTimingUnavailableError {
  constructor() {
    super("Recording timing access denied");
    this.name = "RecordingTimingAccessDeniedError";
  }
}

export class LiveMeetingNoteAccessLostError extends Error {}

export type RecordingStopReason = "recording_stopped" | "document_deleted";
type RecordingPolicyStatus = {
  policy: TranscribingPolicyNotice | "allow";
  nextBoundaryAtUnixMs?: number;
  stopRequested: boolean;
};

export type LiveMeetingSegment = {
  speaker: string | null;
  content: string;
  source?: "microphone" | "system" | null;
  /** Sample-relative milliseconds; never a wall-clock timestamp. */
  startMs?: number | null;
  clientRecordingId?: string;
  chunkSeq?: number;
  interim?: true;
  /** The on-device preview's still-revisable words, shown dimmed after `content`. */
  tentative?: string;
};

export type LiveMeetingNote = {
  title: string;
  segments: LiveMeetingSegment[];
  phase: "loading" | "ready" | "unavailable";
  recordingTiming?: RecordingTiming;
};

export async function readMeetingRecordingStatus(options: {
  origin: string;
  noteId: string;
  recordingId: string;
  session: VoiceSession;
  signal: AbortSignal;
  evaluatePolicy?: boolean;
  refreshCalendar?: boolean;
}): Promise<RecordingStopReason | RecordingPolicyStatus | "legacy" | undefined> {
  const { origin, noteId, recordingId, session, signal } = options;
  const url = meetingAppEndpoint(origin, "/_agent-native/actions/get-meeting-recording-status");
  url.searchParams.set("documentId", noteId);
  url.searchParams.set("clientRecordingId", recordingId);
  if (options.evaluatePolicy) url.searchParams.set("evaluatePolicy", "1");
  if (options.refreshCalendar) url.searchParams.set("refreshCalendar", "1");
  signal.throwIfAborted();
  const response = await session.fetch(url.href, {
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  signal.throwIfAborted();
  if (response.status === 404) {
    const body = await response.text();
    signal.throwIfAborted();
    if (!body.trim() || body.includes("Cannot find any route matching " + url.pathname))
      return "legacy";
    return;
  }
  if (!response.ok) return;
  const status = (await response.json()) as Record<string, unknown> | null;
  signal.throwIfAborted();
  if (status?.clientRecordingId !== recordingId) return;
  if (status.terminationReason === "document_deleted") return "document_deleted";
  const stopRequested = typeof status.stopRequestedAt === "string";
  const policy = status.policy;
  if (policy && typeof policy === "object" && "outcome" in policy) {
    const decision = policy.outcome === "allow" ? "allow" : readTranscribingPolicyNotice(policy);
    const boundary = "nextBoundaryAtUnixMs" in policy ? policy.nextBoundaryAtUnixMs : undefined;
    if (decision)
      return {
        policy: decision,
        stopRequested,
        ...(typeof boundary === "number" && Number.isSafeInteger(boundary)
          ? { nextBoundaryAtUnixMs: boundary }
          : {}),
      };
  }
  if (stopRequested) return "recording_stopped";
}

type LiveNoteRead = {
  origin: string;
  noteId: string;
  session: VoiceSession;
  signal: AbortSignal;
  offset?: number;
  recordingId?: string;
  skipTiming?: boolean;
  onStopRequested?: (reason: RecordingStopReason) => Promise<boolean>;
  onTranscriptReady?: (note: LiveMeetingNote & { offset: number }) => void;
};
type LiveNoteResult = LiveMeetingNote & { offset: number };

export function readLiveMeetingNote(
  options: LiveNoteRead & Required<Pick<LiveNoteRead, "onStopRequested">>,
): Promise<LiveNoteResult | undefined>;
export function readLiveMeetingNote(
  options: Omit<LiveNoteRead, "onStopRequested">,
): Promise<LiveNoteResult>;
/** Bounded action reads keep transcript content in its existing account session. */
export async function readLiveMeetingNote(
  options: LiveNoteRead,
): Promise<LiveNoteResult | undefined> {
  const { signal, noteId } = options;
  const read = async (url: URL, params: Record<string, string>) => {
    signal.throwIfAborted();
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await options.session.fetch(url.href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    signal.throwIfAborted();
    return response;
  };
  const readData = async (response: Response) => {
    const data: unknown = await response.json();
    signal.throwIfAborted();
    if (!data || typeof data !== "object") throw new Error("Invalid live transcript response");
    return data as Record<string, unknown>;
  };
  const readNoteData = async (action: string, params: Record<string, string>) => {
    const url = new URL(`/_agent-native/actions/${action}`, options.origin);
    const response = await read(url, params);
    if (response.status === 401 || response.status === 403 || response.status === 404)
      throw new LiveMeetingNoteAccessLostError("Live meeting note unavailable");
    if (!response.ok) throw new Error("Live transcript unavailable");
    return readData(response);
  };

  const data = await readNoteData("get-meeting-note", { id: noteId });
  const note = data.note as { id?: unknown; title?: unknown; trashedAt?: unknown } | undefined;
  if (note?.id !== noteId || typeof note.title !== "string")
    throw new Error("Invalid live meeting note");
  if (data.trashed === true || typeof note.trashedAt === "string")
    throw new LiveMeetingNoteAccessLostError("Live meeting note is in Trash");
  if (
    data.recordingActive === false &&
    data.transcriptionPending === true &&
    (await options.onStopRequested?.("recording_stopped"))
  )
    return;
  let offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid transcript offset");
  const tail: LiveMeetingNote["segments"] = [];
  for (let page = 0; page < 20; page++) {
    const data = await readNoteData("list-transcript-segments", {
      documentId: noteId,
      limit: "500",
      offset: String(offset),
    });
    if (
      !Array.isArray(data.segments) ||
      data.segments.length > 500 ||
      typeof data.hasMore !== "boolean"
    )
      throw new Error("Invalid live transcript page");
    for (const segment of data.segments) {
      if (
        !segment ||
        typeof segment !== "object" ||
        segment.documentId !== noteId ||
        typeof segment.content !== "string" ||
        (segment.speaker !== null && typeof segment.speaker !== "string") ||
        (segment.source !== undefined &&
          segment.source !== null &&
          segment.source !== "microphone" &&
          segment.source !== "system") ||
        (segment.startMs !== undefined &&
          segment.startMs !== null &&
          (!Number.isSafeInteger(segment.startMs) || segment.startMs < 0))
      )
        throw new Error("Invalid live transcript segment");
      tail.push({
        speaker:
          segment.source === "microphone"
            ? "You"
            : typeof segment.speakerName === "string"
              ? segment.speakerName.slice(0, 100)
              : (segment.speaker?.slice(0, 100) ?? null),
        content: segment.content.slice(0, 2000),
        ...(segment.source !== undefined ? { source: segment.source } : {}),
        ...(segment.startMs !== undefined ? { startMs: segment.startMs } : {}),
        ...(typeof segment.clientRecordingId === "string" && Number.isSafeInteger(segment.chunkSeq)
          ? { clientRecordingId: segment.clientRecordingId, chunkSeq: segment.chunkSeq }
          : {}),
      });
      if (tail.length > 8) tail.shift();
    }
    if (!data.hasMore && !data.segments.length && offset > 0) {
      offset = 0;
      tail.length = 0;
      continue;
    }
    if (!data.hasMore) {
      const result: LiveMeetingNote & { offset: number } = {
        title: note.title.slice(0, 500),
        segments: tail,
        phase: "ready",
        offset: Math.max(0, offset + data.segments.length - 8),
      };
      options.onTranscriptReady?.(result);
      if (options.recordingId !== undefined && !options.skipTiming) {
        try {
          result.recordingTiming = await readRecordingTiming(options.recordingId);
        } catch (error) {
          if (signal.aborted) {
            const reason = signal.reason;
            const timedOut =
              (reason &&
                typeof reason === "object" &&
                "name" in reason &&
                reason.name === "TimeoutError") ||
              (error &&
                typeof error === "object" &&
                "name" in error &&
                error.name === "TimeoutError");
            if (timedOut) {
              throw new RecordingTimingUnavailableError(
                error instanceof Error ? error.message : "Recording timing timed out",
              );
            }
            throw error;
          }
          if (error instanceof RecordingTimingUnavailableError) throw error;
          throw new RecordingTimingUnavailableError(
            error instanceof Error ? error.message : "Recording timing unavailable",
          );
        }
      }
      return result;
    }
    if (data.segments.length !== 500 || data.nextOffset !== offset + data.segments.length)
      throw new Error("Invalid live transcript pagination");
    offset = data.nextOffset as number;
  }
  throw new Error("Open the note to read this long transcript");

  async function readRecordingTiming(clientRecordingId: string): Promise<RecordingTiming> {
    if (!clientRecordingId || clientRecordingId.length > 128)
      throw new Error("Invalid recording ID");
    const unknown: RecordingTiming = {
      clientRecordingId,
      captureStartedAtUnixMs: null,
      firstSystemStartMs: null,
      firstSystemTranscriptAtUnixMs: null,
      basis: "unknown",
    };
    signal.throwIfAborted();
    const url = meetingAppEndpoint(
      options.origin,
      "/_agent-native/actions/get-recording-transcript-timing",
    );
    url.searchParams.set("documentId", noteId);
    url.searchParams.set("clientRecordingId", clientRecordingId);
    const response = await options.session.fetch(url.href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    signal.throwIfAborted();
    // Older servers may not have this action yet. Keep timing unknown and do not retry.
    if (response.status === 404) return unknown;
    if (response.status === 403) throw new RecordingTimingAccessDeniedError();
    if (!response.ok) throw new Error("Recording timing unavailable");
    const raw: unknown = await response.json();
    signal.throwIfAborted();
    if (!raw || typeof raw !== "object") throw new Error("Invalid recording timing");
    const timing = raw as Record<string, unknown>;
    const captureStartedAtUnixMs = timing.captureStartedAtUnixMs;
    const firstSystemStartMs = timing.firstSystemStartMs;
    const firstSystemTranscriptAtUnixMs = timing.firstSystemTranscriptAtUnixMs;
    const nullablePositiveSafeInteger = (value: unknown): value is number | null =>
      value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
    const nullableNonnegativeSafeInteger = (value: unknown): value is number | null =>
      value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
    if (
      timing.clientRecordingId !== clientRecordingId ||
      !nullablePositiveSafeInteger(captureStartedAtUnixMs) ||
      !nullableNonnegativeSafeInteger(firstSystemStartMs) ||
      !nullablePositiveSafeInteger(firstSystemTranscriptAtUnixMs) ||
      (timing.basis !== "native-capture-start-acknowledged" && timing.basis !== "unknown")
    )
      throw new Error("Invalid recording timing");
    if (timing.basis === "unknown") {
      if (captureStartedAtUnixMs !== null || firstSystemTranscriptAtUnixMs !== null)
        throw new Error("Invalid unknown recording timing");
    } else {
      if (typeof captureStartedAtUnixMs !== "number")
        throw new Error("Invalid acknowledged recording timing");
      if (firstSystemStartMs === null) {
        if (firstSystemTranscriptAtUnixMs !== null)
          throw new Error("Incomplete recording transcript timing");
      } else {
        const transcriptAtUnixMs = captureStartedAtUnixMs + firstSystemStartMs;
        if (Number.isSafeInteger(transcriptAtUnixMs)) {
          if (firstSystemTranscriptAtUnixMs !== transcriptAtUnixMs)
            throw new Error("Inconsistent recording transcript timing");
        } else if (firstSystemTranscriptAtUnixMs !== null) {
          throw new Error("Overflowed recording transcript timing");
        }
      }
    }
    return {
      clientRecordingId,
      captureStartedAtUnixMs,
      firstSystemStartMs,
      firstSystemTranscriptAtUnixMs,
      basis: timing.basis,
    };
  }
}
