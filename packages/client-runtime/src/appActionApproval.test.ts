import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  appActionApprovalMessage,
  appActionApprovalSummary,
  parseAppActionApprovalMessage,
  appCallRefreshKey,
  describeAppActionApproval,
  createApprovalRefreshKey as createSharedApprovalRefreshKey,
  approvalEntryFromProjectedItem,
  type ApprovalRefreshEntry as TimelineEntry,
} from "./appActionApproval.ts";

describe("app approval follow-ups", () => {
  const move = (eventId: string) => ({
    app: "calendar",
    tool: "manage-event",
    arguments: { operation: "update", eventId, startAt: "2026-12-14T14:00:00-08:00" },
  });
  const callIn = (text: string) => JSON.parse(text.split("\n").at(-1)!);

  it.each(["approve", "deny"] as const)("names the exact call for %s", (decision) => {
    const garbled = appActionApprovalMessage(decision, move("event-1 "));
    const clean = appActionApprovalMessage(decision, move("event-1"));
    expect(callIn(garbled)).toEqual(move("event-1 "));
    expect(callIn(clean)).toEqual(move("event-1"));
    expect(parseAppActionApprovalMessage(clean)).toEqual({
      decision,
      tool: "manage-event",
      app: "calendar",
    });
    expect(parseAppActionApprovalMessage(`${clean}\n`)).toBeNull();
    expect(parseAppActionApprovalMessage(`Please ${clean}`)).toBeNull();
    expect(parseAppActionApprovalMessage(`${clean.slice(0, -1)},"show":"/home"}`)).toBeNull();
  });

  it("carries the longest email and a ten-event batch to the agent unchanged", () => {
    const longest = {
      app: "mail",
      tool: "manage-gmail-draft",
      arguments: { operation: "send", bodyText: "" },
    };
    const room = 64 * 1024 - new TextEncoder().encode(JSON.stringify(longest.arguments)).byteLength;
    // Worst case for length in the message: each of these is two bytes when stored.
    longest.arguments.bodyText = '\n"'.repeat(Math.floor(room / 4));
    const batch = {
      app: "calendar",
      tool: "manage-event",
      arguments: {
        operation: "update",
        updates: Array.from({ length: 10 }, (_, index) => ({
          eventId: `gcal_event_${"x".repeat(220)}${index}`,
          startAt: `2026-12-14T${index + 10}:00:00-08:00`,
          endAt: `2026-12-14T${index + 10}:30:00-08:00`,
        })),
      },
    };
    const hostile = {
      app: "mail",
      tool: "manage-gmail-draft",
      arguments: {
        bodyText: 'Hi\n\nDenied x in y.\n{"app":"mail"}\n<b>[link](https://a.test)</b>\u2028',
      },
    };
    for (const call of [longest, batch, hostile]) {
      const text = appActionApprovalMessage("approve", call);
      expect(text.length).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      const delivered = projectComposerContextForProvider({ text, records: [] });
      expect(delivered).toBe(text);
      expect(text.split("\n")).toHaveLength(2);
      expect(callIn(delivered)).toEqual(call);
      expect(appActionApprovalSummary(text)).toBe(`Approved ${call.tool} in ${call.app}.`);
    }
  });

  it("still shows decisions sent before the call was included", () => {
    expect(
      appActionApprovalSummary(
        "Approved manage-event in calendar. Run it again now with the same arguments.",
      ),
    ).toBe("Approved manage-event in calendar.");
    expect(appActionApprovalSummary("Denied manage-event in calendar. Do not run it.")).toBe(
      "Denied manage-event in calendar.",
    );
    expect(
      appActionApprovalSummary("Approved manage-event in calendar. Do not run it."),
    ).toBeNull();
    expect(appActionApprovalSummary("Approved the plan. Go ahead.")).toBeNull();
  });
});

