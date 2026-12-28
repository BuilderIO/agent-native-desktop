import {
  registerAppSession,
  registerAuthPopup,
  unregisterAuthPopup,
} from "@agent-native/shell/authPolicy";
import {
  connectedWorkspaceId,
  setConnectedDesktopWorkspaces,
} from "@agent-native/shell/appProfile";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

interface TestView {
  loadURL: ReturnType<typeof vi.fn>;
  url?: string;
  session?: object;
  destroyed?: boolean;
  focus?: ReturnType<typeof vi.fn>;
}

const views = vi.hoisted(() => new Map<number, TestView>());

vi.mock("electron", () => ({
  webContents: {
    fromId: (id: number) => {
      const view = views.get(id);
      return (
        view &&
        Object.assign(view, {
          id,
          isDestroyed: () => view.destroyed === true,
          focus: view.focus ?? (() => {}),
          getURL: () => view.url ?? "https://labs.agent-native.com/dispatch",
        })
      );
    },
  },
}));

import {
  completeSystemBrowserOAuth,
  configureSystemBrowserOAuth,
  divertGoogleConsent as divert,
  recordGoogleStart,
  isOAuthStartRequest,
  installPaneConsentHandoff,
} from "./SystemBrowserOAuth.ts";

const APP = "https://labs.agent-native.com";
const CALLBACK = `${APP}/_agent-native/google/callback`;

function divertGoogleConsent(url: string, id: number, failed?: () => void) {
  const origin = new URL(views.get(id)?.url ?? APP).origin;
  recordGoogleStart(id, (origin === "null" ? APP : origin) + "/_agent-native/google/auth-url");
  return divert(url, id, failed);
}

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
  const view: TestView = { loadURL: vi.fn(async (_url: string) => {}) };
  views.set(7, view);
  configureSystemBrowserOAuth({ scheme: "t3code", openExternal, now });
  return { openExternal, view };
}

afterEach(() => {
  configureSystemBrowserOAuth(undefined);
  views.clear();
});

