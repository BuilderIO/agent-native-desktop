import { describe, expect, it } from "vite-plus/test";

import {
  appScopeSendsContext,
  registerAppScopeChip,
  selectionLabel,
  setAppScopeIncluded,
} from "./appScope";

const key = "agent-native\u0000thread-1";
const mail = "https://labs.agent-native.com/mail";
const calendar = "https://labs.agent-native.com/calendar";

describe("app scope", () => {
  it("sends nothing until a person can see the chip", () => {
    expect(appScopeSendsContext(key, mail)).toBe(false);
    const hide = registerAppScopeChip(key, mail);
    expect(appScopeSendsContext(key, mail)).toBe(true);
    hide();
    expect(appScopeSendsContext(key, mail)).toBe(false);
  });

  it("keeps the page out once the chip is removed, and brings it back with the same chip", () => {
    const hide = registerAppScopeChip(key, mail);
    setAppScopeIncluded(key, mail, false);
    expect(appScopeSendsContext(key, mail)).toBe(false);
    setAppScopeIncluded(key, mail, true);
    expect(appScopeSendsContext(key, mail)).toBe(true);
    hide();
  });

  it("scopes a removal to one app in one thread", () => {
    const hideMail = registerAppScopeChip(key, mail);
    const hideCalendar = registerAppScopeChip(key, calendar);
    const hideOther = registerAppScopeChip("agent-native\u0000thread-2", mail);
    setAppScopeIncluded(key, mail, false);
    expect(appScopeSendsContext(key, calendar)).toBe(true);
    expect(appScopeSendsContext("agent-native\u0000thread-2", mail)).toBe(true);
    setAppScopeIncluded(key, mail, true);
    hideMail();
    hideCalendar();
    hideOther();
  });

  it("stays shown while any chip for the app is still on screen", () => {
    const first = registerAppScopeChip(key, mail);
    const second = registerAppScopeChip(key, mail);
    first();
    expect(appScopeSendsContext(key, mail)).toBe(true);
    second();
    expect(appScopeSendsContext(key, mail)).toBe(false);
  });
});

describe("selection label", () => {
  it("shows one clean, bounded line", () => {
    expect(selectionLabel("  Weekly\n  sync ‮ notes ")).toBe("Weekly sync notes");
    expect(selectionLabel("x".repeat(200))).toHaveLength(80);
    expect(selectionLabel("x".repeat(200))?.endsWith("…")).toBe(true);
  });

  it("is empty when nothing is selected or the page returns something else", () => {
    for (const value of [null, undefined, "", "   ", 3, {}]) {
      expect(selectionLabel(value)).toBeNull();
    }
  });
});
