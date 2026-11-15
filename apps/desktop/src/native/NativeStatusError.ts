/**
 * The native error line is shared by every subsystem and shown in the tray.
 * Only `voice`-sourced errors belong to the voice status.
 */
export type NativeErrorSource = "voice" | "other";
export type NativeStatusError = { source: NativeErrorSource; message: string };

/**
 * QA #46: a failed meeting-note navigation surfaced on Settings > Native > Voice
 * as "Local transcription failed: ERR_FAILED (-2) loading .../meeting/<id>".
 * Voice status must only ever show a voice-sourced error.
 */
export function voiceStatusError(error: NativeStatusError | undefined): string | undefined {
  return error?.source === "voice" ? error.message : undefined;
}
