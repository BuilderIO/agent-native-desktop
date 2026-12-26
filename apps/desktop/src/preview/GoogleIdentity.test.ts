import * as CustomAppLocalSession from "./CustomAppLocalSession.ts";
import { LABS_ORIGIN, encodeAppProfileId } from "@agent-native/shell/appProfile";
import type { Cookie, CookiesSetDetails, Session } from "electron";
import { describe, expect, it, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { session } from "electron";
import { CRM_ORIGIN, registerAppNavigationReporter } from "@agent-native/shell/authPolicy";

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.0.0",
    userAgentFallback: "",
    on: () => {},
    removeListener: () => {},
    getPreferredSystemLanguages: () => [],
  },
  BrowserWindow: {},
  session: {
    defaultSession: { getUserAgent: () => "Mozilla/5.0 Electron/44.0.0", setUserAgent: vi.fn() },
    fromPartition: vi.fn(),
  },
}));

import { copyGoogleCookies, googleCookieDetails } from "./GoogleIdentity.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";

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

function navigationFixture(origin: string) {
  const dialog = Layer.succeed(ElectronDialog.ElectronDialog, {
    pickFolder: () => Effect.die("unused"),
    pickFiles: () => Effect.die("unused"),
    showMessageBox: () => Effect.die("unused"),
    showSaveDialog: () => Effect.succeedNone,
    showMessageBoxSync: () => Effect.succeed(0),
    showErrorBox: () => Effect.void,
  });
  return Effect.gen(function* () {
    let handler: (
      request: Electron.OnBeforeRequestListenerDetails,
      callback: (response: Electron.CallbackResponse) => void,
    ) => void = () => {
      throw new Error("Request handler was not installed");
    };
    const sharedCookies: Cookie[] = [];
    const appCookies: Cookie[] = [];
    const put = (cookies: Cookie[], details: CookiesSetDetails) => {
      const index = cookies.findIndex((cookie) => cookie.name === details.name);
      const value = { ...domainCookie, ...details } as Cookie;
      if (index < 0) cookies.push(value);
      else cookies[index] = value;
    };
    const shared = fakeSession(sharedCookies, async (details) => put(sharedCookies, details));
    const app = {
      cookies: {
        get: vi.fn(async () => appCookies),
        set: vi.fn(async (details: CookiesSetDetails) => put(appCookies, details)),
      },
      webRequest: {
        onBeforeRequest: (listener: typeof handler) => {
          handler = listener;
        },
        onBeforeSendHeaders: vi.fn(),
        onHeadersReceived: vi.fn(),
      },
      storagePath: null,
      getUserAgent: () => "Mozilla/5.0 Electron/44.0.0",
      setUserAgent: vi.fn(),
      availableSpellCheckerLanguages: [],
      getSpellCheckerLanguages: () => [],
      setSpellCheckerLanguages: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
    } as unknown as Session;
    vi.mocked(session.fromPartition).mockImplementation((partition) =>
      partition === "persist:agent-native-google-identity" ? shared : app,
    );
    const service = yield* BrowserSession.make;
    yield* service.getSession(
      JSON.stringify([
        "local",
        encodeAppProfileId(origin === LABS_ORIGIN ? "beta" : "proof-beta", "crm"),
      ]),
      true,
      "agent-native-app",
    );
    const detach = registerAppNavigationReporter(app, 10, () => {});
    const request = (
      url = "https://accounts.google.com/o/oauth2/auth",
      responded: (response: Electron.CallbackResponse) => void = () => {},
    ) =>
      new Promise<Electron.CallbackResponse>((resolve) =>
        handler(
          {
            resourceType: "mainFrame",
            webContentsId: 10,
            url,
          } as Electron.OnBeforeRequestListenerDetails,
          (response) => {
            responded(response);
            resolve(response);
          },
        ),
      );
    return { sharedCookies, appCookies, app, request, detach };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(CustomAppLocalSession.CustomAppLocalSession, {
          previewMode: () => Effect.succeed(null),
        }),
        NodeServices.layer,
        NodeCrypto.layer,
        dialog,
        ElectronApp.layer,
      ),
    ),
  );
}

