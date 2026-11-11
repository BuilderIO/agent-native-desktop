import { describe, expect, it } from "vite-plus/test";

import { appActionAsksThePerson } from "./appActionApproval.ts";

describe("appActionAsksThePerson", () => {
  it.each([
    ["manage-gmail-thread", { operation: { type: "archive", threadIds: ["t1"] } }, false],
    ["manage-gmail-thread", { operation: { type: "set-label", change: "remove" } }, false],
    [
      "manage-gmail-thread",
      { operation: { type: "snooze", until: "2026-12-01T09:00:00Z" } },
      false,
    ],
    ["manage-gmail-thread", { operation: { type: "send" } }, true],
    ["batch-update", { operations: [{ type: "set-starred" }, { type: "trash" }] }, true],
    ["send-email", {}, true],
    ["sendDraft", { draftId: "d1" }, true],
    ["reply-to-thread", { body: "ok" }, true],
    ["create-draft", { to: ["a@example.com"], body: "send the deck" }, false],
    ["draft-reply", { threadId: "t1" }, false],
    ["delete-event", { id: "e1" }, true],
    ["update-task", { status: "done", title: "delete old branches" }, false],
    ["create-event", { title: "Sync", attendees: [] }, false],
    ["create-event", { title: "Sync", attendees: ["a@example.com"] }, true],
    ["share-document", { with: "a@example.com" }, true],
    ["ask_app", { message: "tidy my inbox" }, true],
  ])("%s %j asks: %s", (tool, args, expected) => {
    expect(appActionAsksThePerson(tool, args)).toBe(expected);
  });
});
