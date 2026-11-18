import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { GUEST_THEME_MESSAGE, updateGuestTheme } from "./guestThemeSync";

function setup() {
  const listeners = new Map<
    string,
    Array<(event: { isTrusted?: boolean; detail?: unknown }) => void>
  >();
  const messages: string[] = [];
  class Storage {
    values = new Map<string, string>();
    setItem(key: string, value: string) {
      this.values.set(key, value);
    }
    getItem(key: string) {
      return this.values.get(key) ?? null;
    }
  }
  class CustomEvent {
    constructor(
      readonly type: string,
      readonly init: { detail: unknown },
    ) {}
    get detail() {
      return this.init.detail;
    }
  }
  const localStorage = new Storage();
  const window = {
    localStorage,
    navigator: { userActivation: { isActive: false } },
    addEventListener(
      type: string,
      listener: (event: { isTrusted?: boolean; detail?: unknown }) => void,
    ) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    dispatchEvent(event: { type: string; isTrusted?: boolean; detail?: unknown }) {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
    },
  };
  let applied: unknown;
  window.addEventListener("agent-native:theme-change", (event) => {
    const update = event.detail as { theme: string };
    applied = update.theme;
    localStorage.setItem("calendar-2:theme", update.theme);
  });
  const context = {
    window,
    Storage,
    CustomEvent,
    console: { info: (message: string) => messages.push(message) },
  };
  const update = (appearance: "light" | "dark") =>
    NodeVM.runInNewContext(
      `(${updateGuestTheme.toString()})(${JSON.stringify(appearance)}, ${JSON.stringify(GUEST_THEME_MESSAGE)})`,
      context,
    );
  const choose = (value: string) => {
    window.navigator.userActivation.isActive = true;
    localStorage.setItem("calendar-2:theme", value);
  };
  return { update, choose, localStorage, messages, window, applied: () => applied };
}

it("updates the app's framework without echoing host writes or old startup preferences", () => {
  const guest = setup();
  guest.localStorage.setItem("calendar-2:theme", "dark");
  guest.update("light");
  expect(guest.applied()).toBe("light");
  expect(guest.localStorage.getItem("calendar-2:theme")).toBe("light");
  guest.localStorage.setItem("calendar-2:theme", "dark");
  expect(guest.messages).toEqual([]);
  guest.choose("dark");
  expect(guest.messages).toEqual([`${GUEST_THEME_MESSAGE}dark`]);
  guest.update("light");
  expect(guest.applied()).toBe("light");
  expect(guest.messages).toHaveLength(1);
  guest.choose("system");
  expect(guest.messages.at(-1)).toBe(`${GUEST_THEME_MESSAGE}system`);
});

it("reports reselecting a mode once and ignores unrelated storage and synthetic input", () => {
  const guest = setup();
  guest.update("light");
  guest.update("dark");
  guest.update("light");
  guest.choose("light");
  expect(guest.messages).toEqual([`${GUEST_THEME_MESSAGE}light`]);
  guest.localStorage.setItem("appearance", "dark");
  guest.localStorage.setItem("theme", "unrecognized");
  guest.window.navigator.userActivation.isActive = false;
  guest.window.dispatchEvent({ type: "click", isTrusted: false });
  guest.localStorage.setItem("theme", "dark");
  expect(guest.messages).toHaveLength(1);
});
