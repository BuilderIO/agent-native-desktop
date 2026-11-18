import { describe, expect, it } from "@effect/vitest";

import {
  navigateArgsForWrite,
  writeResultPath,
  schemaPropertyNames,
  writeResultId,
} from "./appNavigate.ts";

describe("what a write shows", () => {
  it("reads the object id from structured data or the receipt", () => {
    expect(writeResultId({ id: "e1" }, "")).toBe("e1");
    expect(writeResultId(undefined, "Team sync (e2) is ready.")).toBe("e2");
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

  it("shows a mail draft in its thread, else in Drafts", () => {
    const draft = (args: Record<string, unknown>) =>
      navigateArgsForWrite({ app: "mail", tool: "manage-gmail-draft", args, id: "d1" });
    expect(draft({ operation: "create", threadId: "t9" })).toEqual({ threadId: "t9" });
    expect(draft({ operation: "create" })).toEqual({ view: "drafts" });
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

  it("lists a tool schema's properties", () => {
    expect(schemaPropertyNames({ properties: { a: {}, b: {} } })).toEqual(["a", "b"]);
    expect(schemaPropertyNames(null)).toBeUndefined();
  });
});
