import { expect, it } from "vite-plus/test";
import { MessageId, RunId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { TimelineEntry } from "../../session-logic";
import { latestAppActionSuggestions, latestAppUpdateSuggestion } from "./AppUpdateSuggestion.logic";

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

it("collects two distinct typed proposals from app results and the no-app turn producer", () => {
  const { message, tool, latestRun } = fixture();
  const filter = {
    id: "human-notifications",
    kind: "filter",
    trigger: "ai-narrowing",
    label: "Save human notifications",
    rationale: "Find replies from people in one view.",
    appId: "workspace/mail",
    execution: {
      type: "action",
      action: "create-split",
      params: { criteria: { senderType: "human" } },
    },
  };
  const creation = {
    id: "equipment-checkouts",
    kind: "create-app",
    trigger: "new-domain",
    label: "Build equipment checkouts",
    rationale: "Keep track of equipment and due dates.",
    appId: "dispatch",
    execution: { type: "create-app", domainSpec: "Track equipment, borrowers, and due dates." },
  };
  const entries = [
    message("user", "user"),
    tool("agent_native_app_call", { status: "ok", structured: { suggestions: [filter] } }),
    tool("propose-action-suggestions", { suggestions: [filter, creation] }),
    message("final", "assistant"),
  ];
  expect(latestAppActionSuggestions(entries, latestRun)).toEqual({
    messageId: "final",
    runId: latestRun.runId,
    suggestions: [filter, creation],
  });
  expect(latestAppActionSuggestions([...entries, message("next", "user")], latestRun)).toBeNull();
  expect(latestAppActionSuggestions(entries, { ...latestRun, status: "running" })).toBeNull();
  expect(
    latestAppActionSuggestions(
      [
        tool("propose-action-suggestions", { suggestions: [creation] }),
        message("final", "assistant"),
      ],
      latestRun,
    )?.suggestions,
  ).toEqual([creation]);
});

it("does not propose failed, foreign-run, unrelated or already accepted results", () => {
  const { tool, message, latestRun } = fixture();
  const suggestion = {
    id: "human-notifications",
    kind: "filter",
    trigger: "ai-narrowing",
    label: "Save human notifications",
    rationale: "Find replies from people in one view.",
    appId: "workspace/mail",
    execution: {
      type: "action",
      action: "create-split",
      params: { criteria: { senderType: "human" } },
    },
  };
  for (const entry of [
    tool("agent_native_app_call", { isError: true, suggestions: [suggestion] }),
    tool("agent_native_app_call", { status: "error", structured: { suggestions: [suggestion] } }),
    tool("agent_native_app_call", { suggestions: [suggestion] }, { runId: RunId.make("old") }),
    tool("unrelated", { suggestions: [suggestion] }),
  ]) {
    expect(
      latestAppActionSuggestions([entry, message("final", "assistant")], latestRun),
    ).toBeNull();
  }
  expect(
    latestAppActionSuggestions(
      [
        tool("agent_native_app_call", { suggestions: [suggestion] }),
        tool("execute-action-suggestion", {
          receipt: {
            suggestionId: suggestion.id,
            status: "accepted",
            outcome: "action-completed",
          },
        }),
        message("final", "assistant"),
      ],
      latestRun,
    ),
  ).toBeNull();
});
