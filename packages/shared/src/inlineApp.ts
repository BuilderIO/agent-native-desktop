/** What an inline app posts to its parent window, with `height` in px, when its content changes size. */
export const INLINE_APP_HEIGHT_MESSAGE = "agent-native:inline-height";

export function clampInlineAppHeight(height = 300): number {
  return Math.min(720, Math.max(160, Math.ceil(height)));
}

/** The clamped height in an inline app's message, or null for any other message. */
export function inlineAppHeightFromMessage(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  if (!("type" in data) || data.type !== INLINE_APP_HEIGHT_MESSAGE) return null;
  return "height" in data && typeof data.height === "number" && Number.isFinite(data.height)
    ? clampInlineAppHeight(data.height)
    : null;
}
