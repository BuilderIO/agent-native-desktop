import type { VoiceSession } from "../dictation/flow.ts";

export type LiveMeetingNote = {
  title: string;
  segments: {
    speaker: string | null;
    content: string;
    source?: "microphone" | "system" | null;
    /** Sample-relative milliseconds; never a wall-clock timestamp. */
    startMs?: number | null;
  }[];
  phase: "loading" | "ready" | "unavailable";
};

/** Bounded action reads keep transcript content in its existing account session. */
export async function readLiveMeetingNote(options: {
  origin: string;
  noteId: string;
  session: VoiceSession;
  signal: AbortSignal;
  offset?: number;
}): Promise<LiveMeetingNote & { offset: number }> {
  const { signal, noteId } = options;
  const read = async (action: string, params: Record<string, string>) => {
    signal.throwIfAborted();
    const url = new URL(`/_agent-native/actions/${action}`, options.origin);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await options.session.fetch(url.href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    signal.throwIfAborted();
    if (!response.ok) throw new Error("Live transcript unavailable");
    const data: unknown = await response.json();
    signal.throwIfAborted();
    if (!data || typeof data !== "object") throw new Error("Invalid live transcript response");
    return data as Record<string, unknown>;
  };
  const data = await read("get-meeting-note", { id: noteId });
  const note = data.note as { id?: unknown; title?: unknown } | undefined;
  if (note?.id !== noteId || typeof note.title !== "string")
    throw new Error("Invalid live meeting note");
  let offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid transcript offset");
  const tail: LiveMeetingNote["segments"] = [];
  for (let page = 0; page < 20; page++) {
    const data = await read("list-transcript-segments", {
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
        speaker: segment.speaker?.slice(0, 100) ?? null,
        content: segment.content.slice(0, 2000),
        ...(segment.source !== undefined ? { source: segment.source } : {}),
        ...(segment.startMs !== undefined ? { startMs: segment.startMs } : {}),
      });
      if (tail.length > 8) tail.shift();
    }
    if (!data.hasMore && !data.segments.length && offset > 0) {
      offset = 0;
      tail.length = 0;
      continue;
    }
    if (!data.hasMore)
      return {
        title: note.title.slice(0, 500),
        segments: tail,
        phase: "ready",
        offset: Math.max(0, offset + data.segments.length - 8),
      };
    if (data.segments.length !== 500 || data.nextOffset !== offset + data.segments.length)
      throw new Error("Invalid live transcript pagination");
    offset = data.nextOffset as number;
  }
  throw new Error("Open the note to read this long transcript");
}
