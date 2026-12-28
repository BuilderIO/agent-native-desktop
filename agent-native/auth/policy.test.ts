import {
  DESKTOP_WORKSPACES,
  connectedWorkspaceId,
  setConnectedDesktopWorkspaces,
} from "../shell/appProfile";
import { describe, expect, it } from "vitest";
import {
  allowGoogleNavigation,
  appPopupGate,
  gatePopupNavigation,
  CRM_ORIGIN,
  isInitialPopupUrl,
  isAuthAppSession,
  registerAppSession,
  registerAuthPopup,
  unregisterAuthPopup,
  registerAppNavigationReporter,
  notifyBlockedNavigation,
} from "../shell/authPolicy";

describe("CRM authentication popup policy", () => {
  it("reports a veto only to its exact session and native window, and detaches", () => {
    const session = {};
    const other = {};
    registerAppSession(session, CRM_ORIGIN);
    registerAppSession(other, CRM_ORIGIN);
    let appCalls = 0;
    const hosts: string[] = [];
    const detach = registerAppNavigationReporter(session, 10, (host) => {
      appCalls += 1;
      hosts.push(host);
    });
    notifyBlockedNavigation(other, 10, "a.test");
    notifyBlockedNavigation(session, undefined, "a.test");
    notifyBlockedNavigation(session, 11, "a.test");
    expect(appCalls).toBe(0);
    notifyBlockedNavigation(session, 10, "sso.example.test");
    expect(appCalls).toBe(1);
    expect(hosts).toEqual(["sso.example.test"]);
    detach();
    notifyBlockedNavigation(session, 10, "a.test");
    expect(appCalls).toBe(1);
    let childCalls = 0;
    registerAuthPopup(session, 12, {
      parentId: 10,
      parentIsValid: () => true,
      onBlockedNavigation: () => {
        childCalls += 1;
      },
    });
    notifyBlockedNavigation(session, 12, "a.test");
    expect(childCalls).toBe(1);
    unregisterAuthPopup(session, 12);
    notifyBlockedNavigation(session, 12, "a.test");
    expect(childCalls).toBe(1);
  });

  it("limits the exception to the registered window, session, parent and lifetime", () => {
    const session = {};
    const other = {};
    let parentValid = true;
    registerAppSession(session, CRM_ORIGIN);
    registerAppSession(other, "https://other.example");
    const scope = { parentId: 1, parentIsValid: () => parentValid };
    expect(registerAuthPopup(other, 2, scope)).toBe(false);
    expect(registerAuthPopup(session, 1, scope)).toBe(false);
    expect(registerAuthPopup(session, 2, scope)).toBe(true);
    expect(registerAuthPopup(session, 3, scope)).toBe(false);
    const google = "https://accounts.google.com/o/oauth2/auth";
    expect(allowGoogleNavigation(session, 2, google, true)).toBe(true);
    for (const url of [
      "https://accounts.youtube.com/accounts/SetSID",
      "https://gds.google.com/web/chip",
      // New-computer sign-in: identity checks, challenge frames and country-domain session relays.
      "https://myaccount.google.com/signinoptions/rescuephone",
      "https://www.google.com/recaptcha/enterprise/anchor",
      "https://ogs.google.com/widget/account",
      "https://accounts.google.co.uk/accounts/SetSID",
      "https://accounts.google.de/accounts/SetSID",
      "https://accounts.google.com.au/accounts/SetSID",
    ]) {
      expect(allowGoogleNavigation(session, 2, url, true)).toBe(true);
    }
    expect(allowGoogleNavigation(session, 1, google, true)).toBe(false);
    expect(allowGoogleNavigation(session, undefined, google, true)).toBe(false);
    expect(allowGoogleNavigation(other, 2, google, true)).toBe(false);
    for (const url of [
      "http://accounts.google.com/",
      "https://accounts.google.com:444/",
      "https://accounts.google.com.evil.test/",
      "https://accounts.youtube.com.evil.test/",
      "https://www.youtube.com/",
      "https://mail.google.com/",
      "https://drive.google.com/",
      "https://accounts.google.evil.test/",
      "https://accounts.google.co.uk.evil.test/",
      "https://user@accounts.google.com/",
      "https://example.com/",
    ]) {
      expect(allowGoogleNavigation(session, 2, url, true)).toBe(false);
    }
    parentValid = false;
    expect(allowGoogleNavigation(session, 2, google, true)).toBe(false);
    parentValid = true;
    unregisterAuthPopup(session, 2);
    expect(allowGoogleNavigation(session, 2, google, true)).toBe(false);
  });
  it("accepts only the exact popup entry URL", () => {
    expect(isInitialPopupUrl(`${CRM_ORIGIN}/_agent-native/oauth/popup`)).toBe(true);
    for (const suffix of ["?x=1", "#x", "/"])
      expect(isInitialPopupUrl(`${CRM_ORIGIN}/_agent-native/oauth/popup${suffix}`)).toBe(false);
    expect(isInitialPopupUrl("https://accounts.google.com/")).toBe(false);
    expect(
      isInitialPopupUrl("https://user@beta.crm-2.agent-native.com/_agent-native/oauth/popup"),
    ).toBe(false);
    expect(
      isInitialPopupUrl("https://beta.crm-2.agent-native.com:443/_agent-native/oauth/popup"),
    ).toBe(false);
  });
});

