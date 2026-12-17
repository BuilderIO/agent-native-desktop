import { afterEach, expect, it, vi } from "vite-plus/test";
import { workspaceAppContext } from "./workspaceAppContext";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reads only the single active primary account for a scoped Calendar request", () => {
  const row = (
    accountId: string,
    connectionId: string,
    selected: boolean,
    calendarId = accountId,
  ) => ({
    id:
      "calendar-agenda-toggle-gcal_calendar_" +
      btoa(JSON.stringify({ accountId, calendarId, connectionId })),
    closest: () => ({ querySelector: () => (selected ? {} : null) }),
  });
  const rows = [
    row("other@example.test", "other", false),
    row("qa@example.test", "selected", true),
  ];
  vi.stubGlobal("document", {
    querySelector: () => null,
    querySelectorAll: (selector: string) =>
      selector.includes("calendar-agenda-toggle") ? rows : [],
  });
  expect(workspaceAppContext(true)).toMatchObject({
    accountEmail: "qa@example.test",
    connectionId: "selected",
  });
  expect(workspaceAppContext()).not.toHaveProperty("connectionId");
  expect(workspaceAppContext()).toMatchObject({ accountEmail: "qa@example.test" });
  rows.push(row("third@example.test", "second", true));
  expect(workspaceAppContext(true)).toEqual({});
  expect(workspaceAppContext()).not.toHaveProperty("accountEmail");
  rows.splice(0, rows.length, row("qa@example.test", "selected", false));
  expect(workspaceAppContext(true)).toEqual({});
  rows.splice(0, rows.length, row("qa@example.test", "selected", true, "shared@example.test"));
  expect(workspaceAppContext(true)).toEqual({});
  rows.splice(0, rows.length, row("qa@example.test", "", true));
  expect(workspaceAppContext(true)).toEqual({});
});
