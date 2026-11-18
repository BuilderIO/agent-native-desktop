import type { ReservedRegion } from "../../lib/reserved-regions";

export const COMPANION_CHAT_MIN_WIDTH = 320;
const APP_MIN_WIDTH = 320;
const DIVIDER_WIDTH = 12;

export function companionLayout(input: {
  readonly width: number;
  readonly height: number;
  readonly preferredWidth: number;
  readonly originX: number;
  readonly reservedRegions: ReadonlyArray<ReservedRegion>;
}) {
  const { width, height } = input;
  if (width < 720 || width <= height) return null;
  const hinge = input.reservedRegions.find(
    (region) => region.kind === "division" && region.height >= height / 2,
  );
  if (hinge) {
    const chatWidth = hinge.x - input.originX;
    const appLeft = chatWidth + hinge.width;
    if (chatWidth < COMPANION_CHAT_MIN_WIDTH || width - appLeft < APP_MIN_WIDTH) return null;
    return {
      chatWidth,
      appLeft,
      appWidth: width - appLeft,
      dividerWidth: hinge.width,
      fixed: true,
    };
  }
  const chatWidth = Math.max(
    COMPANION_CHAT_MIN_WIDTH,
    Math.min(input.preferredWidth, width - APP_MIN_WIDTH - DIVIDER_WIDTH),
  );
  const appLeft = chatWidth + DIVIDER_WIDTH;
  return {
    chatWidth,
    appLeft,
    appWidth: width - appLeft,
    dividerWidth: DIVIDER_WIDTH,
    fixed: false,
  };
}
