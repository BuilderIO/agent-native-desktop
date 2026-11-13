import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { render } from "../../../test/render";
import { ThreadTimeline } from "./ThreadTimeline";
import type { TimelineEntry } from "../../session-logic";
import type { ComponentProps } from "react";
import "~/index.css";

it("shows a keyboard reachable chip below the answer in a narrow chat and sends its prompt once", async () => {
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
        output: {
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
  await page.screenshot({
    path: "/Users/steve/Projects/builder/desktop-wt-chips/.t3/codex/g23-suggestion-chip.png",
  });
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
