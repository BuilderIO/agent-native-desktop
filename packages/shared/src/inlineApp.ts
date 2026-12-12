export type InlineAppColorScheme = "light" | "dark";

/** What an inline app posts to its parent window, with `height` in px, when its content changes size. */
export const INLINE_APP_HEIGHT_MESSAGE = "agent-native:inline-height";

/** What the host sends to an inline app to sync its resolved light/dark theme. */
export const INLINE_APP_THEME_MESSAGE = "agent-native-theme-update";

export interface InlineAppThemeUpdate {
  readonly type: typeof INLINE_APP_THEME_MESSAGE;
  readonly theme: InlineAppColorScheme;
  readonly isDark: boolean;
}

export function inlineAppThemeUpdate(theme: InlineAppColorScheme): InlineAppThemeUpdate {
  return {
    type: INLINE_APP_THEME_MESSAGE,
    theme,
    isDark: theme === "dark",
  };
}

export function isInlineAppThemeUpdate(data: unknown): data is InlineAppThemeUpdate {
  if (typeof data !== "object" || data === null) return false;
  if (!("type" in data) || data.type !== INLINE_APP_THEME_MESSAGE) return false;
  if (!("theme" in data) || (data.theme !== "light" && data.theme !== "dark")) return false;
  return "isDark" in data && data.isDark === (data.theme === "dark");
}

export function clampInlineAppHeight(height = 300): number {
  return Math.min(720, Math.max(80, Math.ceil(height)));
}

/** The clamped height in an inline app's message, or null for any other message. */
export function inlineAppHeightFromMessage(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  if (!("type" in data) || data.type !== INLINE_APP_HEIGHT_MESSAGE) return null;
  return "height" in data && typeof data.height === "number" && Number.isFinite(data.height)
    ? clampInlineAppHeight(data.height)
    : null;
}
