import { describe, expect, it } from "vite-plus/test";

import {
  buildClickToComponentInjectorScript,
  CLICK_TO_COMPONENT_SOURCE,
  clickToComponentToElementSelection,
  clickToComponentToPreviewAnnotation,
  isTrustedClickToComponentMessageEvent,
  parseClickToComponentMessage,
  resolveExpectedPreviewOrigin,
} from "./clickToComponentBridge";

describe("clickToComponentBridge", () => {
  it("parses v2 click-to-component postMessage payloads with component, file, line, and htmlPreview", () => {
    const parsed = parseClickToComponentMessage({
      source: CLICK_TO_COMPONENT_SOURCE,
      type: "component-detected",
      version: 2,
      payload: {
        framework: "react",
        component: "PricingCard",
        tagName: "button",
        file: "src/components/PricingCard.tsx",
        line: 42,
        column: 8,
        htmlPreview: '<button class="cta">\n  Upgrade\n</button>',
        stack: [{ name: "PricingCard", file: "src/components/PricingCard.tsx:42:8" }],
      },
    });

    expect(parsed).toEqual({
      framework: "react",
      component: "PricingCard",
      file: "src/components/PricingCard.tsx",
      line: 42,
      column: 8,
      tagName: "button",
      selector: null,
      pageUrl: null,
      pageTitle: null,
      htmlPreview: '<button class="cta">\n  Upgrade\n</button>',
      stack: [{ name: "PricingCard", file: "src/components/PricingCard.tsx:42:8" }],
    });
  });

  it("extracts file and line from stack entries when top-level file is omitted", () => {
    const parsed = parseClickToComponentMessage({
      source: CLICK_TO_COMPONENT_SOURCE,
      type: "component-detected",
      payload: {
        framework: "svelte",
        component: "HeaderNav",
        htmlPreview: "<header>Nav</header>",
        stack: [{ name: "HeaderNav", file: "src/lib/HeaderNav.svelte:19:4" }],
      },
    });
    expect(parsed?.file).toBe("src/lib/HeaderNav.svelte");
    expect(parsed?.line).toBe(19);
    expect(parsed?.column).toBe(4);
  });

  it("ignores unrelated postMessage envelopes", () => {
    expect(
      parseClickToComponentMessage({ source: "other", type: "component-detected" }),
    ).toBeNull();
    expect(
      parseClickToComponentMessage({ source: CLICK_TO_COMPONENT_SOURCE, type: "toggle-inspect" }),
    ).toBeNull();
    expect(parseClickToComponentMessage("not-an-object")).toBeNull();
  });

  it("converts a detected component into a composer PreviewAnnotationPayload", () => {
    const parsed = parseClickToComponentMessage({
      source: CLICK_TO_COMPONENT_SOURCE,
      type: "component-detected",
      payload: {
        framework: "react",
        component: "FleetBoardSettings",
        tagName: "form",
        file: "apps/web/src/components/settings/FleetBoardSettings.tsx",
        line: 112,
        column: 10,
        htmlPreview: "<form>Connect</form>",
      },
    });
    expect(parsed).not.toBeNull();

    const selection = clickToComponentToElementSelection(parsed!, "http://localhost:5173/settings");
    expect(selection?.componentName).toBe("FleetBoardSettings");
    expect(selection?.source).toEqual({
      functionName: "FleetBoardSettings",
      fileName: "apps/web/src/components/settings/FleetBoardSettings.tsx",
      lineNumber: 112,
      columnNumber: 10,
    });

    const annotation = clickToComponentToPreviewAnnotation(parsed!, {
      id: "ctc-1",
      pickedAt: "2026-11-23T12:00:00.000Z",
      fallbackPageUrl: "http://localhost:5173/settings",
    });
    expect(annotation).not.toBeNull();
    expect(annotation?.id).toBe("ctc-1");
    expect(annotation?.pageUrl).toBe("http://localhost:5173/settings");
    expect(annotation?.elements[0]?.element.componentName).toBe("FleetBoardSettings");
    expect(annotation?.elements[0]?.element.source?.fileName).toBe(
      "apps/web/src/components/settings/FleetBoardSettings.tsx",
    );
    expect(annotation?.elements[0]?.element.source?.lineNumber).toBe(112);
    expect(annotation?.elements[0]?.element.htmlPreview).toBe("<form>Connect</form>");
  });

  it("generates a syntactically valid self-contained click-to-component injector script with nonce and targetOrigin", () => {
    const script = buildClickToComponentInjectorScript({
      nonce: "preview-nonce-123",
      targetOrigin: "http://localhost:5173",
    });
    expect(script).toContain(CLICK_TO_COMPONENT_SOURCE);
    expect(script).toContain("component-detected");
    expect(script).toContain("toggle-inspect");
    expect(script).toContain('"preview-nonce-123"');
    expect(script).toContain('"http://localhost:5173"');
    expect(() => new Function(script)).not.toThrow();
  });

  it("validates event.source, event.origin, and per-preview nonce and fails closed without a bound sender", () => {
    const previewWindow = {} as MessageEventSource;
    const otherWindow = {} as MessageEventSource;
    const validData = {
      source: CLICK_TO_COMPONENT_SOURCE,
      type: "component-detected",
      nonce: "nonce-abc",
      payload: { component: "Button", htmlPreview: "<button>Go</button>" },
    };

    expect(resolveExpectedPreviewOrigin("http://localhost:4173/dashboard?tab=1")).toBe(
      "http://localhost:4173",
    );
    expect(resolveExpectedPreviewOrigin("about:blank")).toBeNull();
    expect(resolveExpectedPreviewOrigin("")).toBeNull();

    // Fail closed when neither expectedSource nor expectedNonce is active
    expect(
      isTrustedClickToComponentMessageEvent(
        { source: previewWindow, origin: "http://localhost:4173", data: validData },
        { getExpectedSource: () => null, expectedOrigin: "http://localhost:4173" },
      ),
    ).toBe(false);

    // Reject wrong event.source
    expect(
      isTrustedClickToComponentMessageEvent(
        { source: otherWindow, origin: "http://localhost:4173", data: validData },
        {
          expectedSource: previewWindow,
          expectedOrigin: "http://localhost:4173",
          expectedNonce: "nonce-abc",
        },
      ),
    ).toBe(false);

    // Reject wrong event.origin
    expect(
      isTrustedClickToComponentMessageEvent(
        { source: previewWindow, origin: "https://evil.example", data: validData },
        {
          expectedSource: previewWindow,
          expectedOrigin: "http://localhost:4173",
          expectedNonce: "nonce-abc",
        },
      ),
    ).toBe(false);

    // Reject missing or wrong nonce
    expect(
      isTrustedClickToComponentMessageEvent(
        {
          source: previewWindow,
          origin: "http://localhost:4173",
          data: { ...validData, nonce: "wrong" },
        },
        {
          expectedSource: previewWindow,
          expectedOrigin: "http://localhost:4173",
          expectedNonce: "nonce-abc",
        },
      ),
    ).toBe(false);

    // Accept when source, origin, and nonce all match
    expect(
      isTrustedClickToComponentMessageEvent(
        { source: previewWindow, origin: "http://localhost:4173", data: validData },
        {
          getExpectedSource: () => previewWindow,
          expectedOrigin: "http://localhost:4173",
          expectedNonce: "nonce-abc",
        },
      ),
    ).toBe(true);

    // A preview that was never given a nonce is trusted by its bound frame and origin alone.
    const { nonce: _nonce, ...withoutNonce } = validData;
    expect(
      isTrustedClickToComponentMessageEvent(
        { source: previewWindow, origin: "http://localhost:4173", data: withoutNonce },
        { getExpectedSource: () => previewWindow, expectedOrigin: "http://localhost:4173" },
      ),
    ).toBe(true);
  });
});
