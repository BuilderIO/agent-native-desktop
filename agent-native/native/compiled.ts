import type { NativeManifest } from "./manifest.ts";
export const compiledNativeApps: readonly { id: string; name: string; manifest: NativeManifest }[] =
  [
    {
      id: "desktop",
      name: "Agent-Native",
      manifest: {
        uses: ["computer.observe@1", "computer.control@1", "chrome.pair", "clips.record@1"],
      },
    },
    {
      id: "voice",
      name: "Voice",
      manifest: {
        uses: ["capture.audio@1", "speech.transcribe@1", "dictation.insert@1", "hotkeys@1"],
        hotkeys: [{ id: "dictation-hold", default: "Fn", action: "native.dictation.hold" }],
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
        hotkeys: [
          {
            id: "calendar-open",
            default: "CommandOrControl+Alt+C",
            action: "native.calendar.open",
          },
        ],
      },
    },
  ];