describe("first-party app sign-in", () => {
  it.each(DESKTOP_WORKSPACES.flatMap((workspace) => workspace.apps))(
    "binds $appId to its workspace origin and rejects another origin",
    (app) => {
      const session = {};
      registerAppSession(session, app.origin);
      expect(isInitialPopupUrl(`${app.origin}/_agent-native/oauth/popup`, app.origin)).toBe(true);
      expect(isInitialPopupUrl("https://example.com/_agent-native/oauth/popup", app.origin)).toBe(
        false,
      );
      // Every Labs app now shares one authority, so the negative control is a
      // different origin (a beta host) rather than another app's origin.
      const other = "https://beta.clips.agent-native.com";
      expect(isInitialPopupUrl(`${other}/_agent-native/oauth/popup`, app.origin)).toBe(false);
      expect(registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => true })).toBe(true);
      expect(allowGoogleNavigation(session, 1, "https://accounts.google.com/", true)).toBe(false);
      expect(allowGoogleNavigation(session, 2, "https://accounts.google.com/", true)).toBe(true);
      unregisterAuthPopup(session, 2);
      expect(allowGoogleNavigation(session, 2, "https://accounts.google.com/", true)).toBe(false);
    },
  );

  it("lets an attached app guest redirect its main frame to Google to connect a provider", () => {
    const session = {};
    const google = "https://accounts.google.com/o/oauth2/auth";
    registerAppSession(session, CRM_ORIGIN);
    const detach = registerAppNavigationReporter(session, 1, () => {});
    expect(allowGoogleNavigation(session, 1, google, true)).toBe(true);
    expect(allowGoogleNavigation(session, 1, google, false)).toBe(false);
    expect(allowGoogleNavigation(session, 1, "https://evil.example/", true)).toBe(false);
    expect(allowGoogleNavigation(session, 9, google, true)).toBe(false);
    detach();
    expect(allowGoogleNavigation(session, 1, google, true)).toBe(false);
  });
});

it("registers the shared Labs session without granting a different origin access", () => {
  const session = {};
  registerAppSession(session, "https://labs.agent-native.com");
  registerAppSession(session, "https://labs.agent-native.com");
  expect(
    isInitialPopupUrl(
      "https://labs.agent-native.com/_agent-native/oauth/popup",
      "https://labs.agent-native.com",
    ),
  ).toBe(true);
  expect(() => registerAppSession(session, "https://beta.clips.agent-native.com")).toThrow(
    "different origin",
  );
  expect(
    isInitialPopupUrl(
      "https://beta.clips.agent-native.com/_agent-native/oauth/popup",
      "https://labs.agent-native.com",
    ),
  ).toBe(false);
  expect(registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => true })).toBe(true);
  expect(allowGoogleNavigation({}, 2, "https://accounts.google.com/", true)).toBe(false);
  expect(allowGoogleNavigation(session, 2, "https://accounts.google.com/", true)).toBe(true);
});

