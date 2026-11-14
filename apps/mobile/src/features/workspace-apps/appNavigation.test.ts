import { describe, expect, it } from "vite-plus/test";

import {
  pagerOffset,
  reduceNavigation,
  swipeActivation,
  swipeCommits,
  swipeProgress,
  transitionDirection,
  type NavEvent,
  type NavState,
} from "./appNavigation";

const run = (start: NavState, ...events: NavEvent[]) =>
  events.reduce(
    (acc, event) => {
      const next = reduceNavigation(acc.state, event);
      return { state: next.state, newChat: acc.newChat || next.newChat };
    },
    { state: start, newChat: false },
  );

const chat = { mode: "chat", hasApp: false } as const;
const chatWithApp = { mode: "chat", hasApp: true } as const;
const app = { mode: "app", hasApp: true } as const;
const grid = { mode: "grid", hasApp: true } as const;

describe("app navigation", () => {
  it("opens the chat's app from Apps, then the grid on a second tap", () => {
    expect(run(chatWithApp, { type: "tab", tab: "apps" }).state).toEqual(app);
    expect(run(app, { type: "tab", tab: "apps" }).state.mode).toBe("grid");
  });

  it("opens the grid from Apps when the chat has no app", () => {
    expect(run(chat, { type: "tab", tab: "apps" }).state.mode).toBe("grid");
  });

  it("goes to the chat from anywhere with Chats, and starts a new chat on a second tap", () => {
    for (const from of [app, grid]) {
      const result = run(from, { type: "tab", tab: "chats" });
      expect(result.state.mode).toBe("chat");
      expect(result.newChat).toBe(false);
    }
    const again = run(chatWithApp, { type: "tab", tab: "chats" });
    expect(again.newChat).toBe(true);
    expect(again.state).toEqual(chat);
  });

  it("lands in the app after a launch and slides to the chat on send or swipe", () => {
    expect(run(grid, { type: "launch" }).state).toEqual(app);
    expect(run(app, { type: "send" }).state.mode).toBe("chat");
    expect(run(app, { type: "swipe", to: "chat" }).state.mode).toBe("chat");
  });

  it("swipes back to the app only while the chat has one", () => {
    expect(run(chatWithApp, { type: "swipe", to: "app" }).state.mode).toBe("app");
    expect(run(chat, { type: "swipe", to: "app" }).state.mode).toBe("chat");
    expect(run(grid, { type: "swipe", to: "chat" }).state.mode).toBe("grid");
  });

  it("goes back from the app to the grid, and closing the app returns to the chat", () => {
    expect(run(app, { type: "back" }).state.mode).toBe("grid");
    expect(run(chat, { type: "back" }).state.mode).toBe("chat");
    expect(run(app, { type: "appClosed" }).state).toEqual(chat);
  });

  it("keeps the app when a user toggles chat, grid and Apps again", () => {
    const result = run(
      app,
      { type: "swipe", to: "chat" },
      { type: "tab", tab: "apps" },
      { type: "tab", tab: "apps" },
      { type: "tab", tab: "chats" },
    );
    expect(result.state).toEqual({ mode: "chat", hasApp: true });
    expect(result.newChat).toBe(false);
  });
});

describe("tab spatial order", () => {
  it.each([
    ["app", "chat", -1],
    ["grid", "chat", -1],
    ["chat", "app", 1],
    ["chat", "grid", 1],
    ["app", "grid", 0],
    ["grid", "app", 0],
    ["chat", "chat", 0],
    ["app", "app", 0],
    ["grid", "grid", 0],
  ] as const)("enters %s → %s from side %s", (from, to, direction) => {
    expect(transitionDirection(from, to)).toBe(direction);
  });

  it("keeps chat left and both app layers right throughout the pager", () => {
    expect(pagerOffset("chat", 0, 400)).toBe(-400);
    expect(pagerOffset("app", 0, 400)).toBe(0);
    expect(pagerOffset("chat", 0.25, 400)).toBe(-300);
    expect(pagerOffset("app", 0.25, 400)).toBe(100);
    expect(pagerOffset("chat", 1, 400)).toBeCloseTo(0);
    expect(pagerOffset("app", 1, 400)).toBe(400);
  });

  it("follows rightward fingers from the app and leftward fingers from chat, clamped to each page", () => {
    expect(swipeActivation("app", 8)).toEqual([-10_000, 8]);
    expect(swipeActivation("chat", 16)).toEqual([-16, 10_000]);
    expect(swipeProgress("app", 100, 400)).toBe(0.25);
    expect(swipeProgress("chat", -100, 400)).toBe(0.75);
    expect(swipeProgress("app", -100, 400)).toBe(0);
    expect(swipeProgress("chat", 100, 400)).toBe(1);
    expect(swipeProgress("app", 500, 400)).toBe(1);
    expect(swipeProgress("chat", -500, 400)).toBe(0);
  });

  it.each(["app", "chat"] as const)(
    "commits %s only past its distance or velocity threshold, unless canceled",
    (from) => {
      const sign = from === "app" ? 1 : -1;
      expect(swipeCommits(from, sign * 120, sign * 600, 400, false)).toBe(false);
      expect(swipeCommits(from, sign * 121, 0, 400, false)).toBe(true);
      expect(swipeCommits(from, sign * 10, sign * 601, 400, false)).toBe(true);
      expect(swipeCommits(from, -sign * 200, -sign * 700, 400, false)).toBe(false);
      expect(swipeCommits(from, sign * 200, sign * 700, 400, true)).toBe(false);
    },
  );
});
