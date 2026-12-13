import { describe, expect, it } from "vite-plus/test";
import {
  appActionApprovalHeadline,
  describeAppActionApproval,
  describeAppTool,
  isMailSend,
  needsReviewNotice,
  hidesCallText,
  readMailNotice,
  unlistedEvents,
  visibleText,
} from "./appActionApproval.ts";

describe("app activity", () => {
  const input = { app: "calendar", tool: "list-events" };
  it.each([
    "pending",
    "running",
    "inProgress",
    "waiting",
    "failed",
    "declined",
    "cancelled",
    "interrupted",
    "stopped",
  ])("does not report completed reads while %s", (status) => {
    expect(describeAppTool("agent_native_app_call", input, undefined, status)?.title).toBe(
      "Calendar · List events",
    );
  });
  it("honors a held or failed result even after the provider finishes", () => {
    for (const status of ["needs_approval", "held", "error"]) {
      expect(describeAppTool("agent_native_app_call", input, { status }, "completed")?.title).toBe(
        "Calendar · List events",
      );
    }
    expect(
      describeAppTool("agent_native_app_call", input, { status: "ok" }, "completed")?.title,
    ).toBe("Calendar · Listed events");
  });
});

describe("Team Chat draft approvals", () => {
  const first = { to: "Ari, Jr. in #support", text: "Ready?", answering: "Which day?" };
  const second = { to: "#ops", text: "A".repeat(230) + "\nFinal line.", answering: null };
  const request = {
    kind: "desktop_action",
    app: "team-chat",
    tool: "send-drafts",
    arguments: { operation: "send", drafts: [first, second] },
  } as const;

  it.each(["team-chat", "workspace:slack-2", "slack"])(
    "pairs every destination and full reply in order for %s",
    (app) => {
      const view = describeAppActionApproval({ ...request, app });
      expect(appActionApprovalHeadline({ ...request, app })).toBe("Send 2 replies");
      expect(view.headline).toBe("Send 2 replies");
      expect(view.details).toEqual([
        { label: "1. To", value: first.to },
        { label: "1. Answering", value: first.answering },
        { label: "1. Message", value: first.text },
        { label: "2. To", value: second.to },
        { label: "2. Message", value: second.text },
      ]);
    },
  );

  it("keeps the batch count and order when two drafts have the same destination", () => {
    const batch = {
      ...request,
      arguments: { operation: "send", drafts: [first, { ...second, to: first.to }] },
    };
    expect(describeAppTool("agent_native_app_call", batch)?.title).toBe(
      "Team Chat · Send 2 replies",
    );
    expect(describeAppActionApproval(batch).details.map(({ value }) => value)).toEqual([
      first.to,
      first.answering,
      first.text,
      first.to,
      second.text,
    ]);
  });

  it("keeps one reply unnumbered and reveals invisible characters", () => {
    const view = describeAppActionApproval({
      ...request,
      arguments: { operation: "send", drafts: [{ to: "A\u200dB", text: "hi\u202e!" }] },
    });
    expect(view.headline).toBe("Send 1 reply");
    expect(view.details).toEqual([
      { label: "To", value: "A[U+200D]B" },
      { label: "Message", value: "hi[U+202E]!" },
    ]);
  });

  it("does not present a partial list as the complete send", () => {
    const unreadable = {
      ...request,
      arguments: { operation: "send", drafts: [first, { text: "Missing destination" }] },
    };
    expect(describeAppActionApproval(unreadable).details).toEqual([]);
    expect(needsReviewNotice(unreadable)).toBe(true);
    expect(needsReviewNotice(request)).toBe(false);
  });

  it("describes undo separately and leaves other apps alone", () => {
    const undo = { ...request, arguments: { operation: "undo", draftIds: ["a", "b"] } };
    expect(appActionApprovalHeadline(undo)).toBe("Undo sending 2 replies");
    expect(describeAppActionApproval(undo).details).toEqual([]);
    expect(appActionApprovalHeadline({ ...request, app: "other" })).toBe("Send this item");
  });
});

describe("app approval summary privacy", () => {
  it("ignores recipient-like fields inside message bodies and metadata", () => {
    const request = {
      app: "mail",
      tool: "send-email",
      arguments: {
        body: { to: "PRIVATE MESSAGE", subject: "PRIVATE SUBJECT" },
        metadata: { to: "PRIVATE METADATA" },
      },
    };
    expect(appActionApprovalHeadline(request)).toBe("Send an email");
    expect(
      appActionApprovalHeadline({
        ...request,
        arguments: {
          operation: {
            type: "send",
            to: [{ name: "Steve", email: "steve@example.com" }],
            body: "PRIVATE MESSAGE",
          },
        },
      }),
    ).toBe("Send an email to Steve");
    expect(
      appActionApprovalHeadline({ app: "a".repeat(400), tool: "unknown", arguments: {} }).length,
    ).toBeLessThanOrEqual(200);
  });
});

