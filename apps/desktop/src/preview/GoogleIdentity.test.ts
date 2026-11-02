import type { Cookie, CookiesSetDetails, Session } from "electron";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ session: { fromPartition: vi.fn() } }));

import { copyGoogleCookies, googleCookieDetails } from "./GoogleIdentity.ts";

const domainCookie: Cookie = {
  name: "SID",
  value: "synthetic",
  domain: ".google.com",
  hostOnly: false,
  path: "/",
  secure: true,
  httpOnly: true,
  session: false,
  expirationDate: 2_000_000_000,
  sameSite: "no_restriction",
};

const fakeSession = (cookies: Cookie[], set: (details: CookiesSetDetails) => Promise<void>) =>
  ({ cookies: { get: async () => cookies, set } }) as unknown as Session;

describe("Google identity", () => {
  it("keeps a domain cookie on the domain", () => {
    expect(googleCookieDetails(domainCookie)).toMatchObject({
      url: "https://google.com/",
      domain: ".google.com",
      secure: true,
      httpOnly: true,
    });
  });

  it("omits the domain for a host-only cookie, as __Host- cookies require", () => {
    const details = googleCookieDetails({
      ...domainCookie,
      name: "__Host-GAPS",
      domain: "accounts.google.com",
      hostOnly: true,
    });
    expect(details.url).toBe("https://accounts.google.com/");
    expect(details).not.toHaveProperty("domain");
  });

  it("reports cookies that did not copy", async () => {
    const from = fakeSession([domainCookie, domainCookie], async () => {});
    const to = fakeSession([], async (details) => {
      if (details.name === "SID") throw new Error("rejected");
    });
    await expect(copyGoogleCookies(from, to)).rejects.toThrow("2 of 2");
  });
});
