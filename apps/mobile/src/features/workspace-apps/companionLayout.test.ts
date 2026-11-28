import { describe, expect, it } from "vite-plus/test";
import { getAppSurface, publishAppSurface, withdrawAppSurface } from "./appViewSurface";
import {
  companionLayout,
  deriveCompanionPresentationMode,
  isLandscapeSplitViewport,
} from "./companionLayout";

const viewport = { width: 951, height: 669, preferredWidth: 380, originX: 0, reservedRegions: [] };

describe("companion layout", () => {
  it("keys portrait-drawer vs landscape-split strictly off orientation (including Duo unfolded portrait)", () => {
    // Portrait viewports ALWAYS use the flick-up 85% Chat Drawer — including Duo unfolded portrait & iPad portrait.
    for (const [width, height] of [
      [393, 852], // iPhone portrait
      [466, 678], // Duo folded portrait
      [669, 951], // Duo unfolded portrait (height >= width!)
      [820, 1180], // iPad portrait (height >= width!)
      [800, 800], // Square (height >= width!)
      [678, 466], // Narrow landscape (< 720)
      [700, 500], // Narrow landscape (< 720)
    ]) {
      expect(isLandscapeSplitViewport({ width: width!, height: height! })).toBe(false);
      expect(deriveCompanionPresentationMode({ width: width!, height: height! })).toBe(
        "portrait-drawer",
      );
      expect(companionLayout({ ...viewport, width: width!, height: height! })).toBeNull();
    }

    // Wide landscape viewports use Chat-Left + App-Right split.
    for (const [width, height] of [
      [951, 669], // Duo unfolded landscape
      [1180, 820], // iPad landscape
      [720, 669], // Minimum wide landscape
    ]) {
      expect(isLandscapeSplitViewport({ width: width!, height: height! })).toBe(true);
      expect(deriveCompanionPresentationMode({ width: width!, height: height! })).toBe(
        "landscape-split",
      );
      expect(companionLayout({ ...viewport, width: width!, height: height! })).not.toBeNull();
    }
  });

  it("bounds a resized chat while keeping both panes usable as the window changes", () => {
    expect(companionLayout(viewport)).toMatchObject({
      chatWidth: 380,
      expandedChatWidth: 380,
      appLeft: 392,
      appWidth: 559,
      collapsed: false,
    });
    expect(companionLayout({ ...viewport, preferredWidth: 100 })).toMatchObject({ chatWidth: 320 });
    expect(companionLayout({ ...viewport, preferredWidth: 900 })).toMatchObject({
      chatWidth: 619,
      appWidth: 320,
    });
    expect(companionLayout({ ...viewport, width: 720, preferredWidth: 619 })).toMatchObject({
      chatWidth: 388,
      appWidth: 320,
    });
  });

  it("expands the live app to full width when the landscape chat sidebar is collapsed", () => {
    expect(companionLayout({ ...viewport, collapsed: true })).toEqual({
      chatWidth: 0,
      expandedChatWidth: 380,
      appLeft: 0,
      appWidth: 951,
      dividerWidth: 0,
      fixed: false,
      collapsed: true,
    });
  });

  it("keeps both panes on their side of a hinge, including an inset workspace and collapse", () => {
    const reservedRegions = [{ kind: "division", x: 470, y: 0, width: 20, height: 669 }] as const;
    expect(companionLayout({ ...viewport, reservedRegions, originX: 20, width: 911 })).toEqual({
      chatWidth: 450,
      expandedChatWidth: 450,
      appLeft: 470,
      appWidth: 441,
      dividerWidth: 20,
      fixed: true,
      collapsed: false,
    });
    expect(
      companionLayout({ ...viewport, reservedRegions, originX: 20, width: 911, collapsed: true }),
    ).toEqual({
      chatWidth: 0,
      expandedChatWidth: 450,
      appLeft: 0,
      appWidth: 911,
      dividerWidth: 0,
      fixed: true,
      collapsed: true,
    });
    expect(companionLayout({ ...viewport, reservedRegions, originX: 200 })).toBeNull();
    expect(
      companionLayout({ ...viewport, reservedRegions: [{ ...reservedRegions[0], height: 24 }] }),
    ).toMatchObject({ fixed: false });
  });

  it("ignores stale surface withdrawals when handing off between portrait drawer and landscape split", () => {
    const key = "agent-native\u0000handoff-test";
    const base = {
      key,
      baseUrl: "https://labs.example/mail",
      name: "Mail",
      interactive: true,
      latestReply: null,
      onBack: () => {},
      onReload: () => {},
      onChat: () => {},
    };
    const portraitSurface = { ...base, split: false, drawerMode: true };
    const landscapeSurface = { ...base, split: true, drawerMode: false, chatRight: 380 };

    publishAppSurface(portraitSurface);
    publishAppSurface(landscapeSurface);
    // Late portal unmount from portrait must NOT clear the active landscape split surface.
    withdrawAppSurface(portraitSurface);
    expect(getAppSurface()).toBe(landscapeSurface);
    // Active withdrawal clears cleanly.
    withdrawAppSurface(landscapeSurface);
    expect(getAppSurface()).toBeNull();
  });
});