describe("mail review notices", () => {
  it("keeps everything after the first blank line in the body", () => {
    const email = readMailNotice(
      "From: me@example.test\nBcc: archive@example.test\nSubject: Hi\n\nText\n\nTo: boss@example.test",
    );
    expect(email).toEqual({
      headers: [
        { name: "From", value: "me@example.test" },
        { name: "Bcc", value: "archive@example.test" },
        { name: "Subject", value: "Hi" },
      ],
      body: "Text\n\nTo: boss@example.test",
      missing: [],
    });
  });

  it.each([
    ["an unknown line", "From: a@example.test\nNote: approved\n\nHi"],
    ["a repeated header", "From: a@example.test\nTo: b@example.test\nTo: c@example.test\n\nHi"],
    ["headers out of order", "Subject: Hi\nTo: b@example.test\n\nHi"],
    ["plain prose", "This sends an email."],
  ])("refuses %s", (_case, notice) => {
    expect(readMailNotice(notice)).toBeNull();
  });

  it("reports absent and empty parts as missing", () => {
    expect(readMailNotice("From: a@example.test\nTo: \nSubject:")?.missing).toEqual([
      "To",
      "Subject",
      "Message",
    ]);
  });

  it("writes out characters that reorder or hide text", () => {
    expect(visibleText("a\u202Eb\u2066c\u200Bd\u0007e\u2028f\rg\r\nh\ti")).toBe(
      "a[U+202E]b[U+2066]c[U+200B]d[U+0007]e[U+2028]f[U+000D]g\nh\ti",
    );
    expect(visibleText("👩‍👧 é سلام")).toBe("👩‍👧 é سلام");
    expect(
      readMailNotice("From: a@example.test\nTo: b\u200Dc@example.test\nSubject: x\n\ny")
        ?.headers[1],
    ).toEqual({ name: "To", value: "b[U+200D]c@example.test" });
  });

  it.each([
    ["mail", "send-gmail-message", true],
    ["mail", "send-gmail-draft", true],
    ["mail", "schedule-gmail-send", true],
    ["ws-example:mail", "send-email", true],
    ["mail", "cancel-scheduled-gmail-send", false],
    ["mail", "manage-gmail-draft", false],
    ["chat", "send-message", false],
  ])("treats %s %s as a mail send: %s", (app, tool, expected) => {
    expect(isMailSend({ app, tool })).toBe(expected);
  });

  it("finds a message body nested under an object named message", () => {
    expect(
      describeAppActionApproval({
        kind: "desktop_action",
        app: "other",
        tool: "send-note",
        arguments: { message: { bodyText: "The text" } },
      }).details,
    ).toEqual([{ label: "Message", value: "The text" }]);
  });

  it.each([
    ["Delete A.\nand 3 more.", { count: 3 }],
    ["Delete A.\nand 12 more, 4 with guests.", { count: 12 }],
    ["Delete A.\nMove Laun…", { count: null }],
    ["Delete land 3 more.", null],
    ["and 3 more.\nDelete A.", null],
  ])("finds what an event notice leaves out of %j", (notice, expected) => {
    expect(unlistedEvents(notice)).toEqual(expected);
  });

  // Whether Approve is withheld when the text is hidden, and when there is no stored call to read.
  it.each([
    ["post-message", {}, [], true, true],
    ["reply-to-message", {}, [], true, true],
    ["send-drafts", { operation: "send" }, [], true, true],
    ["send-file", {}, [], true, true],
    ["edit-message", {}, [], true, true],
    ["message-member", {}, [], true, true],
    ["notify-team", {}, [], true, true],
    ["cancel-event-and-notify", {}, [], true, true],
    ["manage-gmail-draft", { operation: "send" }, [], true, true],
    ["publish-draft", {}, [], true, true],
    ["manage-draft", { operation: "publish" }, [], true, true],
    ["schedule-draft", {}, [], true, true],
    ["create-event", {}, ["a@example.test"], true, true],
    ["create-event", {}, [], true, false],
    ["rsvp-event", {}, [], true, true],
    ["create-channel", {}, [], true, false],
    ["set-status", {}, [], true, false],
    ["update-member-profile", {}, [], true, false],
    ["update-task", {}, [], true, false],
    ["save-draft", {}, [], false, false],
    ["manage-gmail-draft", { operation: "create" }, ["a@example.test"], false, false],
    ["delete-message", {}, [], false, false],
    ["cancel-scheduled-message", {}, [], false, false],
  ])("judges %s %j to %j: hidden %s, unread %s", (tool, args, recipients, hidden, unread) => {
    const request = { tool, arguments: args };
    expect(hidesCallText(request, recipients, { text: "Use token: [redacted]" })).toBe(hidden);
    expect(hidesCallText(request, recipients, undefined)).toBe(unread);
    expect(hidesCallText(request, recipients, { text: "Hi" })).toBe(false);
  });

  it.each([
    ["a caption", { filename: "plan.pdf", caption: "[redacted]" }, true],
    ["a subject", { subject: "[redacted]", body: "Hi" }, true],
    ["a title", { title: "[redacted]" }, true],
    ["a note", { eventId: "e1", note: "Use token: [redacted]" }, true],
    ["a name", { name: "[redacted]" }, true],
    ["a display name", { displayName: "[redacted]" }, true],
    ["a recipient", { to: ["a@example.test", "[redacted]"] }, true],
    ["an invited address", { inviteeEmail: "[redacted]" }, true],
    ["a named recipient", { attendees: [{ email: "[redacted]" }] }, true],
    ["a list under a text key", { content: [["Hi", "[redacted]"]] }, true],
    ["nested text", { message: { bodyText: "[redacted]" } }, true],
    ["an id", { draftId: "[redacted]", text: "Hi" }, false],
    ["an id beside nested text", { message: { threadId: "[redacted]", text: "Hi" } }, false],
    ["a setting", { accessToken: "[redacted]", text: "Hi" }, false],
  ])("finds words hidden from a person: %s", (_case, stored, expected) => {
    expect(hidesCallText({ tool: "post-message", arguments: {} }, [], stored)).toBe(expected);
  });
});
