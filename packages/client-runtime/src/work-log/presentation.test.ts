import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { compactT3McpToolOutput } from "@t3tools/shared/toolOutput";

import {
  proactiveCardFromToolItem,
  workflowCardsFromToolItem,
  proactiveFeedItemIdFromToolItem,
  liveThoughtLine,
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupSummaryKind,
  toolItemForDisplay,
  workEntryAppTool,
  type WorkLogPresentationEntry,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
  workEntriesViewedImagePaths,
  workEntriesViewedImages,
  workEntryViewedImagePath,
} from "./presentation.js";

describe("workspace app tool groups", () => {
  const appEntry = (app: string, name: string): WorkLogPresentationEntry => ({
    id: `${app}-${name}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    tone: "tool",
    label: "Agent native app call",
    itemType: "dynamic_tool",
    toolLifecycleStatus: "completed",
    toolSource: { key: "mcp:t3-code", name: "t3 code", kind: "integration" },
    toolData: {
      toolName: name,
      input: { app, tool: "list-issues" },
      output: { status: "ok", structured: { issues: [1, 2] } },
    },
  });

  it.each(["approval_request", "user_input_request"] as const)(
    "keeps a %s with an app tool title out of app activity summaries",
    (itemType) => {
      const entry = appEntry("calendar", "t3-code_agent_native_app_call");
      expect(workEntryAppTool({ ...entry, itemType })).toBeNull();
    },
  );

  it.each([
    ["calendar", "manage-event", "create", "Calendar · Created event"],
    ["calendar", "manage-event", "update", "Calendar · Updated event"],
    ["tasks", "create-issue", undefined, "Tasks · Created issue"],
  ])("summarizes a combined write and pane result for %s", (app, tool, operation, summary) => {
    const entry = appEntry(app, "agent_native_app_call");
    const combined = {
      ...entry,
      toolData: {
        toolName: "agent_native_app_call",
        input: { app, tool, arguments: { operation }, show: "/item/{id}" },
        output: { status: "ok", pane: { app, screen: "New item" } },
      },
    };
    expect(summarizeToolGroup([combined])).toMatchObject({ summary, hasFailure: false });
    expect(
      workEntryAppTool({
        ...combined,
        toolData: {
          ...combined.toolData,
          output: { status: "ok", pane: { status: "error", code: "pane_not_available" } },
        },
      })?.outcome,
    ).toBe("Saved; pane unavailable");
    for (const status of ["error", "needs_approval"]) {
      const unwritten = workEntryAppTool({
        ...combined,
        toolData: { ...combined.toolData, output: { status, code: "paused" } },
      });
      expect(unwritten?.title).not.toBe(summary);
      expect(unwritten?.outcome).not.toBe("Done");
    }
  });

  it.each([
    "t3-code.agent_native_app_call",
    "mcp__t3-code__agent_native_app_call",
    "t3-code-thread_agent_native_app_call",
    "mcp__t3-code-thread__agent_native_app_call",
    "Running agent_native_app_call",
    "agent_native_app_call",
  ])("names app calls before their provider's integration source: %s", (name) => {
    const tasks = appEntry("tasks", name);
    expect(summarizeToolGroup([tasks])).toEqual({
      summary: "Tasks · Listed issues",
      hasFailure: false,
    });
    expect(summarizeToolGroup([tasks, tasks]).summary).toBe("Used Tasks");
    expect(summarizeToolGroup([tasks, appEntry("mail", name)]).summary).toBe("Used Tasks and Mail");
    expect(
      summarizeToolGroup([tasks, appEntry("mail", name), appEntry("calendar", name)]).summary,
    ).toBe("Used Tasks, Mail, and Calendar");
    expect(workEntryAppTool(tasks)?.outcome).toBe("2 results");
    const { toolSource: _source, ...unsourced } = tasks;
    expect(summarizeToolGroup([unsourced]).summary).toBe("Tasks · Listed issues");
    expect(
      summarizeToolGroup([
        {
          ...tasks,
          toolData: {
            server: "t3-code",
            tool: "agent_native_app_call",
            arguments: { app: "tasks", tool: "list-issues" },
          },
        },
      ]).summary,
    ).toBe("Tasks · Listed issues");
    expect(
      summarizeToolGroup([{ ...tasks, tone: "error", toolLifecycleStatus: "failed" }]).hasFailure,
    ).toBe(true);
    const nonApp = { ...tasks, toolData: { toolName: "other_tool" } };
    expect(summarizeToolGroup([nonApp]).summary).toBe("Used t3 code integration");
    expect(summarizeToolGroup([tasks, nonApp]).summary).toBe(
      "Used Tasks and used t3 code integration",
    );
  });
});

describe("liveThoughtLine", () => {
  it.each(["The area is 3 * 4 * 5 cubic units.", "Matching glob * and the * literal."])(
    "preserves literal markers in %s",
    (thought) => {
      expect(liveThoughtLine(thought)).toBe(thought);
    },
  );

  it("strips emphasis without removing spaced underscores", () => {
    expect(liveThoughtLine("*em* and _a b_ leave _ these _ alone.")).toBe(
      "em and a b leave _ these _ alone.",
    );
  });

  it.each([
    [
      "Use **bold**, ***both***, 这是**重点**内容 and **Read**/**Write**.",
      "Use bold, both, 这是重点内容 and Read/Write.",
    ],
    ["Use foo**bar**baz now.", "Use foobarbaz now."],
    [
      "Use **API**s, (**a note**) and **npm test**(ci) now.",
      "Use APIs, (a note) and npm test(ci) now.",
    ],
    ["Check **/usr/bin/** now.", "Check /usr/bin/ now."],
    ["Check **/usr/bin** now.", "Check /usr/bin now."],
    [
      "Check **/path with spaces/** now, then **/my dir/**.",
      "Check /path with spaces/ now, then /my dir/.",
    ],
    ["**Exploring apps/web/**\n\nI need to look at the rows.", "Exploring apps/web/"],
    ["Use **multiple\nlines** now.", "Use multiple lines now."],
    ["**Inspecting the repo\n\nCheck packages/**", "Inspecting the repo Check packages/**"],
    [
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
      "Compare **/*.ts, packages/**/src/**/*.ts, and dist/**.",
    ],
    [
      "Compare **/*.ts, **/foo/**, and dist/**, then verify **bold**/path and (a+b)**2 = 4.",
      "Compare **/*.ts, **/foo/**, and dist/**, then verify bold/path and (a+b)**2 = 4.",
    ],
    ["Ignore **\\node_modules and build\\** here.", "Ignore **\\node_modules and build\\** here."],
    [
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
      "Compute 2**3 = 8, (a+b)**(n-1), arr[i]**2, and 2 ** 3.",
    ],
    [
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
      "Square (a+b)**2 and (c)**(d), then f(**opts).",
    ],
    ["Redacted ****1234 here.", "Redacted ****1234 here."],
    ["Search `**/foo/**` and `2**3` next.", "Search **/foo/** and 2**3 next."],
    ["Check **the `**/*.ts` glob** in dist/** now.", "Check the **/*.ts glob in dist/** now."],
  ])("strips bold markers and keeps literal double asterisks in %j", (thought, expected) => {
    expect(liveThoughtLine(thought)).toBe(expected);
  });
});

function commandItem(
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "command_execution" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
    [{ output: `${"x".repeat(32_768)} command not found` }, false],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
      expect(JSON.stringify(toolItemForDisplay(structuredPayload))).not.toContain('"output":');
    },
  );

  it.each([
    "logs/app.log:12: Error: ENOENT: no such file or directory",
    "fixtures/ci.txt:3: Process exited with exit code 2",
  ])("trusts a zero exit code over failure text in the output and command: %s", (output) => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
      command: 'rg -n "ENOENT|exit code" logs fixtures',
      structuredPayload: commandItem({ output, exitCode: 0, outputIndicatesFailure: true }),
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail: "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(workEntryDisplayIndicatesToolFailure({ ...entry, detail: "File not found" })).toBe(true);
  });
});

describe("resolveWorkEntryToolPresentation", () => {
  it("shows returned MCP errors as failures even in the live activity row", () => {
    const entry: WorkLogPresentationEntry = {
      id: "clone",
      createdAt: "2026-09-19T00:00:00.000Z",
      tone: "tool",
      label: "T3-code.t3_project_clone",
      toolLifecycleStatus: "inProgress",
      itemType: "dynamic_tool",
      toolData: { output: { isError: true } },
    };
    expect(resolveWorkEntryToolPresentation(entry)?.displayName).toBe(
      "Failed to clone a repository",
    );
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(true);
    const childFailure = {
      ...entry,
      label: "T3-code.task_status",
      toolLifecycleStatus: "completed" as const,
      toolData: { output: { taskId: "child", status: "failed", summary: "command not found" } },
    };
    expect(workEntryDisplayIndicatesToolFailure(childFailure)).toBe(false);
  });
  it.each([
    "mcp__t3-code__preview_click",
    "mcp__t3_code__preview_click",
    "mcp__t3code__preview_click",
    "T3-code.preview_click",
    "t3-code · preview_click completed",
    "t3_code/preview_click",
    "preview_click",
  ])("recognizes browser tool names across providers: %s", (label) => {
    expect(resolveWorkEntryToolPresentation({ label })).toEqual({
      displayName: "Clicking in the preview browser",
      icon: "browser",
    });
  });

  it.each([
    ["mcp__t3-code__computer_screenshot", "Looking at your screen", "Looked at your screen"],
    ["mcp__t3-code__computer_run", "Controlling your computer", "Controlled your computer"],
  ])("presents %s on the computer surface", (label, running, completed) => {
    expect(resolveWorkEntryToolPresentation({ label }, "inProgress")).toEqual({
      displayName: running,
      icon: "computer",
    });
    expect(resolveWorkEntryToolPresentation({ label }, "completed")?.displayName).toBe(completed);
  });

  it("uses structured MCP identity when the provider supplies a custom title", () => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "Tool call complete",
        toolTitle: "Inspect the current page",
        toolData: { server: "t3-code", tool: "preview_snapshot", result: { title: "Example" } },
      }),
    ).toEqual({ displayName: "Taking a snapshot of the preview page", icon: "browser" });
  });

  it("names the reported outcome when it contradicts the row's verb", () => {
    const row = (tool: string, output: unknown) =>
      resolveWorkEntryToolPresentation({
        label: `T3-code.${tool}`,
        toolLifecycleStatus: "completed",
        toolData: { output: compactT3McpToolOutput(`t3-code.${tool}`, output) },
      })?.displayName;
    expect(row("pull_request_create", { number: 470, created: false })).toBe(
      "Found 1 open pull request",
    );
    expect(row("pull_request_create", { number: 470, created: true })).toBe(
      "Opened a pull request",
    );
    expect(row("ci_rerun", { number: 883, checks: [] })).toBe("Found no failed checks to re-run");
    expect(row("ci_rerun", { number: 883, checks: [{ name: "ci", rerun: true }] })).toBe(
      "Re-ran CI",
    );
    expect(row("pull_request_merge", { number: 1, state: "open" })).toBe(
      "Queued 1 pull request to merge",
    );
  });

  it("distinguishes pull request searches from unqueried lists in rows and groups", () => {
    const list: WorkLogPresentationEntry = {
      id: "pull-request-list",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "T3-code.pull_request_list",
      tone: "tool",
      itemType: "dynamic_tool",
      toolLifecycleStatus: "completed",
      toolData: { input: { state: "open" } },
    };
    const search = {
      ...list,
      id: "pull-request-search",
      toolData: { input: { query: "is:pr is:open gitlab" }, output: { pullRequests: [] } },
    };
    expect(resolveWorkEntryToolPresentation(list)?.displayName).toBe("Listed pull requests");
    expect(resolveWorkEntryToolPresentation(search)?.displayName).toBe("Searched pull requests");
    expect(
      resolveWorkEntryToolPresentation({
        ...search,
        toolData: { input: { args: search.toolData.input } },
      })?.displayName,
    ).toBe("Searched pull requests");
    expect(
      resolveWorkEntryToolPresentation({
        ...search,
        toolLifecycleStatus: "failed",
      })?.displayName,
    ).toBe("Failed to search pull requests");
    expect(summarizeToolGroup([search, { ...search, id: "second-query" }]).summary).toBe(
      "Searched pull requests 2 times",
    );
  });

  it("uses the summary's state only when the provider omitted a lifecycle status", () => {
    const entry = { label: "T3-code.preview_click" };
    expect(resolveWorkEntryToolPresentation(entry, "inProgress")?.displayName).toBe(
      "Clicking in the preview browser",
    );
    expect(resolveWorkEntryToolPresentation(entry, "completed")?.displayName).toBe(
      "Clicked in the preview browser",
    );
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "completed" }, "inProgress")
        ?.displayName,
    ).toBe("Clicked in the preview browser");
    expect(
      resolveWorkEntryToolPresentation({ ...entry, toolLifecycleStatus: "failed" }, "completed")
        ?.displayName,
    ).toBe("Failed to click in the preview browser");
  });

  it.each([
    ["https://github.com/acme/web/pull/7", "PR #7"],
    ["https://gitlab.com/acme/web/-/merge_requests/7", "MR #7"],
  ])("names a linked change request with its host's term (%s)", (url, target) => {
    expect(
      resolveWorkEntryToolPresentation({
        label: "T3-code.link_pull_request",
        toolLifecycleStatus: "completed",
        toolData: { arguments: { url } },
      })?.displayName,
    ).toMatch(new RegExp(` ${target}$`));
  });

  it("does not brand unknown tools or another server's matching tool name", () => {
    for (const label of [
      "mcp__github__preview_click",
      "t3-code.unknown_tool",
      "t3-code.toString",
      "Search files",
    ]) {
      expect(resolveWorkEntryToolPresentation({ label })).toBeNull();
    }
    expect(
      resolveWorkEntryToolPresentation({
        label: "preview_click",
        toolData: { server: "another-server", tool: "preview_click" },
      }),
    ).toBeNull();
  });
});

describe("proactiveCardFromToolItem", () => {
  const input = {
    kind: "calendar_glance",
    title: "Two meetings before noon",
    summary: "Standup, then the design review.",
    urgency: "normal",
    app: { appId: "calendar", path: "/day" },
  };
  const item = (overrides: Partial<Parameters<typeof proactiveCardFromToolItem>[0]> = {}) => ({
    toolName: "t3_share_with_user",
    input,
    output: { status: "delivered", message: "Shared." },
    status: "completed",
    ...overrides,
  });

  it("returns the card a bot shared", () => {
    expect(proactiveCardFromToolItem(item())?.title).toBe("Two meetings before noon");
  });

  it("shows a held card, which is in the feed and alerts later", () => {
    expect(proactiveCardFromToolItem(item({ output: { status: "held" } }))).not.toBeNull();
  });

  it("shows nothing for a card the server dropped", () => {
    expect(
      proactiveCardFromToolItem(item({ output: { status: "dropped", reason: "duplicate" } })),
    ).toBeNull();
  });

  it("shows nothing while the call is running or when its result is a failure", () => {
    expect(proactiveCardFromToolItem(item({ status: "running", output: undefined }))).toBeNull();
    expect(
      proactiveCardFromToolItem(item({ output: { isError: true, content: "nope" } })),
    ).toBeNull();
  });

  it("shows nothing for a card that does not match the contract", () => {
    expect(proactiveCardFromToolItem(item({ input: { ...input, title: "" } }))).toBeNull();
  });

  it("ignores other tools", () => {
    expect(proactiveCardFromToolItem(item({ toolName: "t3_thread_list" }))).toBeNull();
  });

  it("keeps the share status and item id across tool output compaction", () => {
    const wire = compactDynamicToolOutput({
      status: "delivered",
      itemId: "abc",
      message: "Shared.",
    });
    expect(wire).toEqual({ shareStatus: "delivered", shareItemId: "abc" });
    expect(proactiveCardFromToolItem(item({ output: wire }))).not.toBeNull();
    expect(proactiveFeedItemIdFromToolItem(item({ output: wire }))).toBe("abc");
    expect(
      proactiveFeedItemIdFromToolItem(item({ output: { status: "dropped", itemId: "abc" } })),
    ).toBeUndefined();
    expect(proactiveCardFromToolItem(item({ output: { shareStatus: "held" } }))).not.toBeNull();
    expect(proactiveCardFromToolItem(item({ output: {} }))).toBeNull();
  });

  it("keeps all discovery cards and feed IDs after tool output compaction", () => {
    const workflowCards = ["card-1", "card-2", "card-3"].map((itemId) => ({ itemId, card: input }));
    const output = compactDynamicToolOutput({
      content: [{ type: "text", text: JSON.stringify({ workflowCards }) }],
    });
    expect(
      workflowCardsFromToolItem(
        item({
          toolName: "t3-code.t3_share_workflow_suggestions",
          output,
        }),
      ),
    ).toEqual(workflowCards);
    expect(workflowCardsFromToolItem(item({ output }))).toBeUndefined();
  });

  it("reads the result an MCP envelope wraps", () => {
    const wrapped = {
      content: [{ type: "text", text: JSON.stringify({ status: "delivered", message: "ok" }) }],
    };
    expect(proactiveCardFromToolItem(item({ output: wrapped }))).not.toBeNull();
  });
});

describe("resolveViewedImageAsset", () => {
  it("requests the file the agent read when its name holds %, # or ?", () => {
    const path = "/Users/me/.grok/sessions/%2FUsers%2Fme%2Fproject/shot #1?/1.jpg";
    expect(
      resolveViewedImageAsset(path, { threadId: ThreadId.make("thread"), workspaceRoot: "/repo" }),
    ).toEqual({
      resource: { _tag: "media-file", threadId: ThreadId.make("thread"), path },
      alt: "1.jpg",
      srcFragment: "",
    });
  });

  it("still decodes a file URL", () => {
    expect(
      resolveViewedImageAsset("file:///repo/my%20shot.png", { threadId: ThreadId.make("thread") })
        ?.resource.path,
    ).toBe("/repo/my shot.png");
  });
});

describe("workEntryViewedImagePath", () => {
  it("withholds a Read's image preview until the Read has finished", () => {
    const read: WorkLogPresentationEntry = {
      id: "read",
      createdAt: "2026-01-01T00:00:00.000Z",
      label: "Read",
      tone: "tool",
      itemType: "dynamic_tool",
      viewedImagePath: "/repo/out/later3.png",
    };

    expect(workEntryViewedImagePath({ ...read, toolLifecycleStatus: "inProgress" })).toBeNull();
    expect(workEntryViewedImagePath({ ...read, toolLifecycleStatus: "completed" })).toBe(
      "/repo/out/later3.png",
    );
  });
});

describe("workEntriesViewedImages", () => {
  const read = (
    id: string,
    path: string,
    toolLifecycleStatus: NonNullable<WorkLogPresentationEntry["toolLifecycleStatus"]>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    viewedImagePath: path,
    toolLifecycleStatus,
  });

  it("marks an image pending until a Read of it finishes", () => {
    expect(
      workEntriesViewedImages([
        read("done", "/repo/a.png", "completed"),
        read("running", "/repo/b.png", "inProgress"),
        read("missing", "/repo/c.png", "failed"),
        read("again", "/repo/a.png", "inProgress"),
      ]),
    ).toEqual([
      { path: "/repo/a.png", pending: false },
      { path: "/repo/b.png", pending: true },
    ]);
    expect(
      workEntriesViewedImages([
        read("running", "/repo/b.png", "inProgress"),
        read("done", "/repo/b.png", "completed"),
      ]),
    ).toEqual([{ path: "/repo/b.png", pending: false }]);
  });

  it("orders the finished images like the strip shows them", () => {
    expect(
      workEntriesViewedImagePaths([
        read("first", "/repo/a.png", "inProgress"),
        read("other", "/repo/b.png", "completed"),
        read("again", "/repo/a.png", "completed"),
      ]),
    ).toEqual(["/repo/a.png", "/repo/b.png"]);
  });
});

it("distinguishes saved file globs from content searches in a tool group", () => {
  const search = (pattern: string, title: string): WorkLogPresentationEntry => ({
    id: pattern,
    createdAt: "2026-09-08T00:00:00.000Z",
    label: title,
    tone: "tool",
    itemType: "file_search",
    structuredPayload: { ...commandItem(), type: "file_search", pattern, title },
  });
  const glob = search("**/*.ts", "Searched files **/*.ts in src");
  const grep = search("files TODO", "Searched files TODO");

  expect(toolGroupSummaryKind([glob])).toBe("file-search");
  expect(toolGroupSummaryKind([grep])).toBe("code-search");
  expect(summarizeToolGroup([glob, grep]).summary).toBe("Searched files and searched code 1 time");
});

describe("summarizeToolGroup read counts", () => {
  const read = (id: string, filePath: string, offset?: number): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Read",
    tone: "tool",
    itemType: "dynamic_tool",
    toolTitle: "Read",
    toolLifecycleStatus: "completed",
    structuredPayload: {
      id: TurnItemId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
      type: "dynamic_tool",
      toolName: "Read",
      input: offset === undefined ? { file_path: filePath } : { file_path: filePath, offset },
    },
  });

  it("counts a file read in several chunks once, as edits do", () => {
    expect(
      summarizeToolGroup([
        read("a1", "/repo/src/a.ts"),
        read("a2", "/repo/src/a.ts", 200),
        read("b", "/repo/src/b.ts"),
      ]).summary,
    ).toBe("Read 2 files");
  });

  it("counts filenames that differ only by trailing whitespace as separate files", () => {
    expect(
      summarizeToolGroup([
        read("a", "report.txt"),
        read("b", "report.txt "),
        read("c", "report.txt "),
      ]).summary,
    ).toBe("Read 2 files");
  });
});

describe("summarizeToolGroup approvals", () => {
  const command: WorkLogPresentationEntry = {
    id: "command",
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "pwd",
    tone: "tool",
    itemType: "command_execution",
    command: "pwd",
    toolLifecycleStatus: "completed",
  };
  const approval: WorkLogPresentationEntry = {
    id: "approval",
    createdAt: "2026-11-27T00:00:00.000Z",
    label: "Approval requested",
    tone: "tool",
    itemType: "approval_request",
    requestKind: "command",
    toolLifecycleStatus: "completed",
  };

  it("does not count the approval for a step as a tool of its own", () => {
    expect(summarizeToolGroup([command, approval]).summary).toBe("Ran 1 command");
    expect(toolGroupSummaryKind([command, approval])).toBe("command");
  });

  it("still summarizes a group that only holds an approval", () => {
    expect(summarizeToolGroup([approval]).summary).toBe("Used 1 tool");
  });
});
