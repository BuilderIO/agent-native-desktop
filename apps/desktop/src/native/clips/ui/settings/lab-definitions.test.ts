import { describe, expect, it } from "vite-plus/test";
import { LAB_DEFINITIONS, labDefinition, resolveLabRow } from "./lab-definitions.ts";

// Expected values copied from the current Clips app's templates/clips/shared/labs.ts
// (CLIPS_LABS). The backend returns only enabled state per key, so the port must carry
// these names itself or the Labs pane renders raw keys.
const EXPECTED = [
  ["clips.video-editing", "Video editing", "Try the new video editor."],
  [
    "clips.meetings",
    "Meetings and transcription",
    "Try automatic meeting capture and transcription.",
  ],
  ["clips.wisprflow", "Voice dictation", "Show or hide voice dictation in Clips Desktop."],
  [
    "clips.resilient-recording",
    "Resilient recording",
    "Try faster recording uploads and improved recovery after interruptions.",
  ],
  [
    "clips.lookback-context",
    "Include earlier screen time",
    "Attach up to five minutes of screen time from before a recording as passive context.",
  ],
  ["clips.screenshots", "Screenshots", "Take screenshots."],
] as const;

describe("clips lab definitions", () => {
  it("carries the source's lab keys, names and descriptions in order", () => {
    expect(LAB_DEFINITIONS.map((lab) => [lab.key, lab.displayName, lab.description])).toEqual(
      EXPECTED.map(([key, displayName, description]) => [key, displayName, description]),
    );
  });

  it("resolves the six source labs and nothing else", () => {
    for (const [key, displayName, description] of EXPECTED) {
      expect(labDefinition(key)).toEqual({ key, displayName, description });
    }
    expect(labDefinition("clips.unknown")).toBeUndefined();
  });

  it("shows the source name for a server row that only carries the enabled state", () => {
    // This is the shape the workspaces backend returns: key + description + enabled, no
    // displayName. Before the port carried the definitions this rendered the raw key.
    expect(resolveLabRow({ key: "clips.video-editing", description: "" })).toEqual({
      displayName: "Video editing",
      description: "Try the new video editor.",
    });
    expect(resolveLabRow({ key: "clips.wisprflow", description: "" }).displayName).toBe(
      "Voice dictation",
    );
  });

  it("keeps the service's own label for a lab it does not define", () => {
    expect(
      resolveLabRow({ key: "clips.future", displayName: "Future lab", description: "Soon." }),
    ).toEqual({ displayName: "Future lab", description: "Soon." });
    expect(resolveLabRow({ key: "clips.future", description: "Soon." })).toEqual({
      displayName: "clips.future",
      description: "Soon.",
    });
  });
});
