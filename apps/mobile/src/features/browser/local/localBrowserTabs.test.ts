import { describe, expect, it } from "vite-plus/test";

import {
  MAX_LOCAL_BROWSER_TABS,
  NO_LOCAL_BROWSER_TABS,
  activeLocalBrowserTab,
  closeLocalBrowserTab,
  isLocalBrowserTabs,
  openLocalBrowserTab,
  selectLocalBrowserTab,
  updateLocalBrowserTab,
} from "./localBrowserTabs";

const withTabs = (...ids: string[]) =>
  ids.reduce(
    (state, id) => openLocalBrowserTab(state, { id, url: `https://${id}.example/` }),
    NO_LOCAL_BROWSER_TABS,
  );

describe("local browser tabs", () => {
  it("opens a tab and makes it the active one", () => {
    const state = openLocalBrowserTab(withTabs("a"), { id: "b" });
    expect(state.tabs.map((tab) => tab.id)).toEqual(["a", "b"]);
    expect(activeLocalBrowserTab(state)).toMatchObject({ id: "b", url: "", title: "" });
  });

  it("makes room past the limit by dropping the oldest tab that is not on screen", () => {
    const ids = Array.from({ length: MAX_LOCAL_BROWSER_TABS }, (_, index) => `t${index}`);
    const full = selectLocalBrowserTab(withTabs(...ids), "t0");
    const next = openLocalBrowserTab(full, { id: "new" });
    expect(next.tabs).toHaveLength(MAX_LOCAL_BROWSER_TABS);
    expect(next.tabs.map((tab) => tab.id)).toContain("t0");
    expect(next.tabs.map((tab) => tab.id)).not.toContain("t1");
    expect(next.activeTabId).toBe("new");
  });

  it("selects only tabs that exist", () => {
    const state = withTabs("a", "b");
    expect(selectLocalBrowserTab(state, "a").activeTabId).toBe("a");
    expect(selectLocalBrowserTab(state, "gone")).toBe(state);
  });

  it("closes the active tab to its right neighbour, then its left, then none", () => {
    const three = selectLocalBrowserTab(withTabs("a", "b", "c"), "b");
    const afterB = closeLocalBrowserTab(three, "b");
    expect(afterB.activeTabId).toBe("c");
    const afterC = closeLocalBrowserTab(afterB, "c");
    expect(afterC.activeTabId).toBe("a");
    expect(closeLocalBrowserTab(afterC, "a")).toEqual(NO_LOCAL_BROWSER_TABS);
  });

  it("keeps the active tab when another one closes", () => {
    const state = closeLocalBrowserTab(withTabs("a", "b", "c"), "a");
    expect(state.activeTabId).toBe("c");
    expect(state.tabs.map((tab) => tab.id)).toEqual(["b", "c"]);
  });

  it("clears a tab's title when it navigates to another page without one", () => {
    const titled = updateLocalBrowserTab(withTabs("a"), "a", { title: "Page A" });
    expect(activeLocalBrowserTab(titled)?.title).toBe("Page A");
    const moved = updateLocalBrowserTab(titled, "a", { url: "https://other.example/" });
    expect(activeLocalBrowserTab(moved)).toMatchObject({
      url: "https://other.example/",
      title: "",
    });
    const retitled = updateLocalBrowserTab(moved, "a", { title: "Other" });
    expect(activeLocalBrowserTab(retitled)?.title).toBe("Other");
  });

  it("returns the same state when nothing changes", () => {
    const state = withTabs("a");
    expect(updateLocalBrowserTab(state, "a", { url: "https://a.example/" })).toBe(state);
    expect(updateLocalBrowserTab(state, "gone", { title: "x" })).toBe(state);
  });

  it("recognises saved tab state and rejects anything damaged", () => {
    expect(isLocalBrowserTabs(withTabs("a", "b"))).toBe(true);
    expect(isLocalBrowserTabs(NO_LOCAL_BROWSER_TABS)).toBe(true);
    expect(isLocalBrowserTabs(null)).toBe(false);
    expect(isLocalBrowserTabs({ tabs: [{ id: "a", url: 1, title: "" }], activeTabId: "a" })).toBe(
      false,
    );
    expect(
      isLocalBrowserTabs({
        tabs: [
          { id: "a", url: "", title: "" },
          { id: "a", url: "", title: "" },
        ],
        activeTabId: "a",
      }),
    ).toBe(false);
    expect(isLocalBrowserTabs({ tabs: [], activeTabId: "ghost" })).toBe(false);
  });
});
