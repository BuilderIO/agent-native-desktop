import { DESKTOP_WORKSPACES } from "../shell/appProfile";
import { describe, expect, it } from "vitest";
import {
  allowGoogleNavigation,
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
