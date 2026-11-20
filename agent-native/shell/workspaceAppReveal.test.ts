import { expect, it, vi } from "vite-plus/test";
import { searchWorkspaceAppContent, workspaceAppObjectUrl } from "./workspaceAppReveal";

it("selects a written Calendar event even when app navigation cannot read it", () => {
  expect(
    workspaceAppObjectUrl("https://app.test/calendar/day/2026/11/19?account=qa", "calendar", "e1"),
  ).toBe("https://app.test/calendar/day/2026/11/19?account=qa&eventId=e1");
});

it("closes only the deleted event and preserves the current Calendar view", () => {
  const url = "https://app.test/calendar/day/2026/11/19?eventId=e1&account=qa";
  expect(workspaceAppObjectUrl(url, "calendar", undefined, "e1")).toBe(
    "https://app.test/calendar/day/2026/11/19?account=qa",
  );
  expect(workspaceAppObjectUrl(url, "calendar", undefined, "other")).toBe(url);
  expect(workspaceAppObjectUrl(url, "mail", "draft1")).toBe(url);
});

it.each(["analytics-2", "decks-2", "social"])(
  "replaces the visible %s search instead of sending an unsupported navigate query",
  async (app) => {
    class SearchField {
      value = "revenue";
      placeholder = "Search";
      getAttribute() {
        return null;
      }
      getBoundingClientRect() {
        return { width: 200, height: 30 };
      }
      closest() {
        return null;
      }
      dispatchEvent = vi.fn();
    }
    const field = new SearchField();
    Object.defineProperty(SearchField.prototype, "value", {
      set(value: string) {
        Object.defineProperty(this, "value", { value, writable: true, configurable: true });
      },
    });
    const fetch = vi.fn();
    vi.stubGlobal("HTMLInputElement", SearchField);
    vi.stubGlobal("InputEvent", Event);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", { origin: "https://app.test", pathname: `/${app}/home` });
    vi.stubGlobal("document", { querySelectorAll: () => [field] });
    try {
      expect(await searchWorkspaceAppContent("churn", `https://app.test/${app}`)).toBe(true);
      expect(field.value).toBe("churn");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
