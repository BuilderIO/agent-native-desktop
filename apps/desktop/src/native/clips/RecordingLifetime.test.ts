import { describe, expect, it } from "vite-plus/test";
import { createRecordingLifetime } from "./RecordingLifetime.ts";

describe("recording lifetime", () => {
  // Source shared recorder-shortcuts.ts RecorderUiState, reduced to the transitions the host performs.
  it("walks the whole lifetime: prepare, countdown, record, pause, resume, stop, upload, complete", () => {
    const lifetime = createRecordingLifetime();
    expect(lifetime.state).toBe("idle");
    expect(
      [
        "prepare",
        "countdown",
        "recording",
        "paused",
        "resumed",
        "stopping",
        "finishing",
        "uploading",
        "complete",
      ].map((event) => lifetime.send(event as never)),
    ).toEqual([
      "prepared",
      "countdown",
      "recording",
      "paused",
      "recording",
      "stopping",
      "finishing",
      "uploading",
      "complete",
    ]);
    expect(lifetime.state).toBe("complete");
    expect(lifetime.send("prepare")).toBe("prepared");
  });

  it("is active only while the controls own the interaction", () => {
    const lifetime = createRecordingLifetime();
    expect(lifetime.active).toBe(false);
    lifetime.send("prepare");
    lifetime.send("countdown");
    expect(lifetime.active).toBe(false);
    lifetime.send("recording");
    expect(lifetime.active).toBe(true);
    lifetime.send("paused");
    expect(lifetime.active).toBe(true);
    lifetime.send("stopping");
    expect(lifetime.active).toBe(true);
    lifetime.send("finishing");
    expect(lifetime.active).toBe(false);
  });

  it("ignores an illegal event instead of guessing, and counts discards", () => {
    const lifetime = createRecordingLifetime();
    expect(lifetime.send("recording")).toBeNull();
    expect(lifetime.state).toBe("idle");
    expect(lifetime.send("uploading")).toBeNull();
    lifetime.send("prepare");
    expect(lifetime.send("uploading")).toBeNull();
    expect(lifetime.send("discard")).toBe("idle");
    expect(lifetime.discarded).toBe(1);
  });

  // Source app.tsx: cancel before capture returns to the picker, not to a finished recording.
  it("cancels a countdown back to prepared and a failure to failed", () => {
    const lifetime = createRecordingLifetime();
    lifetime.send("prepare");
    lifetime.send("countdown");
    expect(lifetime.send("discard")).toBe("prepared");
    lifetime.send("countdown");
    expect(lifetime.send("failed")).toBe("failed");
    expect(lifetime.active).toBe(false);
    expect(lifetime.send("discard")).toBe("idle");
  });

  // The port offers "skip countdown", so a recording may start from prepared as well as from countdown; the
  // machine accepts both and the host decides which one it is in. Illegal means "not prepared at all".
  it("starts a recording from prepared (skip countdown) as well as from countdown", () => {
    const skipped = createRecordingLifetime();
    skipped.send("prepare");
    expect(skipped.send("recording")).toBe("recording");
    const counted = createRecordingLifetime();
    counted.send("prepare");
    counted.send("countdown");
    expect(counted.send("recording")).toBe("recording");
  });
});