function withNavigationFixture(
  origin: string,
  body: (fixture: Effect.Success<ReturnType<typeof navigationFixture>>) => Promise<void>,
) {
  return Effect.flatMap(navigationFixture(origin), (fixture) =>
    Effect.promise(() => body(fixture)),
  );
}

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

  it("copies Google's host-only cookies and leaves the app's own behind", async () => {
    const lsid = { ...domainCookie, name: "LSID", domain: "accounts.google.com", hostOnly: true };
    const appCookie = { ...domainCookie, name: "an_session", domain: "beta.example.com" };
    const lookalike = { ...domainCookie, name: "x", domain: "notgoogle.com" };
    const copied: string[] = [];
    const from = fakeSession([domainCookie, lsid, appCookie, lookalike], async () => {});
    const to = fakeSession([], async (details) => {
      copied.push(details.name ?? "");
    });
    await copyGoogleCookies(from, to);
    expect(copied).toEqual(["SID", "LSID"]);
  });

  it("reports cookies that did not copy", async () => {
    const from = fakeSession([domainCookie, domainCookie], async () => {});
    const to = fakeSession([], async (details) => {
      if (details.name === "SID") throw new Error("rejected");
    });
    await expect(copyGoogleCookies(from, to)).rejects.toThrow("2 of 2");
  });

  describe.each([CRM_ORIGIN, LABS_ORIGIN])("app navigation at %s", (origin) => {
    effectIt.effect(
      "refreshes a guest's identity on a later attempt after another app signs in",
      () =>
        withNavigationFixture(origin, async (fixture) => {
          try {
            await fixture.request();
            await fixture.request(origin);
            fixture.sharedCookies.push(domainCookie);
            await fixture.request();
            expect(fixture.appCookies.map((cookie) => cookie.name)).toEqual(["SID"]);
          } finally {
            fixture.detach();
          }
        }),
    );

    effectIt.effect("retries a restore that failed on the same guest", () =>
      withNavigationFixture(origin, async (fixture) => {
        try {
          fixture.sharedCookies.push(domainCookie);
          vi.mocked(fixture.app.cookies.set).mockRejectedValueOnce(new Error("synthetic refusal"));
          await fixture.request();
          expect(fixture.appCookies).toEqual([]);
          await fixture.request();
          expect(fixture.appCookies.map((cookie) => cookie.name)).toEqual(["SID"]);
        } finally {
          fixture.detach();
        }
      }),
    );

    effectIt.effect("saves a same-window Google identity when the guest returns to its app", () =>
      withNavigationFixture(origin, async (fixture) => {
        try {
          fixture.sharedCookies.push(domainCookie);
          await fixture.request();
          fixture.appCookies[0] = { ...domainCookie, value: "synthetic refreshed identity" };
          await fixture.request("https://accounts.google.com/another-login-step");
          expect(fixture.appCookies[0]?.value).toBe("synthetic refreshed identity");
          await fixture.request(origin);
          expect(fixture.sharedCookies.map((cookie) => cookie.name)).toEqual(["SID"]);
          expect(fixture.sharedCookies[0]?.value).toBe("synthetic refreshed identity");
        } finally {
          fixture.detach();
        }
      }),
    );

    effectIt.effect("rechecks the guest registration after a deferred restore", () =>
      withNavigationFixture(origin, async (fixture) => {
        let release!: (cookies: Cookie[]) => void;
        const read = new Promise<Cookie[]>((resolve) => {
          release = resolve;
        });
        const shared = vi.mocked(session.fromPartition)("persist:agent-native-google-identity");
        vi.spyOn(shared.cookies, "get").mockReturnValueOnce(read);
        const navigation = fixture.request();
        fixture.detach();
        release([domainCookie]);
        expect(await navigation).toEqual({ cancel: true });
        expect(fixture.appCookies).toEqual([]);
      }),
    );

    effectIt.effect("holds overlapping navigations until their shared restore completes", () =>
      withNavigationFixture(origin, async (fixture) => {
        let release!: (cookies: Cookie[]) => void;
        const read = new Promise<Cookie[]>((resolve) => {
          release = resolve;
        });
        const shared = vi.mocked(session.fromPartition)("persist:agent-native-google-identity");
        const get = vi.spyOn(shared.cookies, "get").mockReturnValueOnce(read);
        const responded = vi.fn();
        const first = fixture.request(undefined, responded);
        const second = fixture.request(undefined, responded);
        try {
          expect(responded).not.toHaveBeenCalled();
          expect(get).toHaveBeenCalledOnce();
        } finally {
          release([domainCookie]);
          await Promise.all([first, second]);
          fixture.detach();
        }
        expect(responded).toHaveBeenCalledTimes(2);
        expect(fixture.appCookies.map((cookie) => cookie.name)).toEqual(["SID"]);
      }),
    );
  });
});