it("does not grant hosted sign-in privileges to the retired Slides beta origin", () => {
  const origin = "https://beta.slides.agent-native.com";
  const session = {};
  registerAppSession(session, origin);
  expect(isAuthAppSession(session)).toBe(false);
  expect(isInitialPopupUrl(`${origin}/_agent-native/oauth/popup`, origin)).toBe(false);
  expect(registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => true })).toBe(false);
});

describe("Builder.io connect popup", () => {
  const labs = "https://labs.agent-native.com";
  const parent = `${labs}/analytics-2/settings`;
  const waiting = `${labs}/analytics-2/_agent-native/oauth/popup?utm_source=agent-native&utm_medium=product`;
  const appConnect = `${labs}/analytics-2/_agent-native/builder/connect?connectAttempt=a1&builderConnect=tok`;
  const builderConnect = "https://builder.io/cli-auth?client_id=x&redirect_url=y";

  function setup(url: string, parentUrl = parent) {
    const session = {};
    registerAppSession(session, labs);
    const gate = appPopupGate(url, labs, parentUrl);
    return { session, gate };
  }

  it("admits about:blank and the mounted waiting URL (query allowed) only for a mounted Labs app", () => {
    expect(appPopupGate("about:blank", labs, parent)).toMatchObject({ basePath: "/analytics-2" });
    expect(appPopupGate(waiting, labs, parent)).toMatchObject({ basePath: "/analytics-2" });
    expect(appPopupGate("about:blank", labs, `${labs}/analytics-2`)).toBeDefined();
    // A page that isn't a mounted workspace app, another origin, or another app's waiting URL gets nothing.
    for (const badParent of [
      `${labs}/`,
      `${labs}/analytics-22/x`,
      `${labs}/unknown-app/x`,
      "https://beta.crm-2.agent-native.com/settings",
      "https://evil.example/analytics-2/settings",
      "https://user@labs.agent-native.com/analytics-2/settings",
      "not a url",
    ])
      expect(appPopupGate("about:blank", labs, badParent)).toBeUndefined();
    expect(
      appPopupGate("about:blank", "https://beta.crm-2.agent-native.com", parent),
    ).toBeUndefined();
    expect(appPopupGate(`${labs}/mail-2/_agent-native/oauth/popup`, labs, parent)).toBeUndefined();
    for (const url of [
      builderConnect,
      appConnect,
      `${labs}/analytics-2/_agent-native/oauth/popup#x`,
      `${labs}/analytics-2/_agent-native/oauth/popup/`,
      "http://labs.agent-native.com/analytics-2/_agent-native/oauth/popup",
      "https://user@labs.agent-native.com/analytics-2/_agent-native/oauth/popup",
      "about:blank#x",
      "javascript:void(0)",
    ])
      expect(appPopupGate(url, labs, parent)).toBeUndefined();
  });

  it("lets a blank popup proceed only to the app's connect pages or a Builder.io host", () => {
    const { session, gate } = setup("about:blank");
    expect(registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => true, gate })).toBe(
      true,
    );
    expect(gatePopupNavigation(session, 2, "about:blank", true)).toBe("blank");
    expect(gatePopupNavigation(session, 2, waiting, true)).toBe("default");
    expect(gatePopupNavigation(session, 2, appConnect, true)).toBe("default");
    for (const url of [
      "https://evil.example/",
      "https://accounts.google.com/o/oauth2/auth",
      "https://builder.io.evil.example/cli-auth",
      "https://evilbuilder.io/cli-auth",
      "https://builder.io:8443/cli-auth",
      "https://user@builder.io/cli-auth",
      "http://builder.io/cli-auth",
      `${labs}/mail-2/_agent-native/builder/connect`,
      `${labs}/analytics-2/other`,
      "file:///etc/hosts",
    ])
      expect(gatePopupNavigation(session, 2, url, true)).toBe("block");
    // No frames before the popup reaches the connect flow, and the parent must still be valid.
    expect(gatePopupNavigation(session, 2, builderConnect, false)).toBe("block");
    expect(gatePopupNavigation(session, 2, "about:blank", false)).toBe("block");
    expect(gatePopupNavigation(session, 2, builderConnect, true)).toBe("default");
    // Past Builder, the ordinary popup rules (SSO providers, the return to the app) take over.
    expect(gatePopupNavigation(session, 2, "https://idp.example/login", true)).toBe("default");
  });

  it("blocks everything once the parent is gone and ignores ungated popups and unknown windows", () => {
    let valid = true;
    const { session, gate } = setup(waiting);
    registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => valid, gate });
    registerAuthPopup(session, 3, { parentId: 4, parentIsValid: () => true });
    valid = false;
    expect(gatePopupNavigation(session, 2, builderConnect, true)).toBe("block");
    expect(gatePopupNavigation(session, 3, "https://example.com/", true)).toBe("default");
    expect(gatePopupNavigation(session, 9, "https://example.com/", true)).toBe("default");
    expect(gatePopupNavigation(session, undefined, "https://example.com/", true)).toBe("default");
  });

  it("allows one popup per parent, blank or not", () => {
    const { session, gate } = setup("about:blank");
    expect(registerAuthPopup(session, 2, { parentId: 1, parentIsValid: () => true, gate })).toBe(
      true,
    );
    expect(registerAuthPopup(session, 3, { parentId: 1, parentIsValid: () => true, gate })).toBe(
      false,
    );
    unregisterAuthPopup(session, 2);
    expect(registerAuthPopup(session, 3, { parentId: 1, parentIsValid: () => true, gate })).toBe(
      true,
    );
  });
});

