import { describe, expect, it } from "vite-plus/test";
import type { MacosPrivacyPane } from "./permission-status.ts";
import {
  panesWithoutScreen,
  screenAllowedButBlocked,
  screenAllowedButBlockedMessage,
} from "./permission-banner.ts";

const panes = ["screen", "microphone", "speech"] as MacosPrivacyPane[];

describe("screenAllowedButBlocked", () => {
  it("holds when a screen permission failure happens while macOS reports screen allowed", () => {
    expect(screenAllowedButBlocked(true, panes, true)).toBe(true);
  });

  it("does not hold when the permission read says denied or unknown", () => {
    expect(screenAllowedButBlocked(true, panes, false)).toBe(false);
    expect(screenAllowedButBlocked(true, panes, null)).toBe(false);
  });

  it("does not hold for a failure that never named the screen pane", () => {
    expect(screenAllowedButBlocked(true, ["microphone"], true)).toBe(false);
    expect(screenAllowedButBlocked(false, panes, true)).toBe(false);
  });
});

describe("panesWithoutScreen", () => {
  it("keeps the panes that can still be missing and drops Screen", () => {
    expect(panesWithoutScreen(panes)).toEqual(["microphone", "speech"]);
    expect(panesWithoutScreen(["screen"])).toEqual([]);
  });
});

describe("screenAllowedButBlockedMessage", () => {
  it("states the permission is allowed, names the relaunch macOS needs, and offers a retry", () => {
    expect(screenAllowedButBlockedMessage).toContain("already allowed");
    expect(screenAllowedButBlockedMessage).toContain("Quit and reopen Agent-Native");
    expect(screenAllowedButBlockedMessage).toContain("try again");
    expect(screenAllowedButBlockedMessage.toLowerCase()).not.toContain("allow agent-native in");
  });
});
