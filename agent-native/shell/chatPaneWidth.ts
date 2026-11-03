export const CHAT_PANE_DEFAULT_WIDTH = 380;
export const CHAT_PANE_MIN_WIDTH = 320;
export const CHAT_PANE_MAX_WIDTH = 640;
export const APP_PANE_MIN_WIDTH = 420;

export function chatPaneWidthKey(windowName: string): string {
  // The desktop's single main window is unnamed; auxiliary windows can name
  // themselves without sharing its saved split.
  return `agent-native.chat-width:${windowName || "main"}`;
}

export function chatPaneWidth(saved: number | null, available: number): number {
  const maximum = Math.max(0, Math.min(CHAT_PANE_MAX_WIDTH, available - APP_PANE_MIN_WIDTH));
  const minimum = Math.min(CHAT_PANE_MIN_WIDTH, available / 2);
  const width = saved !== null && Number.isFinite(saved) ? saved : CHAT_PANE_DEFAULT_WIDTH;
  return Math.max(minimum, Math.min(width, Math.max(minimum, maximum)));
}
