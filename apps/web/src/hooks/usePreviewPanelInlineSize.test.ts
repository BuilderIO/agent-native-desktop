import { describe, expect, it } from "vite-plus/test";

import {
  getPreviewPanelMaxWidth,
  resolvePreviewPanelMinWidth,
  SIBLING_COLUMN_MIN_WIDTH,
} from "./usePreviewPanelInlineSize";

describe("chat and app pane sizing", () => {
  it("keeps at least 320px for the chat when clamping the app pane", () => {
    const rowWidth = 1_000;
    expect(SIBLING_COLUMN_MIN_WIDTH).toBe(320);
    expect(getPreviewPanelMaxWidth(rowWidth, rowWidth)).toBe(rowWidth - 320);
  });

  it("reduces the app pane minimum on narrow rows rather than squeezing the chat", () => {
    const rowWidth = 600;
    const panelWidth = resolvePreviewPanelMinWidth(rowWidth);
    expect(panelWidth).toBe(280);
    expect(rowWidth - panelWidth).toBeGreaterThanOrEqual(SIBLING_COLUMN_MIN_WIDTH);
  });
});
