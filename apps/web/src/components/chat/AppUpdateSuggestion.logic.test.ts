import { expect, it } from "vite-plus/test";
import { MessageId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { TimelineEntry } from "../../session-logic";
import { latestAppUpdateSuggestion } from "./AppUpdateSuggestion.logic";

function fixture() {
  const runId = RunId.make("run-1");
  const message = (id: string, role: "assistant" | "user"): TimelineEntry => ({
    id,
    kind: "message",
    createdAt: "2026-11-13T00:00:00Z",
    message: {
      id: MessageId.make(id),
      role,
      runId,
      text: "answer",
      streaming: false,
      createdAt: "2026-11-13T00:00:00Z",
      updatedAt: "2026-11-13T00:00:00Z",
    },
  });
  const suggest = {
    label: "Add a priority view?",
    prompt: "Create a saved priority view in Tasks.",
  };
  const tool = (name: string, output: unknown, overrides = {}): TimelineEntry => ({
    id: name,
    kind: "work",
    createdAt: "2026-11-13T00:00:00Z",
    entry: {
      id: name,
      createdAt: "2026-11-13T00:00:00Z",
      tone: "tool",
      label: "Read Tasks",
      structuredPayload: {
        id: TurnItemId.make(name),
        type: "dynamic_tool",
        toolName: name,
        runId,
        status: "completed",
        output,
        ...overrides,
      } as OrchestrationV2TurnItem,
    },
  });
  const latestRun = {
    runId,
    status: "completed" as const,
    startedAt: null,
    completedAt: null,
    turnEnded: true,
  };
  return { runId, message, tool, suggest, latestRun };
}

it("selects the last app suggestion in the latest turn under its final answer", () => {
  const { message, tool, suggest, latestRun } = fixture();
  const entries = [
    message("user", "user"),
    tool("mcp__t3__agent_native_app_open", { structuredContent: { suggest } }),
    message("interim", "assistant"),
    tool("mcp__t3__agent_native_app_call", {
      suggest: { ...suggest, label: "Add a filtered view?" },
    }),
    tool("unrelated", { suggest }),
    message("final", "assistant"),
  ];
  expect(latestAppUpdateSuggestion(entries, latestRun)).toEqual({
    ...suggest,
    label: "Add a filtered view?",
    messageId: "final",
  });
  expect(latestAppUpdateSuggestion([...entries, message("next", "user")], latestRun)).toBeNull();
  expect(
    latestAppUpdateSuggestion(entries, { ...latestRun, runId: RunId.make("next") }),
  ).toBeNull();
  expect(latestAppUpdateSuggestion(entries, { ...latestRun, status: "running" })).toBeNull();
});

it("ignores malformed, unfinished and foreign-run suggestions and waits for an answer", () => {
  const { message, tool, suggest, latestRun } = fixture();
  const entries = [
    message("user", "user"),
    tool("agent_native_app_open", { suggest: { ...suggest, label: "Invalid" } }),
    tool("agent_native_app_call", { suggest }, { status: "failed" }),
    tool("agent_native_app_open", { suggest }, { runId: RunId.make("old") }),
    message("final", "assistant"),
  ];
  expect(latestAppUpdateSuggestion(entries, latestRun)).toBeNull();
  expect(
    latestAppUpdateSuggestion([tool("agent_native_app_open", { suggest })], latestRun),
  ).toBeNull();
});
