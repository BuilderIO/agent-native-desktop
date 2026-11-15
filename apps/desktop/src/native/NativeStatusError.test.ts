import { expect, it } from "vite-plus/test";
import { voiceStatusError } from "./NativeStatusError.ts";

it("hides a meeting-note navigation failure from the voice status", () => {
  // QA #46: Settings > Native > Voice read "Local transcription failed:
  // ERR_FAILED (-2) loading https://labs.agent-native.com/meeting-notes-2/meeting/<id>".
  expect(
    voiceStatusError({
      source: "other",
      message:
        "ERR_FAILED (-2) loading 'https://labs.agent-native.com/meeting-notes-2/meeting/qa-note'",
    }),
  ).toBeUndefined();
});

it("returns a voice-sourced error", () => {
  expect(voiceStatusError({ source: "voice", message: "Local speech model download failed" })).toBe(
    "Local speech model download failed",
  );
});

it("returns nothing when there is no error", () => {
  expect(voiceStatusError(undefined)).toBeUndefined();
});
