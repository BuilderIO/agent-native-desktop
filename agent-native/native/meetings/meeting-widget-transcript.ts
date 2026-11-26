import type { LiveMeetingNote, LiveMeetingSegment } from "./live-note.ts";
import type { ChunkTrack } from "./meeting-chunk-store.ts";

export type MeetingTranscriptIdentity = { documentId: string; clientRecordingId: string };
type ChunkIdentity = MeetingTranscriptIdentity & { track: ChunkTrack; seq: number };
export type MeetingFinalSegment = { startMs: number; text: string; speakerName?: string };
export type MeetingTranscriptEvent = ChunkIdentity &
  (
    | { kind: "interim"; startMs: number; text: string }
    | {
        kind: "local";
        revision: number;
        /** Recording offset of the newest audio this text covers. */
        startMs: number;
        committed: string;
        tentative: string;
      }
    | { kind: "final"; segments: MeetingFinalSegment[] }
  );

/** Splits a chunk's running text into sentences, each with its stable and still-revisable parts. */
function sentences(committed: string, tentative: string) {
  const text = committed + tentative;
  const parts: { content: string; tentative: string }[] = [];
  let at = 0;
  for (const part of text.match(/[^.!?]*[.!?]+["')\]]*|[^.!?]+$/g) ?? []) {
    const split = Math.max(0, Math.min(part.length, committed.length - at));
    at += part.length;
    let stable = part.slice(0, split).trimStart();
    let revisable = part.slice(split).trimEnd();
    if (!revisable) stable = stable.trimEnd();
    if (!stable) revisable = revisable.trimStart();
    if (stable || revisable) parts.push({ content: stable, tentative: revisable });
  }
  return parts;
}

const transcriptText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
const includesText = (whole: string, part: string) => ` ${whole} `.includes(` ${part} `);

const tailSize = 8;
const PREVIEW_WINDOW_MS = 3000;

export class MeetingWidgetTranscript {
  private readonly identity: MeetingTranscriptIdentity;
  private readonly previews = new Map<string, Map<number, LiveMeetingSegment>>();
  private readonly finals = new Map<string, LiveMeetingSegment[]>();
  private readonly local = new Map<
    string,
    { revision: number; firstSeen: number[]; segments: LiveMeetingSegment[] }
  >();
  private readonly committed = new Set<string>();
  private readonly finalText = new Map<string, string>();
  private readonly saved = new Set<string>();

  private readonly onProgress: (() => void) | undefined;

  constructor(identity: MeetingTranscriptIdentity, onProgress?: () => void) {
    this.identity = identity;
    this.onProgress = onProgress;
  }

  update(event: MeetingTranscriptEvent): boolean {
    if (
      this.identity.documentId !== event.documentId ||
      this.identity.clientRecordingId !== event.clientRecordingId
    )
      return false;
    const key = `${event.track}:${event.seq}`;
    if (this.committed.has(key)) return false;
    const speaker = event.track === "microphone" ? "You" : "System audio";
    const line = (startMs: number, content: string) => ({
      startMs,
      content,
      speaker,
      source: event.track,
    });
    if (event.kind === "local") {
      const previous = this.local.get(key);
      if (previous && previous.revision >= event.revision) return false;
      this.progress(key, event.committed + event.tentative);
      // A sentence keeps the time it first appeared so the two tracks interleave as people speak.
      const firstSeen = previous?.firstSeen ?? [];
      const segments = sentences(event.committed, event.tentative).map((sentence, index) => ({
        ...line((firstSeen[index] ??= event.startMs), sentence.content),
        ...(sentence.tentative ? { tentative: sentence.tentative } : {}),
      }));
      this.local.set(key, { revision: event.revision, firstSeen, segments });
      const takeover = firstSeen[0];
      const windows = this.previews.get(key);
      if (windows && takeover !== undefined)
        for (const start of windows.keys())
          if (start + PREVIEW_WINDOW_MS > takeover) windows.delete(start);
    } else if (event.kind === "interim") {
      const windows = this.previews.get(key) ?? new Map<number, LiveMeetingSegment>();
      this.progress(key, event.text, event.startMs);
      windows.set(event.startMs, { ...line(event.startMs, event.text), interim: true });
      this.previews.set(key, windows);
    } else {
      if (this.onProgress && event.segments.length) {
        const text = event.segments.map((segment) => segment.text).join(" ");
        this.progress(key, text);
        this.finalText.set(key, transcriptText(text));
      }
      this.committed.add(key);
      this.previews.delete(key);
      this.local.delete(key);
      if (event.segments.length) {
        this.finals.set(
          key,
          event.segments.slice(-tailSize).map((segment) => ({
            ...line(segment.startMs, segment.text),
            speaker: event.track === "system" ? (segment.speakerName ?? speaker) : speaker,
          })),
        );
        const oldest = this.finals.keys().next().value;
        if (this.finals.size > tailSize && oldest !== undefined) this.finals.delete(oldest);
      }
    }
    return true;
  }

  private progress(key: string, value: string, window?: number) {
    if (!this.onProgress) return;
    const text = transcriptText(value);
    if (!text) return;
    const local = transcriptText(
      this.local
        .get(key)
        ?.segments.map((segment) => segment.content + (segment.tentative ?? ""))
        .join(" ") ?? "",
    );
    const previews = this.previews.get(key);
    const preview = transcriptText(
      window === undefined
        ? [...(previews?.entries() ?? [])]
            .sort(([a], [b]) => a - b)
            .map(([, segment]) => segment.content)
            .join(" ")
        : (previews?.get(window)?.content ?? ""),
    );
    if (
      !includesText(local, text) &&
      !includesText(preview, text) &&
      !includesText(this.finalText.get(key) ?? "", text)
    )
      this.onProgress();
  }

  acceptSaved(note: LiveMeetingNote): boolean {
    let changed = false;
    const savedText = new Map<string, string[]>();
    for (const segment of note.segments) {
      if (
        segment.clientRecordingId !== this.identity.clientRecordingId ||
        segment.chunkSeq === undefined ||
        !segment.source
      )
        continue;
      const key = `${segment.source}:${segment.chunkSeq}`;
      const parts = savedText.get(key) ?? [];
      parts.push(segment.content);
      savedText.set(key, parts);
    }
    for (const [key, parts] of savedText) {
      if (this.onProgress && !this.saved.has(key)) {
        this.progress(key, parts.join(" "));
        this.finalText.delete(key);
        this.saved.add(key);
      }
      this.committed.add(key);
      if (this.previews.delete(key)) changed = true;
      if (this.local.delete(key)) changed = true;
      if (this.finals.delete(key)) changed = true;
    }
    return changed;
  }

  note(saved: LiveMeetingNote): LiveMeetingNote {
    if (!this.previews.size && !this.local.size && !this.finals.size) return saved;
    const earlier: LiveMeetingSegment[] = [];
    const current: LiveMeetingSegment[] = [];
    for (const segment of saved.segments)
      (segment.clientRecordingId === this.identity.clientRecordingId ? current : earlier).push(
        segment,
      );
    for (const windows of this.previews.values()) current.push(...windows.values());
    for (const local of this.local.values()) current.push(...local.segments);
    for (const final of this.finals.values()) current.push(...final);
    current.sort(
      (a, b) =>
        (a.startMs ?? -1) - (b.startMs ?? -1) || (a.source ?? "").localeCompare(b.source ?? ""),
    );
    return {
      ...saved,
      phase: saved.phase === "loading" ? "ready" : saved.phase,
      segments: [...earlier, ...current].slice(-tailSize),
    };
  }
}