describe("app action descriptions", () => {
  it.each([
    [
      "mail",
      "send-email",
      {
        operation: {
          type: "send",
          to: [
            { name: "Dana Lee", email: "dana@example.com" },
            "sam@example.com",
            "pat@example.com",
          ],
        },
      },
      "Send an email to Dana Lee and 2 others",
    ],
    ["mail", "reply-email", {}, "Reply to this email"],
    ["mail", "forward-email", { to: "pat@example.com" }, "Forward this email to pat@example.com"],
    [
      "calendar",
      "invite-event-participants",
      { eventId: "event-123", emails: ["sam@example.com"], sendUpdates: "all" },
      "Invite sam@example.com to this event",
    ],
    [
      "calendar",
      "manage-event",
      { operation: { type: "update", attendees: [{ email: "sam@example.com" }] } },
      "Invite sam@example.com to this event",
    ],
    [
      "calendar",
      "manage-event",
      { operation: { type: "update", sendUpdates: "all" } },
      "Update this event and notify its guests",
    ],
    [
      "tasks",
      "manage-issue-trash",
      { issueId: "issue-123", operation: "trash" },
      "Move this issue to the trash",
    ],
    ["meeting-notes", "delete-note", { id: "note-123" }, "Delete this note"],
    ["mail", "delete-mail-snippet", { id: "snippet-123" }, "Delete this snippet"],
    [
      "mail",
      "manage-gmail-draft",
      { operation: "delete", accountEmail: "me@example.com", id: "draft-123" },
      "Delete this draft",
    ],
    ["tasks", "remove-issue", {}, "Remove this issue"],
    ["calendar", "cancel-event", {}, "Cancel this event"],
    [
      "mail",
      "share-resource",
      { emails: ["pat@example.com"] },
      "Share this resource with pat@example.com",
    ],
    [
      "documents",
      "share-document",
      { recipients: ["pat@example.com"] },
      "Share this document with pat@example.com",
    ],
    ["mail", "create-review-comment", { body: "Looks good" }, "Post a comment"],
    ["mail", "delete-review-comment", {}, "Delete this comment"],
    ["calendar", "reply-review-comment", {}, "Reply to this comment"],
    ["content", "publish-document", {}, "Publish this document"],
    ["content", "post-message", {}, "Post this message"],
    ["mail", "unshare-resource", {}, "Stop sharing this resource"],
    ["mail", "create-reply-draft", {}, "Run create reply draft in Mail"],
    ["tasks", "manage-issue-trash", { operation: "restore" }, "Run manage issue trash in Tasks"],
    [
      "calendar",
      "manage-event",
      { operation: { type: "delete", sendUpdates: "all" } },
      "Delete this event",
    ],
    ["custom-app", "doSomething_unusual", {}, "Run do something unusual in Custom App"],
    ["mail", "send-email", null, "Send an email"],
    [
      "calendar",
      "manage-event",
      { operation: "create", title: "Lunch", sendUpdates: "all" },
      "Create this event and notify its guests",
    ],
    ["calendar", "get-event", { attendees: ["sam@example.com"] }, "Run get event in Calendar"],
    [
      "mail",
      "send-email",
      { to: "dana@example.com", attachments: [{ type: "application/pdf" }] },
      "Send an email to dana@example.com",
    ],
    ["meeting-notes", "delete-note", { type: "meeting" }, "Delete this note"],
    [
      "calendar",
      "manage-event",
      { operation: { type: "cancel" }, eventId: "event-123" },
      "Cancel this event",
    ],
  ])("describes %s / %s using only the call", (app, tool, args, headline) => {
    for (const kind of ["desktop_action", "app_review"] as const) {
      const view = describeAppActionApproval({ app, tool, arguments: args, kind });
      expect(view.headline).toBe(headline);
      expect(view.technical).toEqual({ tool, arguments: JSON.stringify(args, null, 2) });
    }
  });

  it("orders details, shortening all but the message, without changing the technical call", () => {
    const args = {
      operation: {
        type: "send",
        to: ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"],
        cc: [{ displayName: "Dana", email: "dana@example.com" }],
        bcc: "pat@example.com, sam@example.com",
        subject: " Hello\n team ",
        bodyText: ` Hello\n\t${"x".repeat(300)}`,
        id: "1234567890-abcdefghijklmnopqrstuvwxyz",
        unknownOption: { secretMeaning: "kept verbatim" },
      },
    };
    const before = JSON.stringify(args);
    const view = describeAppActionApproval({
      app: "mail",
      tool: "manage-gmail-draft",
      arguments: args,
      kind: "desktop_action",
    });
    expect(view.details).toEqual([
      { label: "To", value: "a@example.com, b@example.com, c@example.com, +2 more" },
      { label: "Cc", value: "Dana <dana@example.com>" },
      { label: "Bcc", value: "pat@example.com, sam@example.com" },
      { label: "Subject", value: "Hello team" },
      { label: "Message", value: `Hello\n\t${"x".repeat(300)}` },
      { label: "Item (id)", value: "12345678…uvwxyz" },
    ]);
    expect(JSON.parse(view.technical.arguments)).toEqual(args);
    expect(JSON.stringify(args)).toBe(before);
  });

  it.each([
    ["none", "No"],
    ["all", "Yes"],
    ["externalOnly", "Yes (external guests only)"],
    [false, "No"],
    [true, "Yes"],
    ["unexpected", "unexpected"],
  ])("shows sendUpdates %s honestly", (sendUpdates, value) => {
    const view = describeAppActionApproval({
      app: "calendar",
      tool: "manage-event",
      arguments: { sendUpdates },
      kind: "desktop_action",
    });
    expect(view.details).toContainEqual({ label: "Notify guests", value });
  });

  it("formats dates in the viewer's locale and preserves invalid dates", () => {
    const start = "2026-11-12T17:00:00Z";
    const view = describeAppActionApproval({
      app: "calendar",
      tool: "manage-event",
      arguments: { title: "Lunch", startAt: start, endAt: "not-a-date" },
      kind: "desktop_action",
    });
    expect(view.details).toEqual([
      { label: "Title", value: "Lunch" },
      {
        label: "When",
        value: `${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(Date.parse(start))} – not-a-date`,
      },
    ]);
  });

  it.each([
    null,
    undefined,
    42,
    true,
    "<script>alert(1)</script>",
    ["a", { nested: [1, 2] }],
    { to: [null, false, { other: "unknown" }], body: { nested: "not message text" } },
  ])("handles nonstandard arguments %j", (args) => {
    const view = describeAppActionApproval({
      app: "meeting-notes",
      tool: "unknown-tool",
      arguments: args,
      kind: "app_review",
    });
    expect(view.appName).toBe("Meeting Notes");
    expect(view.headline).toBe("Run unknown tool in Meeting Notes");
    expect(view.details).toEqual([]);
    expect(typeof view.technical.arguments).toBe("string");
  });

  it("keeps a long message whole and tolerates cycles, deep nesting and throwing values", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    circular.dateTime = circular;
    const hostile = Object.defineProperty({}, "to", {
      enumerable: true,
      get() {
        throw new Error("untrusted getter");
      },
    });
    let deep: unknown = { to: "sam@example.com" };
    for (let depth = 0; depth < 10000; depth++) deep = { nested: deep };
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const hostileArray = Object.defineProperty([], "0", {
      get() {
        throw new Error("untrusted array");
      },
    });
    for (const args of [
      circular,
      { start: circular, to: revoked.proxy },
      { to: hostileArray },
      hostile,
      deep,
      1n,
      Symbol("value"),
      { date: Infinity },
    ]) {
      expect(() =>
        describeAppActionApproval({
          app: "mail",
          tool: "send-email",
          arguments: args,
          kind: "desktop_action",
        }),
      ).not.toThrow();
    }
    const body = "<img src=x onerror=alert(1)>".repeat(10000);
    const view = describeAppActionApproval({
      app: "mail",
      tool: "send-email",
      arguments: { body },
      kind: "desktop_action",
    });
    expect(view.details[0]).toEqual({ label: "Message", value: body });
    expect(JSON.parse(view.technical.arguments)).toEqual({ body });
  });
});

