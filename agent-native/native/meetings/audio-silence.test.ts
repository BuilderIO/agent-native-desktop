import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createMeetingAudioLevels } from "./audio-levels.ts";
import type { CaptureHelperHost } from "./host.ts";

it("stops once after five minutes of observed silence on both sources, resetting on speech or gaps", () => {
  const host = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & CaptureHelperHost;
  const onSilence = vi.fn();
  let now = 0;
  const levels = createMeetingAudioLevels({
    host,
    documentId: "note",
    isCurrent: () => true,
    onLevels() {},
    onSilence,
    scheduler: { now: () => now, setTimeout: vi.fn(), clearTimeout: vi.fn() },
  });
  const sample = (microphone = 0.001, system = 0.001, recordingId = "recording") => {
    now += 1000;
    host.emit("capture.audio.levels", {
      recordingId,
      microphone,
      system,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    });
  };
  levels.start("recording");
  for (const source of ["microphone", "system", "gap", "foreign"] as const) {
    for (let i = 0; i < 299; i++) sample();
    expect(onSilence).not.toHaveBeenCalled();
    if (source === "microphone") sample(0.05, 0);
    if (source === "system") sample(0, 0.05);
    if (source === "gap") now += 10_000;
    if (source === "foreign") {
      now += 10_000;
      sample(0, 0, "old-recording");
    }
  }
  for (let i = 0; i < 301; i++) sample();
  expect(onSilence).toHaveBeenCalledExactlyOnceWith("recording");
  for (let i = 0; i < 301; i++) sample();
  expect(onSilence).toHaveBeenCalledOnce();
  levels.stop();
  sample();
  expect(host.listenerCount("capture.audio.levels")).toBe(0);
});

it("reports three minutes without the other side once, even while the microphone hears speech", () => {
  const host = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & CaptureHelperHost;
  const onRemoteSilence = vi.fn();
  const onSilence = vi.fn();
  let now = 0;
  const levels = createMeetingAudioLevels({
    host,
    documentId: "note",
    isCurrent: () => true,
    onLevels() {},
    onSilence,
    onRemoteSilence,
    scheduler: { now: () => now, setTimeout: vi.fn(), clearTimeout: vi.fn() },
  });
  const sample = (system: number, systemEnabled = true) => {
    now += 1000;
    host.emit("capture.audio.levels", {
      recordingId: "recording",
      microphone: 0.05,
      system,
      systemEnabled,
      microphoneMuted: null,
      systemMuted: null,
    });
  };
  levels.start("recording");
  for (let i = 0; i < 179; i++) sample(0);
  sample(0.05);
  for (let i = 0; i < 179; i++) sample(0, false);
  expect(onRemoteSilence).not.toHaveBeenCalled();
  for (let i = 0; i < 181; i++) sample(0);
  expect(onRemoteSilence).toHaveBeenCalledExactlyOnceWith("recording");
  for (let i = 0; i < 181; i++) sample(0);
  expect(onRemoteSilence).toHaveBeenCalledOnce();
  expect(onSilence).not.toHaveBeenCalled();
  levels.stop();
});
