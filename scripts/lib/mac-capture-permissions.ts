// The local Electron launcher and the packaged app host the same capture features.
export const macCapturePermissions = {
  NSScreenCaptureUsageDescription:
    "Agent-Native captures your screen when you take a window snapshot, start a screen recording, or let an agent use your computer.",
  NSAudioCaptureUsageDescription:
    "Agent-Native records system audio when you include it in a screen or meeting recording.",
  NSMicrophoneUsageDescription:
    "Agent-Native uses your microphone for dictation and when you include it in a meeting or screen recording.",
} as const;