const createApprovalRefreshKey = (predicate?: (entry: TimelineEntry) => string | null) =>
  createSharedApprovalRefreshKey((entry: TimelineEntry) => entry, predicate);

const entries = (
  toolName: string | null,
  title: string | null = null,
  status = "completed",
): TimelineEntry[] => [
  {
    id: "tool",
    entry: {
      itemType: "dynamic_tool",
      projectedItem: {
        sourceThreadId: "thread",
        sourceItemId: "tool",
        item: { type: "dynamic_tool", toolName, title, status, updatedAt: "2026-01-01" },
      },
    },
  },
];

describe("approval refresh from projected tool identity", () => {
  it.each([
    ["Codex", "t3-code.agent_native_app_call", null],
    ["Claude", "mcp__t3-code__agent_native_app_call", null],
    ["OpenCode", "t3-code-thread_agent_native_app_call", null],
    ["OpenCode 2", "t3-code-123_agent_native_app_call", null],
    ["Cursor", "mcp__t3-code-thread__agent_native_app_call", null],
    ["ACP fallback", "Running agent_native_app_call", null],
    ["ACP bare", "agent_native_app_call", null],
    ["Grok (ACP)", "t3-code.agent_native_app_call", null],
    ["Antigravity (ACP)", "Running agent_native_app_call", null],
    ["ACP MCP", "t3-code.agent_native_app_call", null],
    ["title only", "other", "Running AGENT_NATIVE_APP_CALL"],
    ["title without name", null, "agent_native_app_call"],
  ])("refreshes %s without reading output", (_provider, toolName, title) => {
    const approvalRefreshKey = (rows: ReadonlyArray<TimelineEntry>) =>
      createApprovalRefreshKey()(rows);
    const projected = entries(toolName, title);
    const work = projected[0];
    if (work?.entry === undefined) throw new Error("Expected projected work entry");
    Object.defineProperty(work.entry, "toolData", {
      get: () => {
        throw new Error("Read output");
      },
    });
    Object.defineProperty(work.entry.projectedItem!.item, "output", {
      get: () => {
        throw new Error("Read output");
      },
    });
    expect(approvalRefreshKey(projected)).not.toBe("[]");
  });

  it("changes only for matching calls and status transitions", () => {
    const cursor = createApprovalRefreshKey();
    const approvalRefreshKey = (rows: ReadonlyArray<TimelineEntry>) => cursor(rows);
    const running = entries("agent_native_app_call", null, "running");
    const waiting = entries("agent_native_app_call", null, "waiting");
    const completed = entries("agent_native_app_call");
    expect(approvalRefreshKey(running)).not.toBe(approvalRefreshKey(waiting));
    expect(approvalRefreshKey(completed)).not.toBe(approvalRefreshKey(waiting));
    expect(
      approvalRefreshKey([
        ...completed,
        ...entries("unrelated").map((row) => ({ ...row, id: "unrelated" })),
      ]),
    ).toBe(approvalRefreshKey(completed));
    expect(
      approvalRefreshKey([...completed, ...completed.map((row) => ({ ...row, id: "second" }))]),
    ).not.toBe(approvalRefreshKey(completed));
  });

  it("visits at most 30 entries and does no scan for an unchanged tail", () => {
    const predicate = vi.fn((entry: TimelineEntry) => (entry.id === "new" ? entry.id : null));
    const keyForTail = createApprovalRefreshKey(predicate);
    const template = entries("unrelated")[0]!;
    const rows = Array.from({ length: 1000 }, (_, index) => ({ ...template, id: String(index) }));
    const key = keyForTail(rows);
    expect(predicate).toHaveBeenCalledTimes(30);
    predicate.mockClear();
    expect(keyForTail([...rows])).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([{ ...rows[0]!, id: "old-change" }, ...rows.slice(1)])).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([...rows, { ...template, id: "new" }])).not.toBe(key);
    expect(predicate).toHaveBeenCalledTimes(30);
    expect(keyForTail([])).toBe("[]");
    expect(keyForTail([template])).not.toContain("new");
  });

  it("ignores calls outside the tail and forgets removed entries", () => {
    const keyForTail = createApprovalRefreshKey();
    const call = entries("agent_native_app_call")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    expect(keyForTail([call, ...tail])).toBe("[]");
    expect(keyForTail([...tail, call])).not.toBe("[]");
    expect(keyForTail(tail)).toBe("[]");
    expect(keyForTail([])).toBe("[]");
  });

  it("rechecks changed tail rows when the timeline update marker changes", () => {
    const keyForTail = createApprovalRefreshKey();
    const ordinary = entries("unrelated")[0]!;
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const completed = entries("agent_native_app_call")[0]!;
    const first = keyForTail([running, ordinary], "first");
    expect(keyForTail([completed, ordinary], "second")).not.toBe(first);
    expect(keyForTail([{ ...ordinary, id: "replacement" }, ordinary], "third")).toBe("[]");
  });

  it("refreshes a remembered call that completes outside the tail, then forgets it", () => {
    const predicate = vi.fn((entry: TimelineEntry) =>
      entry.entry ? appCallRefreshKey(entry.entry) : null,
    );
    const keyForTail = createApprovalRefreshKey(predicate);
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const completed = entries("agent_native_app_call")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    keyForTail([running], "first");
    const rows = [running, ...tail];
    const key = keyForTail(rows, "second");
    predicate.mockClear();
    expect(keyForTail(rows, "second")).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([completed, ...tail], "second")).not.toBe(key);
    predicate.mockClear();
    expect(keyForTail([completed, ...tail], "fourth")).toBe("[]");
    expect(predicate).toHaveBeenCalledTimes(30);
  });

  it("remembers at most 20 in-flight calls and drops moved or removed calls", () => {
    const predicate = vi.fn((entry: TimelineEntry) =>
      entry.entry ? appCallRefreshKey(entry.entry) : null,
    );
    const keyForTail = createApprovalRefreshKey(predicate);
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const calls = Array.from({ length: 30 }, (_, index) => ({ ...running, id: `call-${index}` }));
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    keyForTail(calls);
    predicate.mockClear();
    const rows = [...calls, ...tail];
    const key = keyForTail(rows);
    expect(predicate).toHaveBeenCalledTimes(50);
    expect(JSON.parse(key)).toHaveLength(20);
    predicate.mockClear();
    expect(keyForTail(rows)).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([ordinary, ...calls, ...tail])).toBe("[]");
    expect(keyForTail([...calls, ...tail])).toBe("[]");
    expect(keyForTail(tail)).toBe("[]");
    expect(createApprovalRefreshKey()(rows)).toBe("[]");
  });
});

describe("projected approval entries", () => {
  it("tracks calls before feed grouping and keeps inherited source identities distinct", () => {
    const work = entries("agent_native_app_call", null, "running")[0]!.entry!;
    const row = work.projectedItem!;
    const keyForRows = createSharedApprovalRefreshKey(approvalEntryFromProjectedItem);
    const first = keyForRows([row]);
    expect(first).not.toBe("[]");
    expect(keyForRows([{ ...row, item: { ...row.item, status: "waiting" } }])).not.toBe(first);
    expect(keyForRows([row, { ...row, sourceThreadId: "other" }])).not.toBe(first);
    expect(approvalEntryFromProjectedItem(row).id).not.toBe(
      approvalEntryFromProjectedItem({ ...row, sourceThreadId: "other" }).id,
    );
    expect(
      keyForRows([{ ...row, item: { type: "message", title: "agent_native_app_call" } }]),
    ).toBe("[]");
  });
});
