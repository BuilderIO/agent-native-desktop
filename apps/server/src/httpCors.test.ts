import { expect, it } from "vite-plus/test";
import { DESKTOP_RENDERER_ORIGINS, resolveBrowserApiCorsOptions } from "./httpCors.ts";

/**
 * QA-zero first-hour blocker: a packaged desktop build runs its renderer on an app scheme, so every
 * request to its local environment is cross-origin and cookie-credentialed. If the renderer's real
 * origin is missing from this allowlist the browser rejects the response and the app renders
 * "Environment disconnected" forever - no threads, no Connect AI, no Open in Finder/VS Code.
 */
it("allows the packaged and proof renderer origins", () => {
  expect(DESKTOP_RENDERER_ORIGINS).toContain("agentnative-app://app");
  expect(DESKTOP_RENDERER_ORIGINS).toContain("t3code://app");
  expect(DESKTOP_RENDERER_ORIGINS).toContain("t3code-dev://app");
});

it("has no duplicates and no wildcard entries", () => {
  expect(new Set(DESKTOP_RENDERER_ORIGINS).size).toBe(DESKTOP_RENDERER_ORIGINS.length);
  expect(DESKTOP_RENDERER_ORIGINS.some((origin) => origin.includes("*"))).toBe(false);
});

it("gives a packaged build explicit origins with credentials, never a wildcard", () => {
  // Packaged desktop has no dev origin; it must still send an allowlist the browser will accept for a
  // credentialed (cookie) request from the app scheme.
  const options = resolveBrowserApiCorsOptions({ devOrigin: undefined, devAllowedOrigins: [] });
  expect(options.credentials).toBe(true);
  expect(options.allowedOrigins).toContain("agentnative-app://app");
  expect(options.allowedOrigins).not.toContain("*");
});

it("keeps the dev origin and configured origins, without duplicates", () => {
  const options = resolveBrowserApiCorsOptions({
    devOrigin: "http://localhost:5173",
    devAllowedOrigins: ["https://preview.example.test", "agentnative-app://app"],
  });
  expect(options.allowedOrigins).toContain("http://localhost:5173");
  expect(options.allowedOrigins).toContain("https://preview.example.test");
  expect(new Set(options.allowedOrigins).size).toBe(options.allowedOrigins.length);
});
