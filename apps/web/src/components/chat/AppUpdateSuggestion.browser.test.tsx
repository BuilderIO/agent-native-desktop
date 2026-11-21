import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import {
  EnvironmentId,
  MessageId,
  RunId,
  type ActionSuggestion,
  type ActionSuggestionReceipt,
} from "@t3tools/contracts";
import { act, render } from "../../../test/render";
import { ThreadTimeline } from "./ThreadTimeline";
import type { TimelineEntry } from "../../session-logic";
import type { ComponentProps } from "react";
import "~/index.css";

function fixture(output?: unknown) {
  const runId = RunId.make("suggestion-run");
  const prompt = "Create a saved priority view in Tasks.";
  const onSend = vi.fn(async (_prompt: string) => {});
  const answer: TimelineEntry = {
    id: "answer",
    kind: "message",
    createdAt: "2026-11-13T00:00:00Z",
    message: {
      id: MessageId.make("answer"),
      role: "assistant",
      runId,
      text: "Here are your highest priority tasks.",
      streaming: false,
      createdAt: "2026-11-13T00:00:00Z",
      updatedAt: "2026-11-13T00:00:00Z",
    },
  };
  const tool = {
    id: "tool",
    kind: "work",
    createdAt: answer.createdAt,
    entry: {
      id: "tool",
      label: "Read Tasks",
      tone: "tool",
      createdAt: answer.createdAt,
      structuredPayload: {
        type: "dynamic_tool",
        toolName: "agent_native_app_open",
        runId,
        status: "completed",
        output: output ?? {
          suggest: { label: "Add a daily priority view for overdue tasks and follow-ups?", prompt },
        },
      },
    },
  } as TimelineEntry;
  const props: ComponentProps<typeof ThreadTimeline> = {
    threadDetailRef: null,
    entriesInput: { optimisticMessages: [] },
    draftEntries: [tool, answer],
    activeThreadKey: "suggestion-browser",
    syncing: false,
    detailLoading: false,
    isWorking: false,
    canOperateThread: true,
    listRef: createRef(),
    latestRun: { runId, status: "completed", startedAt: null, completedAt: null, turnEnded: true },
    turnDiffSummaries: [],
    routeThreadKey: "environment-local:suggestion-browser",
    onOpenThread: () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    runs: [],
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    onIsAtEndChange: () => {},
    liveFollowEnabled: true,
    emptyPlaceholderInset: 0,
    onSendAppUpdate: onSend,
  };
  return { props, onSend, prompt, tool, answer };
}

it("shows a keyboard reachable chip below the answer in a narrow chat and sends its prompt once", async () => {
  const { props, onSend, prompt, tool, answer } = fixture();
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.height = "600px";
  await using screen = await render(<ThreadTimeline {...props} />, { container });
  const chip = screen.getByRole("button", {
    name: "Add a daily priority view for overdue tasks and follow-ups?",
  });
  await expect.element(chip).toBeVisible();
  await chip.element().focus();
  await expect.element(chip).toHaveFocus();
  await chip.hover();
  expect(chip.element().getBoundingClientRect().width).toBeLessThanOrEqual(320);
  await userEvent.keyboard("{Enter}");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(prompt);
  await expect.element(chip).not.toBeInTheDocument();
  await screen.rerender(
    <ThreadTimeline
      {...props}
      draftEntries={[
        tool,
        answer,
        {
          ...answer,
          id: "next",
          message: {
            ...answer.message,
            id: MessageId.make("next"),
            role: "user",
            text: "Something else",
          },
        },
      ]}
    />,
  );
  await expect.element(chip).not.toBeInTheDocument();
});

it("dismisses typed proposals without executing and accepts a double click once with its receipt", async () => {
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
  } satisfies ActionSuggestion;
  const creation = {
    id: "equipment-checkouts",
    kind: "create-app",
    trigger: "new-domain",
    label: "Build equipment checkouts",
    rationale: "Keep track of equipment and due dates.",
    appId: "dispatch",
    execution: { type: "create-app", domainSpec: "Track equipment, borrowers, and due dates." },
  } satisfies ActionSuggestion;
  const { props, onSend } = fixture({ suggestions: [filter, creation] });
  let complete: ((receipt: ActionSuggestionReceipt) => void) | undefined;
  const onExecute = vi.fn(
    (_suggestion: ActionSuggestion) =>
      new Promise<ActionSuggestionReceipt>((resolve) => {
        complete = resolve;
      }),
  );
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.height = "600px";
  const view = () => <ThreadTimeline {...props} onExecuteAppSuggestion={onExecute} />;
  await using screen = await render(view(), { container });
  await expect
    .element(screen.getByRole("button", { name: filter.label, exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: creation.label, exact: true }))
    .toBeVisible();
  await screen.getByRole("button", { name: `Dismiss ${creation.label}` }).click();
  expect(onExecute).not.toHaveBeenCalled();
  await screen.rerender(view());
  await screen.rerender(<ThreadTimeline {...props} syncing onExecuteAppSuggestion={onExecute} />);
  await screen.rerender(view());
  await expect
    .element(screen.getByRole("button", { name: creation.label, exact: true }))
    .not.toBeInTheDocument();
  const button = screen.getByRole("button", { name: filter.label, exact: true }).element();
  if (!(button instanceof HTMLButtonElement)) throw new Error("Expected the suggestion button");
  expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
    container.getBoundingClientRect().right,
  );
  await act(async () => {
    button.click();
    button.click();
  });
  expect(onExecute).toHaveBeenCalledExactlyOnceWith(filter);
  await act(async () => {
    complete!({ suggestionId: filter.id, status: "accepted", outcome: "action-completed" });
  });
  await expect.element(screen.getByRole("status")).toHaveTextContent("Action completed.");
  expect(onSend).not.toHaveBeenCalled();
});

it("shows an executor rejection and keeps typed actions hidden when the host cannot execute them", async () => {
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
  } satisfies ActionSuggestion;
  const { props, onSend } = fixture({ status: "ok", structured: { suggestions: [suggestion] } });
  const onExecute = vi.fn(async () => {
    throw new Error("This suggestion belongs to an earlier workspace. Nothing changed.");
  });
  await using screen = await render(
    <ThreadTimeline {...props} onExecuteAppSuggestion={onExecute} />,
  );
  await screen.getByRole("button", { name: suggestion.label, exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This suggestion belongs to an earlier workspace. Nothing changed.");
  expect(onSend).not.toHaveBeenCalled();
  await screen.rerender(<ThreadTimeline {...props} />);
  await expect
    .element(screen.getByRole("button", { name: suggestion.label, exact: true }))
    .not.toBeInTheDocument();
});
