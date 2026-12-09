import { describe, expect, it } from "vite-plus/test";

import type { NativeLayoutMetrics } from "../../lib/reserved-regions";
import {
  DUO_PORTRAIT_MIN_CORNER_WIDTH,
  buildDuoCornerInsetScript,
  deriveDuoCornerWidth,
  isDuoPortraitViewport,
} from "./duoCornerInset";

const unfoldedDuoPortrait: NativeLayoutMetrics = {
  width: 669,
  height: 951,
  hasHinge: true,
  horizontalSizeClass: "regular",
  verticalBarEdge: "none",
  safeArea: { top: 82, bottom: 34, left: 0, right: 0 },
  reservedRegions: [{ kind: "occlusion", x: 535, y: 0, width: 134, height: 82 }],
};

const foldedDuoPortrait: NativeLayoutMetrics = {
  width: 466,
  height: 678,
  hasHinge: true,
  horizontalSizeClass: "compact",
  verticalBarEdge: "none",
  safeArea: { top: 82, bottom: 34, left: 0, right: 0 },
  reservedRegions: [
    { kind: "occlusion", x: 399.67, y: 29.33, width: 37, height: 37 },
    { kind: "occlusion", x: 266, y: 0, width: 200, height: 82 },
  ],
};

const duoLandscape: NativeLayoutMetrics = {
  width: 960,
  height: 560,
  hasHinge: true,
  horizontalSizeClass: "regular",
  verticalBarEdge: "right",
  safeArea: { top: 0, bottom: 20, left: 8, right: 72 },
  reservedRegions: [],
};

describe("deriveDuoCornerWidth", () => {
  it("applies at least the minimum HUD clearance on unfolded Duo portrait when native occlusion is tighter", () => {
    expect(
      deriveDuoCornerWidth({
        deviceType: "duo-unfolded",
        nativeMetrics: unfoldedDuoPortrait,
        width: 669,
        height: 951,
        split: false,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(DUO_PORTRAIT_MIN_CORNER_WIDTH);
  });

  it("preserves the wider native occlusion on folded Duo portrait", () => {
    expect(
      deriveDuoCornerWidth({
        deviceType: "duo-folded",
        nativeMetrics: foldedDuoPortrait,
        width: 466,
        height: 678,
        split: false,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(200);
  });

  it("returns 0 in Duo landscape or split mode even if a top band metric is present", () => {
    expect(
      deriveDuoCornerWidth({
        deviceType: "duo-unfolded",
        nativeMetrics: duoLandscape,
        width: 960,
        height: 560,
        split: true,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(0);

    expect(
      deriveDuoCornerWidth({
        deviceType: "duo-unfolded",
        nativeMetrics: unfoldedDuoPortrait,
        width: 951,
        height: 669,
        split: false,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(0);
  });

  it("returns 0 on non-Duo devices and for apps without supportsDuoEdgeToEdge", () => {
    expect(
      deriveDuoCornerWidth({
        deviceType: "phone",
        nativeMetrics: unfoldedDuoPortrait,
        width: 393,
        height: 852,
        split: false,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(0);

    expect(
      deriveDuoCornerWidth({
        deviceType: "pad",
        nativeMetrics: unfoldedDuoPortrait,
        width: 820,
        height: 1180,
        split: false,
        supportsDuoEdgeToEdge: true,
      }),
    ).toBe(0);

    expect(
      deriveDuoCornerWidth({
        deviceType: "duo-unfolded",
        nativeMetrics: unfoldedDuoPortrait,
        width: 669,
        height: 951,
        split: false,
        supportsDuoEdgeToEdge: false,
      }),
    ).toBe(0);
  });

  it("identifies Duo portrait viewports accurately", () => {
    expect(
      isDuoPortraitViewport({ deviceType: "duo-unfolded", width: 669, height: 951, split: false }),
    ).toBe(true);
    expect(
      isDuoPortraitViewport({ deviceType: "duo-folded", width: 466, height: 678, split: false }),
    ).toBe(true);
    expect(
      isDuoPortraitViewport({ deviceType: "duo-unfolded", width: 951, height: 669, split: false }),
    ).toBe(false);
    expect(
      isDuoPortraitViewport({ deviceType: "duo-unfolded", width: 669, height: 951, split: true }),
    ).toBe(false);
    expect(
      isDuoPortraitViewport({ deviceType: "phone", width: 393, height: 852, split: false }),
    ).toBe(false);
  });
});

describe("buildDuoCornerInsetScript", () => {
  const runInStubDocument = (script: string) => {
    const props = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const doc = {
      documentElement: {
        style: {
          setProperty: (name: string, value: string) => {
            props.set(name, value);
          },
        },
        dataset,
      },
    };
    new Function("document", script)(doc);
    return { props, dataset };
  };

  it("sets --agent-native-duo-corner-width and data-ios-duo-portrait=true in Duo portrait", () => {
    const { props, dataset } = runInStubDocument(buildDuoCornerInsetScript(148));
    expect(props.get("--agent-native-duo-corner-width")).toBe("148px");
    expect(dataset.iosDuoPortrait).toBe("true");
  });

  it("resets --agent-native-duo-corner-width to 0px and data-ios-duo-portrait=false in landscape or non-Duo", () => {
    const { props, dataset } = runInStubDocument(buildDuoCornerInsetScript(0));
    expect(props.get("--agent-native-duo-corner-width")).toBe("0px");
    expect(dataset.iosDuoPortrait).toBe("false");
  });
});
