import { workspaceAppEntries } from "@agent-native/shell";
import { MessageId, RunId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import { postTurnAppViewsByMessage } from "./PostTurnAppView.logic";

function fixture() {
  const entries = workspaceAppEntries();
  const mail = entries.find((entry) => entry.appId === "mail") ?? entries[0]!;
  const tasks = entries.find((entry) => entry.appId === "tasks") ?? entries[1] ?? mail;

  const message = (
    id: string,
    role: "assistant" | "user",
    runId: string,
    streaming = false,
  ): TimelineEntry => ({
    id,
    kind: "message",
    createdAt: "2026-11-23T00:00:00Z",
    message: {
      id: MessageId.make(id),
      role,
      runId: RunId.make(runId),
      text: "answer",
      streaming,
      createdAt: "2026-11-23T00:00:00Z",
      updatedAt: "2026-11-23T00:00:00Z",
    },
  });

  const tool = (
    id: string,
    toolName: string,
    runId: string,
    input: unknown,
    output: unknown,
    overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
  ): TimelineEntry => ({
    id,
    kind: "work",
    createdAt: "2026-11-23T00:00:00Z",
    entry: {
      id,
      createdAt: "2026-11-23T00:00:00Z",
      tone: "tool",
      label: toolName,
      structuredPayload: {
        id: TurnItemId.make(id),
        type: "dynamic_tool",
        toolName,
        runId: RunId.make(runId),
        status: "completed",
        input,
        output,
        ...overrides,
      } as OrchestrationV2TurnItem,
    },
  });

  return { entries, mail, tasks, message, tool };
}

it("picks the final navigated or mutated app URL for each completed assistant turn", () => {
  const { entries, mail, tasks, message, tool } = fixture();
  const inboxUrl = `${mail.url}/home?destination=mail&split=important`;
  const splitUrl = `${mail.url}/home?destination=mail&split=github-bot-notifications`;
  const taskUrl = `${tasks.url}/issue/T-42`;

  const timeline: TimelineEntry[] = [
    message("u1", "user", "run-1"),
    tool(
      "t1",
      "mcp__t3__agent_native_app_open",
      "run-1",
      { app: mail.appId, path: "/home?destination=mail&split=important" },
      { appView: { app: mail.appId, url: inboxUrl } },
    ),
    message("a1-interim", "assistant", "run-1"),
    tool(
      "t2",
      "mcp__t3__agent_native_app_call",
      "run-1",
      { app: mail.appId, tool: "add-mail-split" },
      { pane: { app: mail.appId, url: splitUrl, title: "Mail", screen: "Split" } },
    ),
    message("a1-final", "assistant", "run-1"),
    message("u2", "user", "run-2"),
    tool(
      "t3",
      "t3-code.agent_native_app_call",
      "run-2",
      { app: tasks.appId, tool: "create-issue" },
      { navigationPath: "/issue/T-42" },
    ),
    message("a2-final", "assistant", "run-2"),
  ];

  const views = postTurnAppViewsByMessage(timeline, entries);
  expect(views.get(MessageId.make("a1-interim"))).toBeUndefined();
  expect(views.get(MessageId.make("a1-final"))).toEqual({ appId: mail.appId, url: splitUrl });
  expect(views.get(MessageId.make("a2-final"))).toEqual({ appId: tasks.appId, url: taskUrl });
  // A recompute with the same chips hands back the same map, so the context value is stable.
  expect(postTurnAppViewsByMessage([...timeline], entries)).toBe(views);

  // While run 2 is still going, its interim answer gets no chip; finished runs keep theirs.
  const running = postTurnAppViewsByMessage(timeline, entries, RunId.make("run-2"));
  expect(running.get(MessageId.make("a2-final"))).toBeUndefined();
  expect(running.get(MessageId.make("a1-final"))).toEqual({ appId: mail.appId, url: splitUrl });
});

it("ignores read-only screen reads, failed calls, unchanged follows, streaming answers, and pages outside the app", () => {
  const { entries, mail, message, tool } = fixture();
  const url = `${mail.url}/home?destination=mail&split=important`;
  const timeline: TimelineEntry[] = [
    message("u1", "user", "run-1"),
    tool(
      "t1",
      "agent_native_app_open",
      "run-1",
      { app: mail.appId },
      { appView: { app: mail.appId, url } },
    ),
    tool(
      "t2",
      "agent_native_app_call",
      "run-1",
      { app: mail.appId, tool: "add-mail-split" },
      { appView: { app: mail.appId, url }, isError: true },
    ),
    tool(
      "t3",
      "agent_native_app_call",
      "run-1",
      { app: mail.appId, tool: "add-mail-split" },
      { appView: { app: mail.appId, url } },
      { status: "failed" },
    ),
    tool(
      "t4",
      "agent_native_app_call",
      "run-1",
      { app: mail.appId, tool: "read-mail-thread" },
      { pane: { app: mail.appId, url, unchanged: true } },
    ),
    message("a1", "assistant", "run-1"),
    message("u2", "user", "run-2"),
    tool(
      "t5",
      "agent_native_app_open",
      "run-2",
      { app: mail.appId, navigate: { splitId: "github" } },
      { appView: { app: mail.appId, url } },
    ),
    message("a2-streaming", "assistant", "run-2", true),
    message("u3", "user", "run-3"),
    tool(
      "t6",
      "agent_native_app_call",
      "run-3",
      { app: mail.appId, tool: "add-mail-split" },
      { appView: { app: mail.appId, url: "https://elsewhere.example/home" } },
    ),
    message("a3", "assistant", "run-3"),
  ];

  const views = postTurnAppViewsByMessage(timeline, entries);
  expect(views.size).toBe(0);
});
