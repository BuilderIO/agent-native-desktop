import type { LiveMeetingNote, LiveMeetingSegment } from "./live-note.ts";
import type { ChunkTrack } from "./meeting-chunk-store.ts";

export type MeetingTranscriptIdentity = { documentId: string; clientRecordingId: string };
type ChunkIdentity = MeetingTranscriptIdentity & { track: ChunkTrack; seq: number };
export type MeetingTranscriptEvent = ChunkIdentity &
  (
    | { kind: "interim"; startMs: number; text: string }
    | { kind: "final"; segments: { startMs: number; text: string }[] }
  );

const tailSize = 8;

export class MeetingWidgetTranscript {
  private readonly identity: MeetingTranscriptIdentity;
  private readonly previews = new Map<string, Map<number, LiveMeetingSegment>>();
  private readonly finals = new Map<string, LiveMeetingSegment[]>();
  private readonly committed = new Set<string>();

  constructor(identity: MeetingTranscriptIdentity) {
    this.identity = identity;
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
    if (event.kind === "interim") {
      const windows = this.previews.get(key) ?? new Map<number, LiveMeetingSegment>();
      windows.set(event.startMs, { ...line(event.startMs, event.text), interim: true });
      this.previews.set(key, windows);
    } else {
      this.committed.add(key);
      this.previews.delete(key);
      if (event.segments.length) {
        this.finals.set(
          key,
          event.segments.slice(-tailSize).map((segment) => line(segment.startMs, segment.text)),
        );
        const oldest = this.finals.keys().next().value;
        if (this.finals.size > tailSize && oldest !== undefined) this.finals.delete(oldest);
      }
    }
    return true;
  }

  acceptSaved(note: LiveMeetingNote): boolean {
    let changed = false;
    for (const segment of note.segments) {
      if (
        segment.clientRecordingId !== this.identity.clientRecordingId ||
        segment.chunkSeq === undefined ||
        !segment.source
      )
        continue;
      const key = `${segment.source}:${segment.chunkSeq}`;
      this.committed.add(key);
      if (this.previews.delete(key)) changed = true;
      if (this.finals.delete(key)) changed = true;
    }
    return changed;
  }

  note(saved: LiveMeetingNote): LiveMeetingNote {
    if (!this.previews.size && !this.finals.size) return saved;
    const earlier: LiveMeetingSegment[] = [];
    const current: LiveMeetingSegment[] = [];
    for (const segment of saved.segments)
      (segment.clientRecordingId === this.identity.clientRecordingId ? current : earlier).push(
        segment,
      );
    for (const windows of this.previews.values()) current.push(...windows.values());
    for (const final of this.finals.values()) current.push(...final);
    current.sort(
      (a, b) =>
        (a.startMs ?? -1) - (b.startMs ?? -1) || (a.source ?? "").localeCompare(b.source ?? ""),
    );
    return { ...saved, phase: "ready", segments: [...earlier, ...current].slice(-tailSize) };
  }
}
