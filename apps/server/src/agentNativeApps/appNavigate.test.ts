import { describe, expect, it } from "@effect/vitest";
import { parseAppCapabilityManifest } from "../../../../agent-native/shell/appCapabilityManifest.ts";

import {
  navigateArgsForWrite,
  manifestActionPath,
  appViewPolicy,
  searchResultView,
  writeResultPath,
  schemaPropertyNames,
  writeResultId,
} from "./appNavigate.ts";

describe("what a write shows", () => {
  it("reads the object id from structured data or the receipt", () => {
    expect(writeResultId({ id: "e1" }, "")).toBe("e1");
    expect(writeResultId(undefined, "Team sync (e2) is ready.")).toBe("e2");
    expect(
      writeResultId(undefined, '{"shown":true,"draft":{"id":"d2"}}\nBrowser tab: recent'),
    ).toBe("d2");
    expect(writeResultId({ page: { id: "p1" } }, "")).toBe("p1");
    expect(writeResultId({ id: 4 }, "saved")).toBeUndefined();
  });

  it("shows a calendar event on its day, from its own id or the one it was given", () => {
    const args = { operation: "create", startAt: "2026-11-17T09:00:00-08:00" };
    expect(navigateArgsForWrite({ app: "calendar", tool: "manage-event", args, id: "e1" })).toEqual(
      {
        view: "calendar",
        date: "2026-11-17",
        eventId: "e1",
      },
    );
    expect(
      navigateArgsForWrite({
        app: "calendar",
        tool: "manage-event",
        args: { operation: "update", eventId: "e5" },
        id: undefined,
      }),
    ).toEqual({ view: "calendar", eventId: "e5" });
  });

  it("shows nothing once the object is gone", () => {
    expect(
      navigateArgsForWrite({
        app: "calendar",
        tool: "manage-event",
        args: { operation: "delete", eventId: "e1" },
        id: "e1",
      }),
    ).toBeUndefined();
    expect(
      navigateArgsForWrite({
        app: "tasks",
        tool: "delete-issue",
        args: {},
        id: "i1",
        navigateProperties: ["issueId"],
      }),
    ).toBeUndefined();
  });

  it("opens the matching draft composer, preserving its reply thread", () => {
    const draft = (args: Record<string, unknown>) =>
      navigateArgsForWrite({ app: "mail", tool: "manage-gmail-draft", args, id: "d1" });
    expect(draft({ operation: "create", threadId: "t9" })).toEqual({
      draftId: "d1",
      threadId: "t9",
    });
    expect(draft({ operation: "create" })).toEqual({ draftId: "d1" });
    expect(draft({ operation: "delete" })).toBeUndefined();
  });

  it("matches any other app's write to the one id field of its navigate schema", () => {
    const show = (tool: string, navigateProperties: ReadonlyArray<string>) =>
      navigateArgsForWrite({ app: "tasks", tool, args: {}, id: "x1", navigateProperties });
    expect(show("create-issue", ["view", "issueId", "taskId"])).toEqual({ issueId: "x1" });
    expect(show("create-deck", ["view", "deckId", "slideNumber"])).toEqual({ deckId: "x1" });
    expect(show("create-document", ["path", "documentId", "databaseId"])).toEqual({
      documentId: "x1",
    });
    expect(show("create-draft", ["view", "id"])).toEqual({ id: "x1" });
    // No unique match, no guess.
    expect(show("save-thing", ["issueId", "deckId"])).toBeUndefined();
    expect(show("save-thing", ["issueId", "id"])).toBeUndefined();
    expect(show("create-issue", ["issueId", "issueTaskId"])).toBeUndefined();
    expect(
      navigateArgsForWrite({ app: "tasks", tool: "create-issue", args: {}, id: "x" }),
    ).toBeUndefined();
  });

  it("finds the in-app page a write's receipt links to", () => {
    const base = "https://labs.example.invalid/social";
    expect(writeResultPath("Saved. https://labs.example.invalid/social/drafts/d1 done", base)).toBe(
      "/drafts/d1",
    );
    expect(
      writeResultPath(
        "[Deck →](https://labs.example.invalid/social/_agent-native/open?app=x&to=%2Fdocs%2Fd2&deckId=d2)",
        base,
      ),
    ).toBe("/docs/d2");
    expect(writeResultPath("https://other.example.invalid/social/drafts/d1", base)).toBeUndefined();
    expect(writeResultPath("https://labs.example.invalid/socialx/drafts/d1", base)).toBeUndefined();
    expect(writeResultPath("no link", base)).toBeUndefined();
  });

  it("targets the edited or appended card rather than the containing deck", () => {
    const navigateProperties = ["deckId", "cardId"];
    expect(
      navigateArgsForWrite({
        app: "slides",
        tool: "patch-card",
        args: { id: "d1", cardId: "s2" },
        id: "d1",
        navigateProperties,
      }),
    ).toEqual({ deckId: "d1", cardId: "s2" });
    expect(
      navigateArgsForWrite({
        app: "slides",
        tool: "replace-deck",
        args: { id: "d1", cards: [{ id: "s1" }, { id: "s6" }] },
        id: "d1",
        navigateProperties,
      }),
    ).toEqual({ deckId: "d1", cardId: "s6" });
  });

  it("shows searches even when their data has no result links", () => {
    expect(
      searchResultView("meeting-notes", "list-meeting-notes", { search: "pricing & fees" }),
    ).toEqual({ path: "/search?q=pricing%20%26%20fees" });
    expect(searchResultView("content", "search-content-pages", { query: "onboarding" })).toEqual({
      search: "onboarding",
    });
    expect(
      searchResultView("content", "get-content-page", { query: "onboarding" }),
    ).toBeUndefined();
    expect(searchResultView("meeting-notes", "list-meeting-notes", {})).toBeUndefined();
    expect(searchResultView("meeting-notes", "get-meeting-list", {})).toBeUndefined();
    expect(searchResultView("clips", "get-meeting", {})).toBeUndefined();
    expect(searchResultView("clips", "get-recording-player-data", {})).toBeUndefined();
    expect(searchResultView("crm", "list-insights", {})).toBeUndefined();
    expect(searchResultView("crm", "get-meeting", { id: "m1" })).toBeUndefined();
    expect(searchResultView("crm", "get-meeting-list", { id: "folder-one" })).toBeUndefined();
  });

  it.each([
    ["analytics", "search-workspace", { text: "churn" }, { path: "/home", search: "churn" }],
    [
      "analytics",
      "list-connection-datasets",
      { connectionId: "builtin-sample-data" },
      { path: "/home/data/all/data-connection/builtin-sample-data" },
    ],
    ["analytics", "get-project", { projectId: "p1" }, { path: "/project/p1" }],
    ["meeting-notes", "list-meeting-action-items", {}, { path: "/action-items" }],
    ["meeting-notes", "get-meeting-list", { id: "folder one" }, { path: "/list/folder%20one" }],
    ["clips", "list-meetings", { view: "past" }, { path: "/meetings?tab=past" }],
    ["clips", "list-dictations", {}, { path: "/dictate" }],
    ["clips", "get-meeting", { id: "meeting one" }, { path: "/meetings/meeting%20one" }],
    ["clips", "get-recording-player-data", { recordingId: "clip one" }, { path: "/r/clip%20one" }],
    ["product-analytics", "list-insights", {}, { path: "/insights?tab=all" }],
    [
      "product-analytics",
      "list-insights",
      { projectId: 12 },
      { path: "/project/12/insights?tab=all" },
    ],
    ["crm", "list-tasks", {}, { path: "/tasks" }],
    ["brain", "get-indexing-overview", {}, { path: "/admin/indexing-status" }],
    ["brain", "get-indexing-status", {}, { path: "/admin/indexing-status" }],
    ["social", "list-drafts", { search: "pricing" }, { path: "/", search: "pricing" }],
    ["slides", "list-decks", { search: "onboarding" }, { path: "/", search: "onboarding" }],
  ])("shows %s %s in its matching view", (app, tool, args, expected) => {
    expect(searchResultView(app, tool, args)).toEqual(expected);
  });

  it("lists a tool schema's properties", () => {
    expect(schemaPropertyNames({ properties: { a: {}, b: {} } })).toEqual(["a", "b"]);
    expect(schemaPropertyNames(null)).toBeUndefined();
  });
});

it("uses a workspace app's declared read route and write policy", () => {
  const manifest = parseAppCapabilityManifest({
    id: "fleet",
    screens: { job: { show: "/jobs/:jobId", actions: ["get-job"] } },
    viewPolicy: { "get-job": "open", write: "keep" },
  });
  expect(manifestActionPath(manifest, "get-job", { jobId: "runner 22" })).toBe("/jobs/runner%2022");
  expect(manifestActionPath(manifest, "get-job", {})).toBeUndefined();
  expect(appViewPolicy(manifest, "ws-deadbeef:fleet", "get-job", false)).toBe("open");
  expect(appViewPolicy(manifest, "ws-deadbeef:fleet", "move-job", true)).toBe("keep");
});
