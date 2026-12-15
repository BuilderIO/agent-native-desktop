import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const views = vi.hoisted(() => new Map<number, { loadURL: ReturnType<typeof vi.fn> }>());

vi.mock("electron", () => ({
  webContents: {
    fromId: (id: number) => {
      const view = views.get(id);
      return view && { ...view, isDestroyed: () => false, focus: () => {} };
    },
  },
}));

import {
  completeSystemBrowserOAuth,
  configureSystemBrowserOAuth,
  divertGoogleConsent,
  isOAuthStartRequest,
} from "./SystemBrowserOAuth.ts";

const APP = "https://labs.agent-native.com";
const CALLBACK = `${APP}/_agent-native/google/callback`;

const signedState = (payload: Record<string, unknown>) =>
  `${Buffer.from(JSON.stringify({ n: "nonce", ...payload })).toString("base64url")}.signature`;

const consentUrl = (state: string) => {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", "client");
  url.searchParams.set("redirect_uri", CALLBACK);
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "consent select_account");
  return url.href;
};

function setup(now = () => 1_000) {
  const openExternal = vi.fn(async (_url: string) => true);
  const view = { loadURL: vi.fn(async (_url: string) => {}) };
  views.set(7, view);
  configureSystemBrowserOAuth({ scheme: "t3code", openExternal, now });
  return { openExternal, view };
}

afterEach(() => {
  configureSystemBrowserOAuth(undefined);
  views.clear();
});

describe("system browser OAuth", () => {
  it("marks only the app's own Google sign-in and connection start requests", () => {
    expect(
      isOAuthStartRequest(
        `${APP}/mail-2/_agent-native/connections/oauth/gmail/start?appId=mail-2`,
        APP,
      ),
    ).toBe(true);
    expect(
      isOAuthStartRequest(`${APP}/dispatch/_agent-native/google/auth-url?desktop=1`, APP),
    ).toBe(true);
    expect(isOAuthStartRequest("https://evil.test/_agent-native/google/auth-url", APP)).toBe(false);
    expect(
      isOAuthStartRequest(`${APP}/mail-2/_agent-native/connections/oauth/gmail/callback`, APP),
    ).toBe(false);
    expect(
      isOAuthStartRequest("https://evil.test/_agent-native/connections/oauth/gmail/start", APP),
    ).toBe(false);
  });

  it("opens a consent marked for this app in the system browser and finishes it in the app view", () => {
    const { openExternal, view } = setup();
    const state = signedState({ hs: "t3code", f: "flow" });
    const google = consentUrl(state);

    expect(divertGoogleConsent(google, 7)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(google);

    const link = new URL("t3code://app/oauth-callback");
    link.searchParams.set("code", "auth-code");
    link.searchParams.set("state", state);
    link.searchParams.set("scope", "email");
    expect(completeSystemBrowserOAuth(link.href)).toBe(true);

    const expected = new URL(CALLBACK);
    expected.search = link.search;
    expect(view.loadURL).toHaveBeenCalledWith(expected.href);
    expect(completeSystemBrowserOAuth(link.href)).toBe(true);
    expect(view.loadURL).toHaveBeenCalledTimes(1);
  });

  it("keeps unmarked consent in the app", () => {
    const { openExternal } = setup();

    expect(divertGoogleConsent(consentUrl(signedState({ f: "flow" })), 7)).toBe(false);
    expect(divertGoogleConsent(consentUrl(signedState({ hs: "t3code-dev" })), 7)).toBe(false);
    expect(divertGoogleConsent("https://accounts.google.com/signin/v2/identifier", 7)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("drops an abandoned attempt when the same pane retries, leaving other panes and callbacks alone", () => {
    const { view } = setup();
    const other = { loadURL: vi.fn(async (_url: string) => {}) };
    views.set(8, other);
    const first = signedState({ hs: "t3code", f: "first" });
    const retry = signedState({ hs: "t3code", f: "retry" });
    const otherPane = signedState({ hs: "t3code", f: "other-pane" });
    const connection = signedState({ hs: "t3code", f: "connection" });
    const connectionUrl = new URL(consentUrl(connection));
    connectionUrl.searchParams.set(
      "redirect_uri",
      `${APP}/mail-2/_agent-native/connections/oauth/gmail/callback`,
    );
    divertGoogleConsent(consentUrl(first), 7);
    divertGoogleConsent(consentUrl(otherPane), 8);
    divertGoogleConsent(connectionUrl.href, 7);
    divertGoogleConsent(consentUrl(retry), 7);

    const back = (state: string) =>
      `t3code://app/oauth-callback?code=x&state=${encodeURIComponent(state)}`;
    expect(completeSystemBrowserOAuth(back(first))).toBe(true);
    expect(view.loadURL).not.toHaveBeenCalled();
    expect(completeSystemBrowserOAuth(back(retry))).toBe(true);
    expect(view.loadURL).toHaveBeenCalledTimes(1);
    expect(completeSystemBrowserOAuth(back(retry))).toBe(true);
    expect(view.loadURL).toHaveBeenCalledTimes(1);
    expect(completeSystemBrowserOAuth(back(otherPane))).toBe(true);
    expect(other.loadURL).toHaveBeenCalledTimes(1);
    expect(completeSystemBrowserOAuth(back(connection))).toBe(true);
    expect(view.loadURL).toHaveBeenCalledTimes(2);
  });

  it("ignores a callback link for a consent it did not start or that expired", () => {
    let now = 1_000;
    const { view } = setup(() => now);
    const state = signedState({ hs: "t3code" });
    divertGoogleConsent(consentUrl(state), 7);

    expect(
      completeSystemBrowserOAuth(
        `t3code://app/oauth-callback?code=x&state=${signedState({ hs: "t3code", f: "other" })}`,
      ),
    ).toBe(true);
    now += 31 * 60_000;
    expect(
      completeSystemBrowserOAuth(
        `t3code://app/oauth-callback?code=x&state=${encodeURIComponent(state)}`,
      ),
    ).toBe(true);
    expect(view.loadURL).not.toHaveBeenCalled();
    expect(completeSystemBrowserOAuth("t3code://app/settings")).toBe(false);
  });
});
