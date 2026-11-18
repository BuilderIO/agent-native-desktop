import { expect, it } from "vite-plus/test";
import { workspaceAppObjectUrl } from "./workspaceAppReveal";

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
