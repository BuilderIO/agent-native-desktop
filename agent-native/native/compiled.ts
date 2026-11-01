import type { NativeManifest } from "./manifest.ts";
export const compiledNativeApps: readonly { id: string; name: string; manifest: NativeManifest }[] =
  [
    {
      id: "voice",
      name: "Voice",
      manifest: {
        uses: ["capture.audio@1", "speech.transcribe@1", "dictation.insert@1", "hotkeys@1"],
      },
    },
    {
      id: "meeting-notes",
      name: "Meeting Notes",
      manifest: {
        uses: ["capture.audio@1", "capture.screen@1", "speech.transcribe@1", "meetings.detect@1"],
      },
    },
    {
      id: "calendar",
      name: "Calendar",
      manifest: {
        uses: ["calendar.read@1", "menubar@1", "hotkeys@1", "notifications@1", "background@1"],
      },
    },
  ];
