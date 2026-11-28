import type { ReservedRegion } from "../../lib/reserved-regions";

export const COMPANION_CHAT_MIN_WIDTH = 320;
export const LANDSCAPE_SPLIT_MIN_WIDTH = 720;
const APP_MIN_WIDTH = 320;
const DIVIDER_WIDTH = 12;

export type CompanionPresentationMode = "portrait-drawer" | "landscape-split";

/**
 * Orientation-keyed presentation rule:
 * - ANY portrait viewport (`height >= width`), including Duo unfolded portrait & iPad portrait,
 *   uses the live full-screen app + flick-up 85% Chat Drawer.
 * - Landscape viewports (`width > height`) wide enough for both panes use the Chat-Left + App-Right split.
 */
export function isLandscapeSplitViewport(input: {
  readonly width: number;
  readonly height: number;
}): boolean {
  return input.width > input.height && input.width >= LANDSCAPE_SPLIT_MIN_WIDTH;
}

export function deriveCompanionPresentationMode(input: {
  readonly width: number;
  readonly height: number;
}): CompanionPresentationMode {
  return isLandscapeSplitViewport(input) ? "landscape-split" : "portrait-drawer";
}

export interface CompanionSplitLayout {
  readonly chatWidth: number;
  readonly expandedChatWidth: number;
  readonly appLeft: number;
  readonly appWidth: number;
  readonly dividerWidth: number;
  readonly fixed: boolean;
  readonly collapsed: boolean;
}

export function companionLayout(input: {
  readonly width: number;
  readonly height: number;
  readonly preferredWidth: number;
  readonly originX: number;
  readonly reservedRegions: ReadonlyArray<ReservedRegion>;
  readonly collapsed?: boolean;
}): CompanionSplitLayout | null {
  const { width, height } = input;
  if (!isLandscapeSplitViewport({ width, height })) return null;
  const collapsed = input.collapsed === true;
  const hinge = input.reservedRegions.find(
    (region) => region.kind === "division" && region.height >= height / 2,
  );
  if (hinge) {
    const expandedChatWidth = hinge.x - input.originX;
    const expandedAppLeft = expandedChatWidth + hinge.width;
    if (expandedChatWidth < COMPANION_CHAT_MIN_WIDTH || width - expandedAppLeft < APP_MIN_WIDTH)
      return null;
    if (collapsed) {
      return {
        chatWidth: 0,
        expandedChatWidth,
        appLeft: 0,
        appWidth: width,
        dividerWidth: 0,
        fixed: true,
        collapsed: true,
      };
    }
    return {
      chatWidth: expandedChatWidth,
      expandedChatWidth,
      appLeft: expandedAppLeft,
      appWidth: width - expandedAppLeft,
      dividerWidth: hinge.width,
      fixed: true,
      collapsed: false,
    };
  }
  const expandedChatWidth = Math.max(
    COMPANION_CHAT_MIN_WIDTH,
    Math.min(input.preferredWidth, width - APP_MIN_WIDTH - DIVIDER_WIDTH),
  );
  if (collapsed) {
    return {
      chatWidth: 0,
      expandedChatWidth,
      appLeft: 0,
      appWidth: width,
      dividerWidth: 0,
      fixed: false,
      collapsed: true,
    };
  }
  const appLeft = expandedChatWidth + DIVIDER_WIDTH;
  return {
    chatWidth: expandedChatWidth,
    expandedChatWidth,
    appLeft,
    appWidth: width - appLeft,
    dividerWidth: DIVIDER_WIDTH,
    fixed: false,
    collapsed: false,
  };
}
