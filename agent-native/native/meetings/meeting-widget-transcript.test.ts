import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import type { LiveMeetingNote } from "./live-note.ts";
import { MeetingWidgetTranscript } from "./meeting-widget-transcript.ts";

const identity = { documentId: "note", clientRecordingId: "one" };
const note: LiveMeetingNote = { title: "Note", phase: "ready", segments: [] };

NodeTest.test(
  "replaces only the finalized track and chunk and drops events for another recording",
  () => {
    const transcript = new MeetingWidgetTranscript(identity);
    const microphone = { ...identity, track: "microphone" as const };
    transcript.update({ ...microphone, kind: "interim", seq: 0, startMs: 0, text: "first" });
    transcript.update({ ...microphone, kind: "interim", seq: 0, startMs: 3000, text: "second" });
    transcript.update({
      ...microphone,
      kind: "interim",
      seq: 1,
      startMs: 10000,
      text: "next chunk",
    });
    transcript.update({
      ...identity,
      kind: "interim",
      track: "system",
      seq: 0,
      startMs: 0,
      text: "other speaker",
    });
    const lines = () =>
      transcript
        .note(note)
        .segments.map(({ content, speaker, interim }) => [content, speaker, interim ?? false]);
    NodeAssert.deepEqual(lines(), [
      ["first", "You", true],
      ["other speaker", "System audio", true],
      ["second", "You", true],
      ["next chunk", "You", true],
    ]);

    transcript.update({
      ...microphone,
      kind: "final",
      seq: 0,
      segments: [
        { startMs: 1000, text: "saved first" },
        { startMs: 4000, text: "saved second" },
      ],
    });
    transcript.update({ ...microphone, kind: "interim", seq: 0, startMs: 6000, text: "late" });
    transcript.update({ ...microphone, kind: "final", seq: 1, segments: [] });
    transcript.update({
      ...microphone,
      documentId: "different note",
      kind: "interim",
      seq: 2,
      startMs: 70000,
      text: "old note",
    });
    transcript.update({
      ...microphone,
      clientRecordingId: "different recording",
      kind: "interim",
      seq: 2,
      startMs: 70000,
      text: "old recording",
    });
    NodeAssert.deepEqual(lines(), [
      ["other speaker", "System audio", true],
      ["saved first", "You", false],
      ["saved second", "You", false],
    ]);
  },
);

NodeTest.test(
  "uses saved-note rows once fetched and keeps other committed chunks in the tail",
  () => {
    const transcript = new MeetingWidgetTranscript(identity);
    const system = { ...identity, track: "system" as const };
    transcript.update({
      ...system,
      kind: "final",
      seq: 0,
      segments: [{ startMs: 100, text: "early final" }],
    });
    transcript.update({
      ...system,
      kind: "final",
      seq: 1,
      segments: [{ startMs: 11000, text: "later final" }],
    });
    transcript.update({ ...system, kind: "interim", seq: 2, startMs: 71000, text: "preview" });
    const saved = {
      ...note,
      segments: [
        {
          clientRecordingId: identity.clientRecordingId,
          chunkSeq: 0,
          source: "system" as const,
          startMs: 100,
          speaker: "Alice",
          content: "early final",
        },
        {
          clientRecordingId: identity.clientRecordingId,
          chunkSeq: 2,
          source: "system" as const,
          startMs: 71100,
          speaker: "Bob",
          content: "already saved",
        },
      ],
    };
    transcript.acceptSaved(saved);
    NodeAssert.deepEqual(
      transcript.note(saved).segments.map(({ speaker, content }) => [speaker, content]),
      [
        ["Alice", "early final"],
        ["System audio", "later final"],
        ["Bob", "already saved"],
      ],
    );
    NodeAssert.equal(
      transcript.update({ ...system, kind: "interim", seq: 2, startMs: 74000, text: "late" }),
      false,
    );
  },
);

NodeTest.test(
  "a new recording's preview stays visible on a note with a longer saved transcript",
  () => {
    const transcript = new MeetingWidgetTranscript(identity);
    const saved = {
      ...note,
      segments: Array.from({ length: 8 }, (_, index) => ({
        clientRecordingId: "earlier-recording",
        startMs: 60000 + index,
        speaker: "You",
        content: "earlier speech",
      })),
    };
    transcript.update({
      ...identity,
      kind: "interim",
      track: "microphone",
      seq: 0,
      startMs: 0,
      text: "new recording",
    });
    NodeAssert.equal(transcript.note(saved).segments.at(-1)?.content, "new recording");
  },
);
