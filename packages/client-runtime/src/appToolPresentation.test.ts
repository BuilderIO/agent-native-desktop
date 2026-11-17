import { describe, expect, it } from "vite-plus/test";
import { describeAppTool } from "./appActionApproval.ts";

describe("app tool presentation", () => {
  it.each([
    ["agent_native_apps", {}, "Listed apps"],
    ["agent_native_app_tools", { app: "mail" }, "Mail · Looked up tools"],
    ["agent_native_tool_search", { query: "archive" }, "Searched app tools for “archive”"],
    ["agent_native_app_open", { app: "mail" }, "Mail · Showed inbox"],
    [
      "agent_native_app_open",
      { app: "mail", path: "/search/from%3Agithub.com" },
      "Mail · Opened search",
    ],
    ["agent_native_app_open", { app: "crm" }, "CRM · Showed app"],
    [
      "agent_native_app_open",
      { app: "app-id", appName: "My Calendar" },
      "My Calendar · Showed app",
    ],
    [
      "agent_native_app_call",
      { app: "tasks", tool: "list-trashed-issues" },
      "Tasks · Listed trashed issues",
    ],
    [
      "mcp__t3-code__agent_native_app_call",
      { app: "mail", tool: "getMessage" },
      "Mail · Got message",
    ],
    [
      "t3-code.agent_native_app_call",
      { app: "mail", tool: "search_messages" },
      "Mail · Searched messages",
    ],
    [
      "t3-code-thread_agent_native_app_call",
      { app: "tasks", tool: "find-issues" },
      "Tasks · Found issues",
    ],
    [
      "Running agent_native_app_call",
      { app: "tasks", tool: "count-issues" },
      "Tasks · Counted issues",
    ],
    [
      "agent_native_app_call",
      { app: "calendar", tool: "invite-event", arguments: { attendees: ["sam@example.com"] } },
      "Calendar · Invite sam@example.com to this event",
    ],
    [
      "agent_native_app_call",
      { app: "mail", tool: "send-email", arguments: { to: "sam@example.com" } },
      "Mail · Send an email to sam@example.com",
    ],
    ["agent_native_app_call", { app: "tasks", tool: "delete-issue" }, "Tasks · Delete this issue"],
    [
      "agent_native_app_call",
      { app: "tasks", tool: "frobnicateWidgets" },
      "Tasks · Frobnicate widgets",
    ],
    ...[undefined, null].map(
      (output) =>
        [
          "agent_native_app_call",
          { app: "calendar", tool: "manage-event", arguments: { operation: "create" } },
          "Calendar · Manage event",
          output,
          "completed",
        ] as const,
    ),
    ["agent_native_app_call", null, "App · App action"],
    ["agent_native_app_call", { app: "tasks", tool: "constructor" }, "Tasks · Constructor"],
    ["agent_native_app_open", { app: { secret: "hidden" } }, "App · Showed app"],
    ["agent_native_tool_search", { query: '{"secret":"hidden"}' }, "Searched app tools"],
    ["agent_native_tool_search", { query: { secret: "hidden" } }, "Searched app tools"],
  ] as const)(
    "describes %s from arguments",
    (name, input, title, output?: unknown, status?: string) => {
      expect(describeAppTool(name, input, output, status)?.title).toBe(title);
    },
  );

  it.each([
    [{ status: "ok" }, "Done"],
    [{ status: "opened" }, "Done"],
    [{ status: "connected" }, "Done"],
    [{ status: "needs_approval", kind: "desktop_action" }, "Waiting for your approval"],
    [{ status: "needs_approval", verificationUrl: "private" }, "Waiting for your approval"],
    [{ status: "needs_approval", kind: "action" }, "Waiting for the app's review"],
    [
      { status: "needs_approval", kind: "action", preCleared: true },
      "Waiting for the app's review",
    ],
    [{ status: "held" }, "Waiting for the app's review"],
    [{ status: "error", text: "Permission denied.\nTry again." }, "App action failed"],
    [{ isError: true, error: { message: "App unavailable" } }, "App action failed"],
    [{ status: "error", text: '{"secret":"hidden"}' }, "App action failed"],
    [
      { status: "error", text: 'Invalid action parameters. Received: {"issueId":"private-id"}' },
      "App action failed",
    ],
    [{ status: "error", message: "Issue private-id could not be found" }, "App action failed"],
    [{ apps: [] }, "Nothing found"],
    [{ tools: [1] }, "1 result"],
    [{ matches: [1, 2, 3] }, "3 results"],
    [{ status: "ok", structured: { issues: [] }, text: "never parse me" }, "Nothing found"],
    [{ structuredContent: { status: "ok", structured: { issues: [1, 2, 3] } } }, "3 results"],
    [{ status: "ok", structured: { results: new Array(100_000) } }, "100000 results"],
    [{ status: "ok", text: '{"issues":[]}' }, "Done"],
    ["{invalid JSON", null],
    [null, null],
  ])("summarizes only safe result metadata (%#)", (output, outcome) => {
    expect(describeAppTool("agent_native_app_call", {}, output)?.outcome).toBe(outcome);
  });

  it.each([
    ["pending", "Working…"],
    ["running", "Working…"],
    ["waiting", "Waiting"],
    ["completed", "Done"],
    ["failed", "App action failed"],
    ["declined", "Declined"],
    ["cancelled", "Stopped"],
    ["interrupted", "Stopped"],
  ])("handles lifecycle %s", (status, outcome) => {
    expect(describeAppTool("agent_native_apps", {}, undefined, status)?.outcome).toBe(outcome);
  });

  it.each(["apps", "app_tools", "tool_search", "app_call", "app_open"])(
    "keeps %s summaries independent of opaque provider text",
    (name) => {
      expect(
        describeAppTool(
          `agent_native_${name}`,
          {},
          [{ type: "text", text: '{"private":"data"}' }],
          "completed",
        )?.outcome,
      ).toBe("Done");
    },
  );

  it("does not read getters, stringify, or parse result text", () => {
    const hostile = Object.defineProperty({}, "app", {
      get() {
        throw new Error("getter");
      },
    });
    const output = {
      status: "ok",
      toJSON() {
        throw new Error("stringify");
      },
      get text() {
        throw new Error("text");
      },
    };
    expect(describeAppTool("agent_native_app_call", hostile, output)).toEqual({
      appName: "App",
      title: "App · App action",
      outcome: "Done",
    });
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(describeAppTool("agent_native_app_call", revoked.proxy, revoked.proxy)).toEqual({
      appName: "App",
      title: "App · App action",
      outcome: null,
    });
  });

  it("bounds user text and ignores unrelated tools", () => {
    expect(
      describeAppTool("agent_native_tool_search", { query: "x".repeat(10000) })?.title.length,
    ).toBeLessThan(200);
    expect(describeAppTool("shell", { app: "mail" })).toBeNull();
    expect(describeAppTool("agent_native_app_call_extra", {})).toBeNull();
  });
});
