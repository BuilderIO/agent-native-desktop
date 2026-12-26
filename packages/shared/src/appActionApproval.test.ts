import { describe, expect, it } from "vite-plus/test";
import {
  appActionApprovalHeadline,
  describeAppActionApproval,
  describeAppTool,
  isMailSend,
  needsReviewNotice,
  hidesCallText,
  readMailNotice,
  ownToolQuestion,
  ownToolSummary,
  questionDetails,
  splitApprovalSummaryDetail,
  summarizeAgentNativeToolCall,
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

describe("Docs activity after approval", () => {
  const describeCall = (tool: string, result: unknown, args: unknown = {}) =>
    describeAppTool(
      "mcp__t3-code__agent_native_app_call",
      { app: "content", tool, arguments: args },
      { structuredContent: result },
      "completed",
    );

  it("distinguishes a read, a schema check and a reviewed write on the same page", () => {
    const page = { id: "notes" };
    const saved = { status: "ok", structured: { page } };
    const tool = "update-content-page";
    expect(describeCall("get-content-page", saved)?.outcome).toBe("Read only");
    expect(
      describeCall(tool, { status: "error", structured: { tool, inputSchema: {} } }),
    ).toMatchObject({
      title: "Content · Update content page",
      outcome: "Checked requirements. No changes made.",
    });
    expect(describeCall(tool, { status: "needs_approval", kind: "action" })?.outcome).toBe(
      "Waiting for the app's review",
    );
    expect(describeCall(tool, { status: "error" })?.outcome).toBe("App action failed");
    expect(describeCall(tool, saved)?.title).toBe("Content · Updated content page");
    expect(describeCall(tool, undefined)).toMatchObject({
      title: "Content · Update content page",
      outcome: "Change unconfirmed",
    });
  });

  it("requires a matching page or row result without reading untrusted content", () => {
    const page = { id: "notes" };
    const result = { status: "ok", structured: { page } };
    expect(describeCall("update-content-page", result, { pageId: "other" })?.outcome).toBe(
      "Change unconfirmed",
    );
    expect(describeCall("create-content-page", result)?.title).toBe(
      "Content · Created content page",
    );
    const row = "create-content-database-row";
    expect(describeCall(row, result)?.outcome).toBe("Change unconfirmed");
    expect(describeCall(row, { status: "ok", structured: { row: { id: "row" } } })?.title).toBe(
      "Content · Created content database row",
    );
    expect(
      describeCall("update-content-page", {
        status: "ok",
        structured: {
          get page() {
            throw new Error("unexpected read");
          },
        },
      })?.outcome,
    ).toBe("Change unconfirmed");
  });

  it("preserves pending, interrupted, declined, pane failure and unrelated outcomes", () => {
    const name = "agent_native_app_call";
    const input = { app: "content", tool: "update-content-page" };
    expect(describeAppTool(name, input)?.outcome).toBeNull();
    for (const [state, outcome] of [
      ["running", "Working…"],
      ["interrupted", "Stopped"],
      ["declined", "Declined"],
    ] as const) {
      expect(describeAppTool(name, input, undefined, state)?.outcome).toBe(outcome);
    }
    const paneError = {
      status: "ok",
      structured: { page: { id: "notes" } },
      pane: { status: "error" },
    };
    expect(describeCall(input.tool, paneError)?.outcome).toBe("Saved; pane unavailable");
    expect(describeAppTool(name, { ...input, app: "other" }, undefined, "completed")?.outcome).toBe(
      "Done",
    );
  });

  it("does not count a conversion preview or unverified tasks as a saved edit", () => {
    const conversion = { status: "ok", structured: { conversion: { changed: 2 } } };
    const tool = "configure-content-database-property";
    expect(
      describeCall(tool, conversion, { operation: "change-type", dryRun: true })?.outcome,
    ).toBe("Preview only. No changes made.");
    expect(
      describeCall(tool, conversion, { operation: "change-type", dryRun: false })?.outcome,
    ).toBe("Done");
    const tasks = (verified: boolean) =>
      describeCall("append-content-checklist", {
        status: "ok",
        structured: { verified, appended: 2 },
      });
    expect(tasks(false)?.outcome).toBe("Change unconfirmed");
    expect(tasks(true)?.outcome).toBe("Checklist saved");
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

describe("summarizeAgentNativeToolCall and splitApprovalSummaryDetail", () => {
  it("names the target and action of a Mac app or update request", () => {
    for (const [input, summary] of [
      [
        { target: "installed", app: "figcraft", action: "status" },
        "Check version history for figcraft.",
      ],
      [
        { target: "installed", app: "t3", modId: "sidebar", action: "update" },
        "Update t3 (sidebar).",
      ],
      [{ target: "mac_app", action: "install" }, "Install the Mac app."],
      [{ target: "personal", app: "t3", action: "install" }, "Sync t3 privately across Macs."],
      [{ target: "personal", app: "t3", action: "restore" }, "Restore t3 from your account."],
      [{ target: "personal", app: "t3", action: "status" }, "Check private sync for t3."],
      [
        { target: "personal", app: "t3", action: "uninstall" },
        "Delete only the private copy of t3 from your account.",
      ],
      [{ target: "t3", action: "update" }, "Update T3."],
      [{ target: "mac_app", action: "open" }, "Open the Mac app."],
      [{ target: "t3_mods", action: "update" }, "Update T3 mods."],
      [{ target: "t3_build", action: "update" }, "Update the T3 build."],
      [{ target: "t3_upstream", action: "status" }, "Check the status of T3 from upstream."],
      [{ target: "desktop", action: "check" }, "Check for updates to Desktop."],
    ] as const)
      expect(summarizeAgentNativeToolCall("mcp__t3-code__agent_native_manage_app", input)).toBe(
        summary,
      );
  });

  it("summarizes the import verification by bare and provider-prefixed name only", () => {
    const summary = "Verify the imported local app preview.";
    expect(summarizeAgentNativeToolCall("agent_native_app_verify_import", {})).toBe(summary);
    expect(
      summarizeAgentNativeToolCall("mcp__t3-code__agent_native_app_verify_import", {
        projectId: "p1",
      }),
    ).toBe(summary);
    expect(summarizeAgentNativeToolCall("mcp__t3-code__agent_native_unknown_tool", {})).toBeNull();
    expect(summarizeAgentNativeToolCall("mcp__t3-code__verify_import", {})).toBeNull();
  });

  it("summarizes FigCraft, Excalidraw, PhotoCraft, and Docs/Mail tool approvals in plain language", () => {
    expect(
      summarizeAgentNativeToolCall("mcp__t3-code__agent_native_create_content", {
        target: "97710479-d4a3",
        elements: [
          { type: "frame", name: "Winter Cottage" },
          { type: "rectangle", name: "Door Step", width: 70, height: 8 },
          { type: "ellipse", name: "Pond", width: 100, height: 60 },
          { type: "ellipse", name: "Ornament", width: 20, height: 20 },
          { type: "text", text: "Hello" },
        ],
      }),
    ).toBe("Create 1 frame with 1 rectangle, 1 ellipse, 1 circle, 1 text item in the open app.");

    expect(
      summarizeAgentNativeToolCall("agent_native_create_content", {
        target: "board-1",
        elements: [
          { type: "rectangle", width: 80, height: 40 },
          { type: "ellipse", width: 60, height: 60 },
          { type: "diamond", width: 80, height: 80 },
          { type: "triangle", width: 80, height: 80 },
        ],
      }),
    ).toBe("Add 4 editable objects (1 rectangle, 1 circle, 1 diamond, 1 triangle) to the canvas.");

    expect(
      summarizeAgentNativeToolCall("mcp__t3-code__agent_native_edit_selection", {
        target: "sel-1",
        name: "Header",
        fill: "#22c55e",
        opacity: 0.5,
      }),
    ).toBe("Edit the selected object (rename, fill #22c55e, opacity 50%).");

    expect(
      summarizeAgentNativeToolCall("mcp__t3-code__agent_native_update_elements", {
        updates: [
          { id: "1", text: "A" },
          { id: "2", text: "B" },
        ],
      }),
    ).toBe("Update 2 elements in the open app.");

    expect(
      summarizeAgentNativeToolCall("mcp__t3-code__agent_native_set_canvas_background", {
        color: "#0f172a",
      }),
    ).toBe("Change the canvas background to #0f172a.");

    expect(summarizeAgentNativeToolCall("bash", { command: "rm -rf /tmp/x" })).toBeNull();
  });

  const headline = (question: string) => question.split("\n")[0];

  it("says Open only for a call that just opens the app", () => {
    const calls = [
      { type: "New words" },
      { click: "Subject", type: "New words" },
      { click: "Archive" },
      { path: "/settings" },
      { navigate: { threadId: "one", compose: "reply", body: "private words" } },
    ];
    for (const extra of calls) {
      const input = { app: "mail", ...extra };
      const question = ownToolQuestion("agent_native_app_open", input);
      expect(headline(question)).toBe("agent_native_app_open");
      expect(question).toContain(JSON.stringify(input));
      expect(summarizeAgentNativeToolCall("mcp__t3-code__agent_native_app_open", input)).toBe(
        "agent_native_app_open",
      );
    }
    expect(headline(ownToolQuestion("agent_native_app_open", { app: "mail" }))).toBe("Open Mail");
    expect(summarizeAgentNativeToolCall("agent_native_app_open", { app: "mail" })).toBe(
      "Open Mail",
    );
    // Cut off before its last argument.
    expect(
      splitApprovalSummaryDetail(
        'mcp__t3-code__agent_native_app_open: {"app":"mail","navigate":{"compose":"rep...',
      )?.summary,
    ).toBe("agent_native_app_open");
  });

  it("names a connected app's action and operation, with or without the app", () => {
    const call = (input: object) => ownToolQuestion("agent_native_app_call", input);
    const remove = { tool: "manage-event", arguments: { operation: "delete", title: "private" } };
    expect(call(remove)).toBe("manage-event: delete");
    expect(call({ app: "calendar", ...remove })).toBe("calendar · manage-event: delete");
    expect(
      call({
        app: "calendar",
        tool: "manage-event",
        arguments: { operation: "update", updates: [{ eventId: "one" }, { eventId: "two" }] },
      }),
    ).toBe("calendar · manage-event: update");
    expect(call({ tool: "manage-event", arguments: { operation: { type: "delete" } } })).toBe(
      "manage-event: delete",
    );
    expect(call({ tool: "manage-event", arguments: { operation: "get", action: "delete" } })).toBe(
      "manage-event: get, delete",
    );
    // Only words we know. Any other one could be private.
    for (const word of ["ProjectOrchid", "private words", "deleted"])
      expect(
        call({ tool: "manage-event", arguments: { operation: word, action: word, type: word } }),
      ).toBe("manage-event");
    expect(ownToolQuestion("agent_native_tabs", { action: "ProjectOrchid" }).split("\n")[0]).toBe(
      "agent_native_tabs",
    );
    expect(call({ tool: "not a name", arguments: {} })).toBe("agent_native_app_call");
  });

  it("uses our words only when every argument is one it knows", () => {
    const known: ReadonlyArray<readonly [string, object, string]> = [
      ["agent_native_apps", {}, "List your apps"],
      ["agent_native_screenshot", {}, "Take a picture of the open app"],
      ["agent_native_app_open", { app: "mail" }, "Open Mail"],
      ["agent_native_app_get", { app: "mail", action: "get" }, "Install Mail"],
      ["agent_native_app_get", { app: "mail", action: "open" }, "Open Mail"],
      ["agent_native_app_pin_to_dock", { app: "mail" }, "Pin Mail to the Dock"],
      ["app_get_state", {}, "Check this app"],
      ["app_list_mods", { app: "mail" }, "List the mods for Mail"],
      ["app_install_mod", { app: "mail", mods: ["one", "two"] }, "Install 2 mods in Mail"],
      ["app_remove_mod", { app: "mail", mods: ["one"] }, "Remove 1 mod from Mail"],
      ["app_rebuild_and_reload", { app: "mail" }, "Rebuild and reload Mail"],
    ];
    for (const [tool, input, words] of known) {
      expect(headline(ownToolQuestion(tool, input))).toBe(words);
      // Its own name, at most with the operation.
      const plain = new RegExp(`^${tool}(: (get|open))?$`);
      for (const extra of ["surprise", { compose: "reply" }, ["private words"], true, null])
        expect(headline(ownToolQuestion(tool, { ...input, unknown: extra }))).toMatch(plain);
      expect(headline(ownToolQuestion(tool, { ...input, app: { id: "mail" } }))).toMatch(plain);
    }
    expect(headline(ownToolQuestion("app_remove_mod", { app: "mail", mods: [] }))).toBe(
      "app_remove_mod",
    );
    expect(headline(ownToolQuestion("agent_native_app_get", { app: "mail" }))).toBe(
      "agent_native_app_get",
    );
    // Before a call reports its arguments, nobody knows what else it holds.
    expect(ownToolQuestion("agent_native_app_open")).toBe("agent_native_app_open");
    expect(ownToolQuestion("app_remove_mod")).toBe("Remove a mod");
  });

  it("says the same for every provider, and never leaves an argument out", () => {
    for (const [tool, input, words] of [
      ["app_remove_mod", { app: "mail", mods: ["one"] }, "Remove 1 mod from Mail"],
      ["app_remove_mod", { app: "mail", mods: ["one"], extra: true }, "app_remove_mod"],
      ["agent_native_app_get", { app: "mail", action: "get" }, "Install Mail"],
      ["agent_native_app_get", { query: "private words" }, "agent_native_app_get"],
      ["agent_native_app_pin_to_dock", { query: "private words" }, "agent_native_app_pin_to_dock"],
      ["agent_native_set_canvas_background", {}, "Change the canvas background in the open app."],
      ["t3_thread_send", { message: "private words" }, "t3_thread_send"],
    ] as const)
      expect(ownToolSummary(tool, input)).toBe(words);
    expect(ownToolSummary("app_remove_mod", {}, () => "Remove Layout\n\n{}")).toBe("Remove Layout");
  });

  it("keeps what someone wrote out of the question and shortens it in the details", () => {
    const words = "private words";
    for (const [tool, input] of [
      ["agent_native_create_content", { elements: [{ type: "frame", name: words }] }],
      ["agent_native_edit_selection", { name: words }],
      ["agent_native_app_open_recent", { query: words }],
    ] as const) {
      const question = ownToolQuestion(tool, input);
      expect(splitApprovalSummaryDetail(question)?.summary).not.toContain(words);
      expect(summarizeAgentNativeToolCall(tool, input)).not.toContain(words);
      expect(question).toContain(JSON.stringify(input));
    }
    // These arguments can hold private messages, a secret or a one-time confirmation.
    expect(ownToolQuestion("agent_native_app_call", { app: "mail", arguments: { words } })).toBe(
      "mail · agent_native_app_call",
    );
    expect(ownToolQuestion("t3_thread_send", { message: words })).toBe("t3_thread_send");
    expect(ownToolQuestion("app_open_publish_mod", { app: "mail", confirmation: words })).toBe(
      "app_open_publish_mod",
    );
    const details = questionDetails({ app: "mail", type: "x".repeat(600) });
    expect(JSON.parse(details)).toEqual({
      app: "mail",
      type: "x".repeat(500) + "… (100 more characters)",
    });
    expect(questionDetails({ mods: Array(2_000).fill("mod") })).toHaveLength(4_001);
  });

  it("splits summary+JSON, prefixed tool JSON, and raw app JSON while ignoring shell commands", () => {
    const structured =
      'Create 1 frame (House) with 2 rectangles in the open app.\n\n{\n  "target": "t-1",\n  "elements": []\n}';
    expect(splitApprovalSummaryDetail(structured)).toEqual({
      summary: "Create 1 frame (House) with 2 rectangles in the open app.",
      rawDetail: structured,
    });

    const docsRead =
      'Read only. This step won\'t edit Docs.\n\n{\n  "app": "content",\n  "tool": "get-content-page"\n}';
    expect(splitApprovalSummaryDetail(docsRead)?.summary).toBe(
      "Read only. This step won't edit Docs.",
    );

    const claudePrefixed = 'mcp__t3-code__agent_native_set_canvas_background: {"color":"#111827"}';
    expect(splitApprovalSummaryDetail(claudePrefixed)?.summary).toBe(
      "Change the canvas background to #111827.",
    );

    const rawMail = JSON.stringify(
      { app: "mail", tool: "send-email", arguments: { to: "a@example.com" } },
      null,
      2,
    );
    expect(splitApprovalSummaryDetail(rawMail)?.summary).toBe(
      "Mail · Send an email to a@example.com",
    );

    const truncatedCanvas = '{\n  "target": "97710479-d4a3",\n  "elements": [\n    { "type": "rect';
    expect(splitApprovalSummaryDetail(truncatedCanvas)?.summary).toBe(
      "Add editable objects to the canvas.",
    );

    expect(splitApprovalSummaryDetail("git status --short")).toBeNull();
    expect(splitApprovalSummaryDetail("npm run build && npm test")).toBeNull();
    expect(splitApprovalSummaryDetail("")).toBeNull();
  });
});