it("grants hosted sign-in only while a workspace is connected", () => {
  const origin = "https://workspace.example";
  const session = {};
  registerAppSession(session, origin);
  expect(isAuthAppSession(session)).toBe(false);
  setConnectedDesktopWorkspaces([
    {
      origin,
      workspaceId: connectedWorkspaceId(origin),
      displayName: "Team",
      apps: [
        {
          appId: "mail-2",
          displayName: "Mail",
          catalogId: "mail-2",
          origin,
          startPath: "/mail-2",
          source: "workspace-app",
          capabilities: ["preview"],
        },
      ],
    },
  ]);
  try {
    expect(isAuthAppSession(session)).toBe(true);
    expect(isInitialPopupUrl(`${origin}/_agent-native/oauth/popup`, origin)).toBe(true);
    expect(appPopupGate("about:blank", origin, `${origin}/mail-2`)).toMatchObject({
      origin,
      basePath: "/mail-2",
    });
    expect(
      isInitialPopupUrl("https://other.example/_agent-native/oauth/popup", "https://other.example"),
    ).toBe(false);
    setConnectedDesktopWorkspaces([]);
    expect(isAuthAppSession(session)).toBe(false);
    expect(appPopupGate("about:blank", origin, `${origin}/mail-2`)).toBeUndefined();
  } finally {
    setConnectedDesktopWorkspaces([]);
  }
});

it("keeps foreign and Google OAuth starts outside the mounted app popup", () => {
  const origin = "https://labs.agent-native.com";
  const parent = origin + "/calendar-2/";
  const path = "/calendar-2/_agent-native/connections/oauth/zoom/start";
  for (const url of [
    "https://labs.agent-native.com.example" + path,
    origin + ":8443" + path,
    "http://labs.agent-native.com" + path,
    origin + path.replace("calendar-2", "mail-2"),
    parent + "_agent-native/google/auth-url",
    ...["gmail", "google_calendar", "bigquery"].map(
      (provider) => origin + path.replace("zoom", provider),
    ),
  ])
    expect(isInitialPopupUrl(url, origin, parent)).toBe(false);
});
