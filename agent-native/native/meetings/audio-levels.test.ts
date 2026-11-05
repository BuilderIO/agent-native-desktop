import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import {
  createMeetingAudioLevels,
  type AudioLevelsScheduler,
  type MeetingAudioLevels,
} from "./audio-levels.ts";
import type { CaptureHelperHost } from "./host.ts";

class FakeScheduler implements AudioLevelsScheduler {
  private time = 0;
  private sequence = 0;
  private timers = new Map<number, { at: number; callback: () => void }>();

  now() {
    return this.time;
  }
  setTimeout(callback: () => void, delayMs: number) {
    const id = ++this.sequence;
    this.timers.set(id, { at: this.time + delayMs, callback });
    return id;
  }
  clearTimeout(timer: unknown) {
    this.timers.delete(timer as number);
  }
  advance(milliseconds: number) {
    const end = this.time + milliseconds;
    while (true) {
      const next = [...this.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      this.timers.delete(next[0]);
      this.time = next[1].at;
      next[1].callback();
    }
    this.time = end;
  }
}

function native(
  overrides: Partial<{
    recordingId: string;
    microphone: number;
    system: number;
    systemEnabled: boolean;
    microphoneMuted: boolean | null;
    systemMuted: boolean | null;
  }> = {},
) {
  return {
    recordingId: "recording-1",
    microphone: 0.2,
    system: 0.1,
    systemEnabled: true,
    microphoneMuted: null,
    systemMuted: null,
    ...overrides,
  };
}

function host() {
  return new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & CaptureHelperHost;
}

NodeTest.test("a revoked trailing sample cannot reschedule after a clock moves backwards", () => {
  const emitter = host();
  const deliveries: MeetingAudioLevels[] = [];
  const callbacks: (() => void)[] = [];
  let now = 100;
  let current = true;
  const levels = createMeetingAudioLevels({
    host: emitter,
    documentId: "note-1",
    isCurrent: () => current,
    onLevels: (sample) => deliveries.push(sample),
    scheduler: {
      now: () => now,
      setTimeout: (callback) => {
        callbacks.push(callback);
        return callback;
      },
      clearTimeout: () => {},
    },
  });
  levels.start("recording-1");
  emitter.emit("capture.audio.levels", native());
  now = 110;
  emitter.emit("capture.audio.levels", native());
  NodeAssert.equal(callbacks.length, 1);
  current = false;
  now = -500;
  callbacks.shift()!();
  NodeAssert.equal(callbacks.length, 0);
  NodeAssert.equal(deliveries.length, 1);
  NodeAssert.equal(emitter.listenerCount("capture.audio.levels"), 0);
  levels.stop();
});

NodeTest.test("audio levels emit leading and trailing samples at exact 100ms cadence", () => {
  const emitter = host();
  const scheduler = new FakeScheduler();
  const output: MeetingAudioLevels[] = [];
  const levels = createMeetingAudioLevels({
    host: emitter,
    documentId: "note-1",
    isCurrent: () => true,
    onLevels: (sample) => output.push(sample),
    scheduler,
  });
  levels.start("recording-1");
  emitter.emit("capture.audio.levels", native({ microphone: 0.5, system: 0.1 }));
  scheduler.advance(30);
  emitter.emit("capture.audio.levels", native({ microphone: 0.2, system: 0.1 }));
  scheduler.advance(40);
  emitter.emit("capture.audio.levels", native({ microphone: 0.1, system: 0.05 }));
  scheduler.advance(29);
  NodeAssert.equal(output.length, 1);
  scheduler.advance(1);
  NodeAssert.equal(output.length, 2);
  NodeAssert.equal(output[1]?.documentId, "note-1");
  NodeAssert.equal(output[1]?.clientRecordingId, "recording-1");
  NodeAssert.ok(Math.abs(output[1]!.microphone - 0.1 / (0.5 * 0.27)) < 1e-10);
  NodeAssert.equal(output[1]?.system, 1);
  NodeAssert.equal(output[1]?.systemEnabled, true);
  NodeAssert.equal(output[1]?.microphoneMuted, null);
  NodeAssert.equal(output[1]?.systemMuted, null);
  levels.stop();
});

NodeTest.test("audio levels drop pre-ack, foreign, malformed, and post-disconnect events", () => {
  const emitter = host();
  const scheduler = new FakeScheduler();
  const output: MeetingAudioLevels[] = [];
  const levels = createMeetingAudioLevels({
    host: emitter,
    documentId: "note-1",
    isCurrent: () => true,
    onLevels: (sample) => output.push(sample),
    scheduler,
  });
  emitter.emit("capture.audio.levels", native());
  levels.start("recording-1");
  emitter.emit("capture.audio.levels", native({ recordingId: "recording-2" }));
  emitter.emit("capture.audio.levels", native({ microphone: Number.NaN }));
  emitter.emit("capture.audio.levels", native({ system: 1.01 }));
  emitter.emit("capture.audio.levels", native({ system: 0.01, systemEnabled: false }));
  emitter.emit("capture.audio.levels", native({ systemMuted: "unknown" as never }));
  emitter.emit("capture.audio.levels", { recordingId: "recording-1" });
  emitter.emit("capture.audio.levels", [native()]);
  NodeAssert.equal(output.length, 0);
  emitter.emit("capture.audio.levels", native());
  scheduler.advance(20);
  emitter.emit("capture.audio.levels", native({ microphone: 0.3 }));
  emitter.emit("disconnected");
  scheduler.advance(100);
  emitter.emit("capture.audio.levels", native());
  NodeAssert.equal(output.length, 1);
  NodeAssert.equal(emitter.listenerCount("capture.audio.levels"), 0);
  NodeAssert.equal(emitter.listenerCount("disconnected"), 0);
  levels.stop();
});

NodeTest.test("stopping audio levels cancels a queued trailing sample", () => {
  const emitter = host();
  const scheduler = new FakeScheduler();
  const output: MeetingAudioLevels[] = [];
  const levels = createMeetingAudioLevels({
    host: emitter,
    documentId: "note-1",
    isCurrent: () => true,
    onLevels: (sample) => output.push(sample),
    scheduler,
  });
  levels.start("recording-1");
  emitter.emit("capture.audio.levels", native());
  scheduler.advance(20);
  emitter.emit("capture.audio.levels", native({ microphone: 0.7 }));
  levels.stop();
  scheduler.advance(100);
  NodeAssert.equal(output.length, 1);
  NodeAssert.equal(emitter.listenerCount("capture.audio.levels"), 0);
  NodeAssert.equal(emitter.listenerCount("disconnected"), 0);
});

NodeTest.test(
  "active disconnect clears after stopping, while an old host cannot clear a new recording",
  () => {
    const oldHost = host();
    const newHost = host();
    const scheduler = new FakeScheduler();
    const clears: string[] = [];
    let currentRecordingId = "recording-old";
    const oldLevels = createMeetingAudioLevels({
      host: oldHost,
      documentId: "note-1",
      isCurrent: (id) => currentRecordingId === id,
      onLevels() {},
      onClear: (id) => {
        NodeAssert.equal(oldHost.listenerCount("capture.audio.levels"), 0);
        NodeAssert.equal(oldHost.listenerCount("disconnected"), 0);
        clears.push(id);
      },
      scheduler,
    });
    oldLevels.start("recording-old");
    const newOutput: MeetingAudioLevels[] = [];
    const newLevels = createMeetingAudioLevels({
      host: newHost,
      documentId: "note-2",
      isCurrent: (id) => currentRecordingId === id,
      onLevels: (sample) => newOutput.push(sample),
      onClear: (id) => clears.push(id),
      scheduler,
    });
    currentRecordingId = "recording-new";
    newLevels.start("recording-new");
    oldHost.emit("disconnected");
    NodeAssert.deepEqual(clears, []);
    newHost.emit("capture.audio.levels", native({ recordingId: "recording-new" }));
    NodeAssert.equal(newOutput.length, 1);
    newHost.emit("disconnected");
    NodeAssert.deepEqual(clears, ["recording-new"]);
    newLevels.stop();
  },
);

NodeTest.test(
  "audio normalization resets independently for a new recording and stops on owner loss",
  () => {
    const emitter = host();
    const scheduler = new FakeScheduler();
    const output: MeetingAudioLevels[] = [];
    let current = true;
    const levels = createMeetingAudioLevels({
      host: emitter,
      documentId: "note-1",
      isCurrent: () => current,
      onLevels: (sample) => output.push(sample),
      scheduler,
    });
    levels.start("recording-1");
    emitter.emit("capture.audio.levels", native({ microphone: 0.5, system: 0.25 }));
    levels.start("recording-2");
    emitter.emit("capture.audio.levels", native({ recordingId: "recording-2", microphone: 0.1 }));
    NodeAssert.equal(output[1]?.clientRecordingId, "recording-2");
    NodeAssert.equal(output[1]?.microphone, 1);
    NodeAssert.equal(output[1]?.system, 1);
    current = false;
    emitter.emit("capture.audio.levels", native({ recordingId: "recording-2" }));
    emitter.emit("capture.audio.levels", native({ recordingId: "recording-2" }));
    NodeAssert.equal(output.length, 2);
    NodeAssert.equal(emitter.listenerCount("capture.audio.levels"), 0);
  },
);
