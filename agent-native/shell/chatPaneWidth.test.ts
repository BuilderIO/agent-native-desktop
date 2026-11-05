import { describe, expect, it } from "vite-plus/test";
import { chatPaneWidth, chatPaneWidthKey, CHAT_PANE_DEFAULT_WIDTH } from "./chatPaneWidth";

describe("chat pane width", () => {
  it("defaults to a compact chat and restores a valid saved width", () => {
    expect(CHAT_PANE_DEFAULT_WIDTH).toBe(380);
    expect(chatPaneWidth(null, 1200)).toBe(380);
    expect(chatPaneWidth(515, 1200)).toBe(515);
  });
  it("bounds both panes without losing the saved preference on a smaller window", () => {
    expect(chatPaneWidth(40, 1200)).toBe(320);
    expect(chatPaneWidth(1200, 1200)).toBe(640);
    expect(chatPaneWidth(640, 800)).toBe(380);
    expect(chatPaneWidth(640, 1200)).toBe(640);
    expect(chatPaneWidth(640, 500)).toBe(250);
  });
  it("rejects corrupt storage and scopes preferences to the window", () => {
    expect(chatPaneWidth(Number.NaN, 1200)).toBe(380);
    expect(chatPaneWidth(Number.POSITIVE_INFINITY, 1200)).toBe(380);
    expect(chatPaneWidthKey("main")).not.toBe(chatPaneWidthKey("second"));
  });
});
