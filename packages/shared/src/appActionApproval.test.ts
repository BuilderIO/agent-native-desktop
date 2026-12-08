import { describe, expect, it } from "vite-plus/test";
import {
  appActionApprovalHeadline,
  describeAppActionApproval,
  isMailSend,
  hidesSentText,
  reachesPeople,
  readMailNotice,
  unlistedEvents,
  visibleText,
} from "./appActionApproval.ts";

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

  it.each([
    ["post-message", {}, [], true],
    ["reply-to-message", {}, [], true],
    ["send-drafts", { operation: "send" }, [], true],
    ["send-file", {}, [], true],
    ["edit-message", {}, [], true],
    ["message-member", {}, [], true],
    ["notify-team", {}, [], true],
    ["manage-gmail-draft", { operation: "send" }, [], true],
    ["create-event", {}, ["a@example.test"], true],
    ["create-event", {}, [], false],
    ["manage-gmail-draft", { operation: "create" }, ["a@example.test"], false],
    ["delete-message", {}, [], false],
    ["update-task", {}, [], false],
  ])("says whether %s %j to %j reaches people: %s", (tool, args, recipients, expected) => {
    expect(reachesPeople({ tool, arguments: args }, recipients)).toBe(expected);
  });

  it.each([
    ["nothing readable", undefined, true],
    ["text", { text: "Use token: [redacted]" }, true],
    ["a caption", { filename: "plan.pdf", caption: "[redacted]" }, true],
    ["a subject", { subject: "[redacted]", body: "Hi" }, true],
    ["a recipient", { to: ["a@example.test", "[redacted]"] }, true],
    ["a named recipient", { attendees: [{ email: "[redacted]" }] }, true],
    ["a list under a text key", { content: [["Hi", "[redacted]"]] }, true],
    ["nested text", { message: { bodyText: "[redacted]" } }, true],
    ["an id", { draftId: "[redacted]", text: "Hi" }, false],
    ["an id beside nested text", { message: { threadId: "[redacted]", text: "Hi" } }, false],
    ["a setting", { accessToken: "[redacted]", text: "Hi" }, false],
  ])("finds words hidden from a send: %s", (_case, stored, expected) => {
    expect(hidesSentText(stored)).toBe(expected);
  });
});
