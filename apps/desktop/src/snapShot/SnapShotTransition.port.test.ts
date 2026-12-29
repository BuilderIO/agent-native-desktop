// Port acceptance for the capture transition, written before the port so it fails first on the property that changes.
// This package runs vitest, not node:test (a node:test file here reports "No test suite found"), so the assertions use the
// package's own runner.
import { describe, expect, it } from "vite-plus/test";
import { surfaceStyles } from "@agent-native/native/meeting-surface-styles";
import { transitionHtml } from "./SnapShotTransition.ts";

const source = { x: 100, y: 120, width: 320, height: 200 };
const overlay = { x: -50, y: 40, width: 1440, height: 900 };

describe("SnapShotTransition page", () => {
  it("embeds the shared surface stylesheet", () => {
    const html = transitionHtml(source, overlay, false);
    expect(html).toContain(surfaceStyles);
  });

  it("keeps its own contract: one card, snapshot, details and flash layers", () => {
    const html = transitionHtml(source, overlay, true);
    for (const id of [
      "card",
      "content",
      "snapshot",
      "details",
      "icon",
      "fallback",
      "app",
      "title",
      "border",
      "flash",
    ]) {
      expect(html.match(new RegExp(`id="${id}"`, "g"))?.length ?? 0).toBe(1);
    }
    // The card is positioned from the source rectangle relative to the overlay, which is the animation's whole geometry.
    const relativeSource = { ...source, x: source.x - overlay.x, y: source.y - overlay.y };
    expect(html).toContain(`const source = ${JSON.stringify(relativeSource)}`);
    expect(html).toContain("window.rebaseCaptureSource(source)");
  });
});
