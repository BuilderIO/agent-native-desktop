import { describe, expect, it } from "vitest";
import {
  allowGoogleNavigation,
  CRM_ORIGIN,
  isInitialPopupUrl,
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
    const detach = registerAppNavigationReporter(session, 10, () => {
      appCalls += 1;
    });
    notifyBlockedNavigation(other, 10);
    notifyBlockedNavigation(session, undefined);
    notifyBlockedNavigation(session, 11);
    expect(appCalls).toBe(0);
    notifyBlockedNavigation(session, 10);
    expect(appCalls).toBe(1);
    detach();
    notifyBlockedNavigation(session, 10);
    expect(appCalls).toBe(1);
    let childCalls = 0;
    registerAuthPopup(session, 12, {
      parentId: 10,
      parentIsValid: () => true,
      onBlockedNavigation: () => {
        childCalls += 1;
      },
    });
    notifyBlockedNavigation(session, 12);
    expect(childCalls).toBe(1);
    unregisterAuthPopup(session, 12);
    notifyBlockedNavigation(session, 12);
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
    expect(allowGoogleNavigation(session, 2, google)).toBe(true);
    expect(allowGoogleNavigation(session, 1, google)).toBe(false);
    expect(allowGoogleNavigation(session, undefined, google)).toBe(false);
    expect(allowGoogleNavigation(other, 2, google)).toBe(false);
    for (const url of [
      "http://accounts.google.com/",
      "https://accounts.google.com:444/",
      "https://accounts.google.com.evil.test/",
      "https://user@accounts.google.com/",
      "https://example.com/",
    ]) {
      expect(allowGoogleNavigation(session, 2, url)).toBe(false);
    }
    parentValid = false;
    expect(allowGoogleNavigation(session, 2, google)).toBe(false);
    parentValid = true;
    unregisterAuthPopup(session, 2);
    expect(allowGoogleNavigation(session, 2, google)).toBe(false);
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
