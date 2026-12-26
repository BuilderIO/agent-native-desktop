import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useRightPanelStore } from "../../rightPanelStore";
import { registerChatTabController, runChatTabAction } from "./chatTabControl";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-chat"));
const key = scopedThreadKey(ref);
const store = () => useRightPanelStore.getState();
const photo = { appId: "photocraft", url: "http://127.0.0.1:1/photo", tabId: null };
const calendar = { appId: "calendar", url: "http://127.0.0.1:1/cal", tabId: null };

let unregister = () => {};
afterEach(() => {
  unregister();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
});

function register(options: { sideChats: string[] }) {
  // Mirrors ChatView: the same store actions the tab strip calls.
  unregister = registerChatTabController({
    threadRef: ref,
    activate: (surface) => store().activateSurface(ref, surface.id),
    close: (surface) => store().closeSurface(ref, surface.id),
    openBrowser: () => (store().openBrowser(ref, "tab-1"), true),
    openSideChat: async () => {
      const next = options.sideChats.shift();
      if (next) store().openThread(ref, ThreadId.make(next));
      return true;
    },
  });
}

describe("chat tab control", () => {
  it("returns to PhotoCraft from Calendar with its tab untouched, then manages browser and side-chat tabs", async () => {
    register({ sideChats: ["side-1", "side-2"] });
    store().openWorkspaceApp(ref, photo);
    // The app's draft, selection and conversation live in its own tab state; switching must not rewrite it.
    const photoSurface = () =>
      store().byThreadKey[key]!.surfaces.find((s) => s.id === "app:photocraft");
    const before = photoSurface();
    store().openWorkspaceApp(ref, calendar);

    const listed = await runChatTabAction(key, { operation: "tabs", action: "list" });
    expect(listed.tabs.map((tab) => tab.id)).toEqual(["app:photocraft", "app:calendar"]);
    expect(listed.activeId).toBe("app:calendar");

    const back = await runChatTabAction(key, {
      operation: "tabs",
      action: "activate",
      surfaceId: "app:photocraft",
    });
    expect(back.activeId).toBe("app:photocraft");
    expect(photoSurface()).toBe(before);

    const browser = await runChatTabAction(key, { operation: "tabs", action: "openBrowser" });
    expect(browser.tabs.some((tab) => tab.kind === "preview")).toBe(true);
    const side1 = await runChatTabAction(key, { operation: "tabs", action: "openSideChat" });
    const side2 = await runChatTabAction(key, { operation: "tabs", action: "openSideChat" });
    expect(side2.tabs.filter((tab) => tab.kind === "thread")).toHaveLength(2);
    expect(side1.tabs.filter((tab) => tab.kind === "thread")).toHaveLength(1);

    const closed = await runChatTabAction(key, {
      operation: "tabs",
      action: "close",
      surfaceId: "browser:tab-1",
    });
    expect(closed.tabs.some((tab) => tab.kind === "preview")).toBe(false);
    expect(closed.tabs.some((tab) => tab.id === "app:photocraft")).toBe(true);
    expect(photoSurface()).toBe(before);
  });

  it("acts only on the exact id and reports a missing tab or chat", async () => {
    register({ sideChats: [] });
    store().openWorkspaceApp(ref, photo);
    const missing = await runChatTabAction(key, {
      operation: "tabs",
      action: "close",
      surfaceId: "app:calendar",
    });
    expect(missing.status).toBe("not_found");
    expect(missing.tabs.map((tab) => tab.id)).toEqual(["app:photocraft"]);
    expect(
      (await runChatTabAction("env-1:nope", { operation: "tabs", action: "list" })).status,
    ).toBe("unavailable");
  });
});
