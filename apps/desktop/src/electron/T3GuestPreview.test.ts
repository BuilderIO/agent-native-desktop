import { expect, it } from "vite-plus/test";
import {
  isValidTabKey,
  sanitizePickedElement,
  sanitizePreviewPageUrl,
  T3_GUEST_PREVIEW_CAPABILITY,
  validatePreviewUrl,
} from "./T3GuestPreviewContract.ts";

it("exports the agreed guest-preview-picker-v1 capability identifier", () => {
  expect(T3_GUEST_PREVIEW_CAPABILITY).toBe("guest-preview-picker-v1");
});

it("validates only credential-free http/https URLs and rejects the guest own origin", () => {
  expect(validatePreviewUrl("http://127.0.0.1:5173/app", "http://127.0.0.1:4123")).toBe(
    "http://127.0.0.1:5173/app",
  );
  expect(validatePreviewUrl("https://example.com/pricing?plan=pro", "http://127.0.0.1:4123")).toBe(
    "https://example.com/pricing?plan=pro",
  );
  expect(validatePreviewUrl("http://127.0.0.1:4123/pair", "http://127.0.0.1:4123")).toBeNull();
  expect(validatePreviewUrl("https://user:pass@example.com/")).toBeNull();
  expect(validatePreviewUrl("file:///etc/passwd")).toBeNull();
  expect(validatePreviewUrl("javascript:alert(1)")).toBeNull();
  expect(validatePreviewUrl("data:text/html,<h1>x</h1>")).toBeNull();
  expect(validatePreviewUrl("t3code://app/")).toBeNull();
});

it("sanitizes page URLs by removing hashes, credentials, and sensitive query params", () => {
  const sanitized = sanitizePreviewPageUrl(
    "https://app.example.com/dashboard?tab=billing&token=secret-123&api_key=xyz&state=abc&page=2#access_token=jwt123",
  );
  expect(sanitized).toBe("https://app.example.com/dashboard?tab=billing&page=2");
  expect(sanitized).not.toContain("secret-123");
  expect(sanitized).not.toContain("access_token");
});

it("sanitizes picked elements, strips form contents/secrets, and never fabricates source locations", () => {
  // 1. Form input must NEVER leak textSnippet
  const inputPicked = sanitizePickedElement(
    {
      tagName: "INPUT",
      role: "textbox",
      accessibleName: "API Token",
      textSnippet: "sk_live_supersecretvalue1234567890",
      selector: "#api-token",
      componentName: "SettingsForm",
      source: {
        fileName: "http://localhost:5173/src/components/SettingsForm.tsx?t=1700",
        lineNumber: 42,
        columnNumber: 7,
        functionName: "SettingsForm",
      },
      rect: { x: 10.4, y: 20.6, width: 240.2, height: 36.1 },
    },
    "http://localhost:5173/settings?token=abc&section=keys#frag",
    "Settings",
    () => "2026-12-14T00:00:00.000Z",
  );
  expect(inputPicked).toEqual({
    pageUrl: "http://localhost:5173/settings?section=keys",
    pageTitle: "Settings",
    tagName: "input",
    role: "textbox",
    accessibleName: "API Token",
    textSnippet: null,
    selector: "#api-token",
    componentName: "SettingsForm",
    source: {
      componentName: null,
      functionName: "SettingsForm",
      fileName: "src/components/SettingsForm.tsx",
      lineNumber: 42,
      columnNumber: 7,
    },
    crossOriginFrame: false,
    frameOrigin: null,
    rect: { x: 10, y: 21, width: 240, height: 36 },
    pickedAt: "2026-12-14T00:00:00.000Z",
  });

  // 2. Ordinary page with untrustworthy / missing source drops source cleanly (never fabricates)
  const ordinary = sanitizePickedElement(
    {
      tagName: "button",
      role: "button",
      accessibleName: "Upgrade plan",
      textSnippet: "Upgrade plan Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      selector: "main > button:nth-of-type(2)",
      componentName: "Anonymous",
      source: {
        fileName: "https://cdn.example.com/assets/chunk-abc123.js",
        lineNumber: 1,
        columnNumber: 2048,
      },
      rect: { x: 40, y: 80, width: 120, height: 32 },
    },
    "https://example.com/pricing",
    "Pricing",
    () => "2026-12-14T00:00:00.000Z",
  );
  expect(ordinary?.source).toBeNull();
  expect(ordinary?.componentName).toBeNull();
  expect(ordinary?.textSnippet).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  expect(ordinary?.textSnippet).toContain("[redacted]");

  // 3. Cross-origin iframe omits text/source and preserves safe origin only
  const xorigin = sanitizePickedElement(
    {
      tagName: "iframe",
      role: null,
      accessibleName: null,
      textSnippet: "should-be-dropped",
      selector: "#checkout-frame",
      crossOriginFrame: true,
      frameOrigin: "https://pay.thirdparty.example/embed?secret=1",
      source: { fileName: "src/Checkout.tsx", lineNumber: 10 },
      rect: { x: 0, y: 0, width: 400, height: 300 },
    },
    "https://shop.example.com/cart",
    "Cart",
    () => "2026-12-14T00:00:00.000Z",
  );
  expect(xorigin?.crossOriginFrame).toBe(true);
  expect(xorigin?.frameOrigin).toBe("https://pay.thirdparty.example");
  expect(xorigin?.textSnippet).toBeNull();
  expect(xorigin?.source).toBeNull();
  expect(xorigin?.componentName).toBeNull();
});

it("validates bounded tab keys", () => {
  expect(isValidTabKey("env-1:thread-1/tab-1")).toBe(true);
  expect(isValidTabKey("")).toBe(false);
  expect(isValidTabKey("bad key with spaces")).toBe(false);
});
