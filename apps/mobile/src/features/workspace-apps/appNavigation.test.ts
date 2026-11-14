import { describe, expect, it } from "vite-plus/test";

import { reduceNavigation, type NavEvent, type NavState } from "./appNavigation";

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
