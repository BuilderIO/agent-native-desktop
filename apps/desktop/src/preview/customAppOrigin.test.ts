import type { Cookie, Session } from "electron";
import { describe, expect, it, vi } from "vite-plus/test";
import { LABS_ORIGIN } from "@agent-native/shell/appProfile";
import {
  copyCustomAppCookies,
  customAppCookie,
  customAppNavigationAllowed,
  customAppOrigin,
  localAppRequestHeaders,
  localAppResponseHeaders,
  prepareCustomAppRequest,
} from "./customAppOrigin.ts";

const origin = "https://c-012345abcdef--agent-native-labs-workspace.netlify.app";
const cookie: Cookie = {
  name: "__Host-session",
  value: "secret",
  domain: ".agent-native.com",
  path: "/",
  secure: true,
  httpOnly: true,
  session: false,
  sameSite: "strict",
  expirationDate: 2_000_000_000,
};

describe("custom app origins", () => {
  it.each([
    [origin + "/mail-2", origin],
    [origin + ":443/tasks-2", origin],
    [origin.replace("https:", "http:"), null],
    [origin.replace("012345abcdef", "012345abcde"), null],
    [origin.replace("012345abcdef", "012345abcdeg"), null],
    [origin + ".evil.test/mail-2", null],
    [origin + ":8443/mail-2", null],
    [origin.replace("https://", "https://user:pass@"), null],
    ["https://labs.agent-native.com", null],
    ["not a URL", null],
  ])("validates %s", (url, expected) => {
    expect(customAppOrigin(url!)).toBe(expected);
  });

  it("keeps Labs allowed and limits custom navigation to Labs profiles", () => {
    expect(customAppNavigationAllowed(origin + "/mail-2", LABS_ORIGIN)).toBe(true);
    expect(customAppNavigationAllowed(LABS_ORIGIN + "/mail-2", LABS_ORIGIN)).toBe(true);
    expect(customAppNavigationAllowed(origin, "http://127.0.0.1:4173")).toBe(false);
    expect(customAppNavigationAllowed("https://example.com", LABS_ORIGIN)).toBe(false);
  });

  it("forwards the guest Labs session only to a registered labs preview without storing local cookies", async () => {
    const get = vi.fn().mockResolvedValue([cookie]);
    const set = vi.fn();
    const browserSession = { cookies: { get, set } } as unknown as Pick<Session, "cookies">;
    const headers = { Cookie: "other=identity", "x-agent-native-labs-session": "forged" };
    const url = "http://127.0.0.1:4321/mail-2/_agent-native/session";
    expect(await localAppRequestHeaders(browserSession, url, headers, async () => null)).toEqual(
      {},
    );
    expect(
      await localAppRequestHeaders(browserSession, url, headers, async () => "local-server"),
    ).toEqual({});
    expect(get).not.toHaveBeenCalled();
    expect(await localAppRequestHeaders(browserSession, url, headers, async () => "labs")).toEqual({
      "x-agent-native-labs-session": `${cookie.name}=${cookie.value}`,
    });
    expect(get).toHaveBeenCalledWith({ url: LABS_ORIGIN + "/mail-2/_agent-native/session" });
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    "/decks-2",
    "/decks-2/",
    "/decks-2/sign-in?c=return",
    "/decks-2/@vite/client",
    "/decks-2/__desktop_bootstrap.js",
    "/decks-2/app/routes/index.tsx?t=1",
    "/decks-2/icons/slides.svg",
    "/@vite/client",
  ])(
    "skips session and registry reads for the public shell and local assets at %s",
    async (path) => {
      const get = vi.fn().mockResolvedValue([cookie]);
      const mode = vi.fn().mockResolvedValue("labs");
      const session = { cookies: { get } } as unknown as Pick<Session, "cookies">;
      const headers = {
        Cookie: "other=identity",
        "X-Agent-Native-Labs-Session": "forged",
        Accept: "*/*",
      };
      expect(
        await localAppRequestHeaders(session, "http://127.0.0.1:4321" + path, headers, mode),
      ).toEqual({ Accept: "*/*" });
      expect(mode).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("keeps session handling for writes to the app root", async () => {
    const get = vi.fn().mockResolvedValue([cookie]);
    const session = { cookies: { get } } as unknown as Pick<Session, "cookies">;
    expect(
      await localAppRequestHeaders(
        session,
        "http://127.0.0.1:4321/decks-2",
        {},
        async () => "labs",
        "POST",
      ),
    ).toHaveProperty("x-agent-native-labs-session");
  });

  it("keeps authenticated attachment reads and skips empty session headers", async () => {
    const get = vi.fn().mockResolvedValueOnce([cookie]).mockResolvedValueOnce([]);
    const session = { cookies: { get } } as unknown as Pick<Session, "cookies">;
    const url = "http://127.0.0.1:4321/decks-2/api/files/slide.png";
    expect(await localAppRequestHeaders(session, url, {}, async () => "labs")).toHaveProperty(
      "x-agent-native-labs-session",
    );
    expect(await localAppRequestHeaders(session, url, {}, async () => "labs")).toEqual({});
  });

  it("stores only the Labs UI capability a registered labs preview forwards", async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    const browserSession = { cookies: { get: vi.fn(), set } } as unknown as Pick<
      Session,
      "cookies"
    >;
    const url = "http://127.0.0.1:4321/mail-2/_agent-native/ui-capability";
    const headers = {
      "Content-Type": ["application/json"],
      "x-agent-native-labs-set-cookie": [
        "agent-native-ui-capability=cap; Path=/mail-2/_agent-native/actions; Max-Age=600; HttpOnly; Secure; SameSite=Lax",
        "an_sid=forged; Path=/",
      ],
    };
    for (const mode of [null, "local-server"] as const) {
      expect(await localAppResponseHeaders(browserSession, url, headers, async () => mode)).toEqual(
        { "Content-Type": ["application/json"] },
      );
    }
    expect(set).not.toHaveBeenCalled();
    expect(await localAppResponseHeaders(browserSession, url, headers, async () => "labs")).toEqual(
      {
        "Content-Type": ["application/json"],
      },
    );
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({
      url: LABS_ORIGIN,
      name: "agent-native-ui-capability",
      value: "cap",
      path: "/mail-2/_agent-native/actions",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
  });

  it("loads a registered local preview of either mode in the Labs pane", async () => {
    const browserSession = { cookies: { get: vi.fn(), set: vi.fn() } } as unknown as Pick<
      Session,
      "cookies"
    >;
    const load = (mode: "labs" | "local-server" | null) =>
      new Promise<{ cancel: boolean }>((resolve) => {
        prepareCustomAppRequest(
          browserSession,
          LABS_ORIGIN,
          { resourceType: "mainFrame", url: "http://127.0.0.1:4321/mail-2" },
          resolve,
          async () => mode,
        );
      });
    expect(await load("labs")).toEqual({ cancel: false });
    expect(await load("local-server")).toEqual({ cancel: false });
    expect(await load(null)).toEqual({ cancel: true });
  });

  it("preserves cookie attributes while removing the source domain", () => {
    expect(customAppCookie(cookie, origin)).toEqual({
      url: origin,
      name: cookie.name,
      value: cookie.value,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "strict",
      expirationDate: cookie.expirationDate,
    });
    expect(customAppCookie({ ...cookie, session: true }, origin)).not.toHaveProperty(
      "expirationDate",
    );
    expect(() => customAppCookie(cookie, "https://example.com")).toThrow();
  });

  it("copies the latest session again on every load and waits before navigation", async () => {
    const get = vi.fn().mockResolvedValue([cookie]);
    const set = vi.fn().mockResolvedValue(undefined);
    const browserSession = { cookies: { get, set } } as unknown as Pick<Session, "cookies">;
    await copyCustomAppCookies(browserSession, origin + "/mail-2/inbox");
    get.mockResolvedValue([{ ...cookie, value: "refreshed" }]);
    const copied = await new Promise<{ cancel: boolean }>((resolve) => {
      expect(
        prepareCustomAppRequest(
          browserSession,
          LABS_ORIGIN,
          {
            resourceType: "mainFrame",
            url: origin + "/mail-2/inbox",
          },
          resolve,
        ),
      ).toBe(true);
    });
    expect(copied).toEqual({ cancel: false });
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ value: "refreshed" }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith({ url: LABS_ORIGIN + "/mail-2/inbox" });
    set.mockRejectedValue(new Error("Cookie store unavailable"));
    const failed = await new Promise<{ cancel: boolean }>((resolve) => {
      prepareCustomAppRequest(
        browserSession,
        LABS_ORIGIN,
        {
          resourceType: "mainFrame",
          url: origin,
        },
        resolve,
      );
    });
    expect(failed).toEqual({ cancel: true });
    expect(
      prepareCustomAppRequest(
        browserSession,
        "https://other.test",
        {
          resourceType: "mainFrame",
          url: origin,
        },
        vi.fn(),
      ),
    ).toBe(false);
  });
});
