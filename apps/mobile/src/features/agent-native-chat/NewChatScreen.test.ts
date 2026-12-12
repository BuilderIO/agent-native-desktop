import { describe, expect, it } from "vite-plus/test";

import { LOCAL_BROWSER_APP_ID, type CatalogApp } from "../workspace-apps/mobileApps";
import {
  NEW_CHAT_STARTERS,
  orderAppsWithPinnedFirst,
  selectRotatingStarters,
} from "./newChatHelpers";

const app = (id: string, name: string): CatalogApp => ({
  app: id,
  name,
  icon: "apps",
  baseUrl: `https://labs.agent-native.com/${id}`,
  ready: true,
});

describe("selectRotatingStarters", () => {
  it("includes workflow discovery in the rotation only when the Assistant is available", () => {
    const visible = (available: boolean) =>
      NEW_CHAT_STARTERS.flatMap((_, offset) =>
        selectRotatingStarters(offset, available).map(({ id }) => id),
      );
    expect(visible(true)).toContain("workflow-discovery");
    expect(visible(false)).not.toContain("workflow-discovery");
  });
  it("returns 3 distinct suggestions and rotates across offsets", () => {
    const first = selectRotatingStarters(0);
    const second = selectRotatingStarters(3);
    const third = selectRotatingStarters(6);
    expect(first).toHaveLength(3);
    expect(second).toHaveLength(3);
    expect(third).toHaveLength(3);
    expect(first.map((s) => s.id)).not.toEqual(second.map((s) => s.id));
    expect(second.map((s) => s.id)).not.toEqual(third.map((s) => s.id));
  });
});

describe("orderAppsWithPinnedFirst", () => {
  it("places pinned apps first in pinned order, followed by remaining ready apps without duplicates", () => {
    const mail = app("mail-2", "Mail");
    const calendar = app("calendar-2", "Calendar");
    const slack = app("slack-2", "Slack");
    const tasks = app("tasks-2", "Tasks");
    const browser = app(LOCAL_BROWSER_APP_ID, "Browser");

    const ordered = orderAppsWithPinnedFirst(
      [slack, mail],
      [mail, calendar, slack, tasks, browser],
      false,
    );
    expect(ordered.map((entry) => entry.app)).toEqual([
      "slack-2",
      "mail-2",
      "calendar-2",
      "tasks-2",
    ]);

    const withBrowser = orderAppsWithPinnedFirst([slack, mail], [mail, calendar, browser], true);
    expect(withBrowser.map((entry) => entry.app)).toEqual([
      "slack-2",
      "mail-2",
      "calendar-2",
      LOCAL_BROWSER_APP_ID,
    ]);
  });
});
