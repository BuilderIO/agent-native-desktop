import { expect, it } from "vite-plus/test";

import { resolveSessionCookieAttributes } from "./sessionCookie.ts";

it("keeps a restrictive cookie for a same-site or non-browser caller", () => {
  expect(
    resolveSessionCookieAttributes({ origin: undefined, host: "127.0.0.1:3774" }).sameSite,
  ).toBe("lax");
  const sameSite = resolveSessionCookieAttributes({
    origin: "http://127.0.0.1:3774",
    host: "127.0.0.1:3774",
  });
  expect(sameSite.sameSite).toBe("lax");
  expect(sameSite.secure).toBe(false);
});

it("gives the cross-site desktop renderer a cookie the browser will actually store", () => {
  // The desktop renderer runs on the brand scheme and calls loopback, so it is cross-site: a Lax
  // cookie is dropped and the app stays unauthenticated ("Environment disconnected").
  for (const origin of [
    "agentnative-app://app",
    "t3code://app",
    "t3code-dev://app",
    "https://preview.example.test",
  ]) {
    const attributes = resolveSessionCookieAttributes({ origin, host: "127.0.0.1:3774" });
    expect(attributes.sameSite, origin).toBe("none");
    expect(attributes.secure, origin).toBe(true);
    expect(attributes.httpOnly).toBe(true);
    expect(attributes.path).toBe("/");
  }
});