describe("system browser OAuth", () => {
  it.each(["will-navigate", "will-redirect"] as const)(
    "preserves the pane on %s until Google returns",
    (eventName) => {
      const { view, openExternal } = setup();
      view.url = APP + "/calendar-2/settings";
      recordGoogleStart(7, APP + "/calendar-2/_agent-native/google/auth-url");
      const on = vi.fn();
      installPaneConsentHandoff(
        {
          id: 7,
          getURL: () => APP + "/calendar-2/settings",
          on,
        } as unknown as Electron.WebContents,
        APP,
        vi.fn(),
      );
      const listener = on.mock.calls.find(([name]) => name === eventName)?.[1];
      const state = signedState({ hs: "t3code" });
      const preventDefault = vi.fn();
      listener({ preventDefault }, consentUrl(state), false, true);
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(divert(consentUrl(state), 7)).toBe(true);
      expect(openExternal).toHaveBeenCalledOnce();
      listener({ preventDefault }, consentUrl(state), false, true);
      expect(openExternal).toHaveBeenCalledTimes(2);
      expect(view.loadURL).not.toHaveBeenCalled();
      completeSystemBrowserOAuth("t3code://app/oauth-callback?state=" + state);
      expect(view.loadURL).toHaveBeenCalledWith(CALLBACK + "?state=" + state);
    },
  );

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
    for (const provider of ["zoom", "slack", "github"])
      expect(
        isOAuthStartRequest(
          `${APP}/calendar-2/_agent-native/connections/oauth/${provider}/start`,
          APP,
        ),
      ).toBe(false);
    expect(
      isOAuthStartRequest(
        `${APP}/calendar-2/_agent-native/connections/oauth/google_future/start`,
        APP,
      ),
    ).toBe(true);
    expect(isOAuthStartRequest("https://evil.test/_agent-native/google/auth-url", APP)).toBe(false);
    expect(isOAuthStartRequest(`${APP}/mail-2/_agent-native/google/callback`, APP)).toBe(false);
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

  it.each(["refused", "rejected"])(
    "clears a %s browser launch and lets the pane retry",
    async (failure) => {
      const { openExternal, view } = setup();
      const failed = vi.fn();
      const state = signedState({ hs: "t3code", f: "first" });
      const retry = signedState({ hs: "t3code", f: "retry" });
      const back = (value: string) =>
        `t3code://app/oauth-callback?state=${encodeURIComponent(value)}`;
      const launch = Promise.withResolvers<boolean>();
      openExternal.mockReturnValueOnce(launch.promise);
      expect(divertGoogleConsent(consentUrl(state), 7, failed)).toBe(true);
      if (failure === "refused") launch.resolve(false);
      else launch.reject(new Error("No default browser"));
      await launch.promise.catch(() => false);

      completeSystemBrowserOAuth(back(state));
      expect(view.loadURL).not.toHaveBeenCalled();
      expect(failed).toHaveBeenCalledTimes(1);
      expect(divertGoogleConsent(consentUrl(retry), 7, failed)).toBe(true);
      completeSystemBrowserOAuth(back(retry));
      expect(view.loadURL).toHaveBeenCalledTimes(1);
      expect(failed).toHaveBeenCalledTimes(1);
    },
  );

  it("ignores a delayed refusal once the pane retries the same consent", async () => {
    const { openExternal, view } = setup();
    const failed = vi.fn();
    const state = signedState({ hs: "t3code", f: "same" });
    const first = Promise.withResolvers<boolean>();
    openExternal.mockReturnValueOnce(first.promise);
    divertGoogleConsent(consentUrl(state), 7, failed);
    divert(consentUrl(state), 7, failed, true);
    first.resolve(false);
    await first.promise;
    expect(failed).not.toHaveBeenCalled();
    completeSystemBrowserOAuth(`t3code://app/oauth-callback?state=${encodeURIComponent(state)}`);
    expect(view.loadURL).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "reports a failed browser launch once when closing destroys the popup (%s)",
    async (reject) => {
      const { view, openExternal } = setup();
      const session = {};
      view.session = session;
      const popup = { session, url: "about:blank", loadURL: vi.fn(), destroyed: false };
      views.set(8, popup);
      registerAppSession(session, APP);
      registerAuthPopup(session, 8, {
        parentId: 7,
        parentIsValid: () => !popup.destroyed,
        externalConsent: (opened) => {
          if (!opened) popup.destroyed = true;
        },
      });
      const launch = Promise.withResolvers<boolean>();
      openExternal.mockReturnValueOnce(launch.promise);
      const failed = vi.fn();
      expect(divertGoogleConsent(consentUrl(signedState({ hs: "t3code" })), 8, failed)).toBe(true);
      if (reject) launch.reject(new Error("launch failed"));
      else launch.resolve(false);
      await launch.promise.catch(() => false);
      expect(popup.destroyed).toBe(true);
      expect(failed).toHaveBeenCalledOnce();
    },
  );

  it("hands off both overlapping starts and completes only the newer state", () => {
    const { view, openExternal } = setup();
    const start = APP + "/_agent-native/google/auth-url";
    recordGoogleStart(7, start);
    recordGoogleStart(7, start);
    const first = signedState({ hs: "t3code", f: "first" });
    const second = signedState({ hs: "t3code", f: "second" });
    expect(divert(consentUrl(first), 7, undefined, true)).toBe(true);
    expect(divert(consentUrl(first), 7)).toBe(true);
    expect(divert(consentUrl(second), 7, undefined, true)).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(2);
    completeSystemBrowserOAuth("t3code://app/oauth-callback?state=" + first);
    expect(view.loadURL).not.toHaveBeenCalled();
    completeSystemBrowserOAuth("t3code://app/oauth-callback?state=" + second);
    expect(view.loadURL).toHaveBeenCalledTimes(1);
  });

  it("gives a fresh consent its full return time and clears leftover starts on completion", () => {
    let now = 0;
    const { view } = setup(() => now);
    const start = APP + "/_agent-native/google/auth-url";
    recordGoogleStart(7, start);
    now += 590_000;
    recordGoogleStart(7, start);
    const state = signedState({ hs: "t3code" });
    expect(divert(consentUrl(state), 7)).toBe(true);
    now += 15_000;
    completeSystemBrowserOAuth("t3code://app/oauth-callback?state=" + state);
    expect(view.loadURL).toHaveBeenCalledOnce();
    expect(divert(consentUrl(signedState({ hs: "t3code", f: "unused" })), 7)).toBe(false);
  });

  it("lets a replacement popup retry its own parent's abandoned state", () => {
    const { view, openExternal } = setup();
    const session = {};
    view.session = session;
    registerAppSession(session, APP);
    const state = signedState({ hs: "t3code" });
    const mountPopup = (id: number) => {
      views.set(id, { session, url: "about:blank", loadURL: vi.fn(async () => {}) });
      expect(registerAuthPopup(session, id, { parentId: 7, parentIsValid: () => true })).toBe(true);
    };
    mountPopup(8);
    expect(divertGoogleConsent(consentUrl(state), 8)).toBe(true);
    unregisterAuthPopup(session, 8);
    mountPopup(9);
    expect(divert(consentUrl(state), 9)).toBe(false);
    views.delete(8);
    expect(divert(consentUrl(state), 9)).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(2);
    completeSystemBrowserOAuth("t3code://app/oauth-callback?state=" + state);
    expect(views.get(9)?.loadURL).toHaveBeenCalledOnce();
  });

  it("opens marked BigQuery consent externally and returns to the registered Analytics popup", () => {
    const { view, openExternal } = setup();
    const session = {};
    view.session = session;
    view.url = APP + "/analytics-2/settings";
    const popup = { session, url: "about:blank", loadURL: vi.fn(async () => {}) };
    views.set(8, popup);
    registerAppSession(session, APP);
    registerAuthPopup(session, 8, { parentId: 7, parentIsValid: () => true });
    const state = signedState({ hs: "t3code", f: "analytics" });
    const consent = consentUrl(state);
    expect(divert(consent, 8)).toBe(false);
    const foreign = new URL(consent);
    foreign.searchParams.set("redirect_uri", "https://example.org/_agent-native/google/callback");
    expect(divertGoogleConsent(foreign.href, 8)).toBe(false);
    foreign.searchParams.set("redirect_uri", APP + "/unrelated/callback");
    expect(divertGoogleConsent(foreign.href, 8)).toBe(false);
    foreign.searchParams.set("redirect_uri", APP + "/mail-2/_agent-native/google/callback");
    expect(divertGoogleConsent(foreign.href, 8)).toBe(false);
    for (const key of ["state", "redirect_uri"]) {
      const duplicate = new URL(consent);
      duplicate.searchParams.append(key, duplicate.searchParams.get(key)!);
      expect(divertGoogleConsent(duplicate.href, 8)).toBe(false);
    }
    recordGoogleStart(7, APP + "/analytics-2/_agent-native/google/auth-url");
    expect(divert(consent, 8)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(consent);
    popup.url = consent;
    completeSystemBrowserOAuth(`t3code://app/oauth-callback?state=${encodeURIComponent(state)}`);
    expect(popup.loadURL).toHaveBeenCalledWith(`${CALLBACK}?state=${encodeURIComponent(state)}`);
    expect(view.loadURL).not.toHaveBeenCalled();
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
    view.url = `${APP}/mail-2/settings`;
    const other = { loadURL: vi.fn(async (_url: string) => {}) };
    views.set(8, other);
    const first = signedState({ hs: "t3code", f: "first" });
    const retry = signedState({ hs: "t3code", f: "retry" });
    const otherPane = signedState({ hs: "t3code", f: "other-pane" });
    const connection = signedState({ hs: "t3code", f: "connection" });
    const connectionUrl = new URL(consentUrl(connection));
    connectionUrl.searchParams.set("redirect_uri", `${APP}/mail-2/_agent-native/google/callback`);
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
    now += 10 * 60_000;
    expect(
      completeSystemBrowserOAuth(
        `t3code://app/oauth-callback?code=x&state=${encodeURIComponent(state)}`,
      ),
    ).toBe(true);
    expect(view.loadURL).not.toHaveBeenCalled();
    expect(completeSystemBrowserOAuth("t3code://app/settings")).toBe(false);
  });

  describe("late return after the pane moved on", () => {
    const back = (state: string) =>
      `t3code://app/oauth-callback?code=x&state=${encodeURIComponent(state)}`;
    const pane = (url: string, focus = vi.fn()): TestView => ({
      loadURL: vi.fn(async (_url: string) => {}),
      focus,
      url,
    });
    const mountedConsent = (state: string, mount: string) => {
      const url = new URL(consentUrl(state));
      url.searchParams.set("redirect_uri", `${APP}${mount}/_agent-native/google/callback`);
      return url.href;
    };

    it("does not replace unrelated content, but a neighbor pane still completes", () => {
      const { openExternal } = setup();
      const abandoned = pane(`${APP}/clips/library`);
      const neighbor = pane(`${APP}/design/board/1`);
      views.set(7, abandoned);
      views.set(8, neighbor);
      const abandonedState = signedState({ hs: "t3code", f: "abandoned" });
      const neighborState = signedState({ hs: "t3code", f: "neighbor" });
      expect(divertGoogleConsent(mountedConsent(abandonedState, "/clips"), 7)).toBe(true);
      expect(divertGoogleConsent(mountedConsent(neighborState, "/design"), 8)).toBe(true);
      expect(openExternal).toHaveBeenCalledTimes(2);

      abandoned.url = "https://example.com/unrelated-draft";

      expect(completeSystemBrowserOAuth(back(abandonedState))).toBe(true);
      expect(abandoned.loadURL).not.toHaveBeenCalled();
      expect(abandoned.focus).not.toHaveBeenCalled();
      expect(completeSystemBrowserOAuth(back(neighborState))).toBe(true);
      expect(neighbor.loadURL).toHaveBeenCalledTimes(1);
      expect(neighbor.focus).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["/clips/library", "/design/board/1", "", 0],
      ["/clips/library", "/clips/editor/3", "", 1],
      ["/", "/?view=apps", "", 1],
      ["/", "/design", "", 0],
      ["/mail-2/settings", "/design/board/9", "/mail-2", 0],
      ["/clips", "/clips-archive/1", "/clips", 0],
      ["/clips/library", "/clips/library", "/clips", 1],
      ["/mail-2/inbox", "/mail-2/thread/42", "/mail-2", 1],
    ] as const)("handles a return after moving from %s to %s", (from, to, mount, expected) => {
      setup();
      const guest = pane(APP + from);
      views.set(7, guest);
      const state = signedState({ hs: "t3code", f: "move" });
      expect(divertGoogleConsent(mountedConsent(state, mount), 7)).toBe(true);
      guest.url = APP + to;
      completeSystemBrowserOAuth(back(state));
      expect(guest.loadURL).toHaveBeenCalledTimes(expected);
      expect(guest.focus).toHaveBeenCalledTimes(expected);
    });

    it("rejects an HTTP callback even on loopback", () => {
      setup();
      const custom = pane("http://127.0.0.1:4173/settings");
      views.set(7, custom);
      const state = signedState({ hs: "t3code", f: "custom" });
      const url = new URL(consentUrl(state));
      url.searchParams.set("redirect_uri", "http://127.0.0.1:4173/_agent-native/google/callback");
      divertGoogleConsent(url.href, 7);
      custom.url = "http://127.0.0.1:4173/inbox";
      completeSystemBrowserOAuth(back(state));
      expect(custom.loadURL).not.toHaveBeenCalled();
    });

    it("ignores a late launch refusal after switching apps", async () => {
      const { view, openExternal } = setup();
      const failed = vi.fn();
      const launch = Promise.withResolvers<boolean>();
      openExternal.mockReturnValueOnce(launch.promise);
      const state = signedState({ hs: "t3code", f: "gone" });
      divertGoogleConsent(consentUrl(state), 7, failed);
      view.url = APP + "/design";
      launch.resolve(false);
      await launch.promise;
      expect(failed).not.toHaveBeenCalled();
      completeSystemBrowserOAuth(back(state));
      expect(view.loadURL).not.toHaveBeenCalled();
    });

    it("keeps a relayed callback tied to the initiating workspace and app", () => {
      setup();
      const origin = "https://workspace.example.com";
      setConnectedDesktopWorkspaces([
        { origin, displayName: "Workspace", workspaceId: connectedWorkspaceId(origin), apps: [] },
      ]);
      try {
        const moved = pane(origin + "/mail/inbox");
        const staying = pane(origin + "/mail/inbox");
        views.set(7, moved);
        views.set(8, staying);
        const first = signedState({ hs: "t3code", f: "moved" });
        const second = signedState({ hs: "t3code", f: "staying" });
        divertGoogleConsent(consentUrl(first), 7);
        divertGoogleConsent(consentUrl(second), 8);
        moved.url = origin + "/notes";
        staying.url = origin + "/mail/42";
        completeSystemBrowserOAuth(back(first));
        completeSystemBrowserOAuth(back(second));
        expect(moved.loadURL).not.toHaveBeenCalled();
        expect(staying.loadURL).toHaveBeenCalledTimes(1);
      } finally {
        setConnectedDesktopWorkspaces([]);
      }
    });

    it("does nothing for a closed pane and still completes a retry from the app", () => {
      setup();
      const closed = pane(`${APP}/clips`);
      views.set(7, closed);
      const first = signedState({ hs: "t3code", f: "first" });
      divertGoogleConsent(mountedConsent(first, "/clips"), 7);
      closed.destroyed = true;
      expect(completeSystemBrowserOAuth(back(first))).toBe(true);
      expect(closed.loadURL).not.toHaveBeenCalled();

      const reopened = pane(`${APP}/clips`);
      views.set(9, reopened);
      const retry = signedState({ hs: "t3code", f: "retry" });
      divertGoogleConsent(mountedConsent(retry, "/clips"), 9);
      completeSystemBrowserOAuth(back(retry));
      expect(reopened.loadURL).toHaveBeenCalledTimes(1);
    });
  });
});
