/// <reference lib="esnext.disposable" />
import { describe, expect, it, vi } from "vite-plus/test";
import { TURN_GRANT_MINT, mintWorkspaceAppTurnGrant } from "./workspaceAppTurnGrant";

const baseUrl = "https://apps.example/calendar-2";
const protocol = { ...TURN_GRANT_MINT, body: TURN_GRANT_MINT.body() };
function guestGlobals(fetch: typeof globalThis.fetch, href = `${baseUrl}/week`, window = {}) {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ fetch, location: { href }, window })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return {
    [Symbol.dispose]() {
      for (const [key, value] of previous) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

describe("guest turn grant mint", () => {
  it.each([{ grantId: "opaque" }, { result: { grantId: "opaque" } }])(
    "uses one cookie-only same-origin POST and returns only the id (%j)",
    async (body) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ ...body, private: "ignored" }),
      );
      using _guest = guestGlobals(fetch);
      const serialized = new Function(
        `return (${mintWorkspaceAppTurnGrant.toString()})`,
      )() as typeof mintWorkspaceAppTurnGrant;
      expect(await serialized(baseUrl, protocol)).toEqual({ grantId: "opaque" });
      expect(fetch).toHaveBeenCalledTimes(2);
      const [capabilityUrl, capabilityInit] = fetch.mock.calls[0]!;
      expect(capabilityUrl).toBe(`${baseUrl}/_agent-native/ui-capability`);
      expect(capabilityInit).toMatchObject({
        credentials: "include",
        mode: "same-origin",
        redirect: "error",
      });
      expect(capabilityInit?.method).toBeUndefined();
      expect(capabilityInit?.headers).toBeUndefined();
      const [url, init] = fetch.mock.calls[1]!;
      expect(url).toBe(`${baseUrl}/_agent-native/actions/mint-turn-grant?frontend=1`);
      expect(init).toMatchObject({
        method: "POST",
        credentials: "include",
        mode: "same-origin",
        redirect: "error",
        body: "{}",
      });
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("x-agent-native-frontend")).toBe("1");
    },
  );

  it.each([
    [401, { grantId: "ignored" }, { code: "sign_in_required" }],
    [403, { grantId: "ignored" }, { code: "mint_refused", httpStatus: 403 }],
    [404, {}, { code: "mint_refused", httpStatus: 404 }],
    [500, {}, { code: "mint_refused", httpStatus: 500 }],
    [200, {}, { code: "mint_refused", httpStatus: 200 }],
    [200, { grantId: " " }, { code: "mint_refused", httpStatus: 200 }],
    [200, { grantId: "bad\r\nheader" }, { code: "mint_refused", httpStatus: 200 }],
    ...[
      "☃",
      "a\u0000b",
      "a b",
      "a\tb",
      "\x7f",
      "x".repeat(513),
      " padded ",
      "a\n",
      "a\r",
      "a\r\n",
    ].map((grantId) => [200, { grantId }, { code: "mint_refused", httpStatus: 200 }] as const),
  ] as const)("rejects refused or malformed responses (%s, %j)", async (status, body, expected) => {
    using _guest = guestGlobals(async () => Response.json(body, { status }));
    expect(await mintWorkspaceAppTurnGrant(baseUrl, protocol)).toEqual(expected);
  });

  it.each([
    [401, { code: "sign_in_required" }],
    [403, { code: "mint_refused", httpStatus: 403 }],
  ] as const)("does not mint when the UI capability is refused (%s)", async (status, expected) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}, { status }));
    using _guest = guestGlobals(fetch);
    expect(await mintWorkspaceAppTurnGrant(baseUrl, protocol)).toEqual(expected);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not fetch from another app mount, origin, sign-in page, or embedded bearer session", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const href of [
      "https://other.example/calendar-2",
      "https://apps.example/mail-2",
      "https://apps.example/login",
    ]) {
      using _guest = guestGlobals(fetch, href);
      expect(await mintWorkspaceAppTurnGrant(baseUrl, protocol)).toEqual({
        code: "sign_in_required",
      });
    }
    using _guest = guestGlobals(fetch, baseUrl, {
      __AGENT_NATIVE_EXTERNAL_EMBED: { token: "bearer" },
    });
    expect(await mintWorkspaceAppTurnGrant(baseUrl, protocol)).toEqual({
      code: "sign_in_required",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not expose network or JSON failure details", async () => {
    using _guest = guestGlobals(async () => {
      throw new Error("private details");
    });
    expect(await mintWorkspaceAppTurnGrant(baseUrl, protocol)).toEqual({ code: "mint_refused" });
  });
});
