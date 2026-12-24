import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { render } from "../../../test/render";
import { ThreadTimeline } from "./ThreadTimeline";
import "~/index.css";

const { items } = vi.hoisted(() => ({ items: vi.fn() }));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useTimelineVisibleTurnItems: items,
}));

const sentence =
  "The model opencode/beam-free isn't available. Choose another model and try again.";
const environmentId = EnvironmentId.make("environment-local");
const at = new Date("2026-11-13T00:00:00Z");

function failedRun(id: string) {
  const runId = RunId.make(id);
  const shared = {
    threadId: ThreadId.make("get"),
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  return [
    { ...shared, id: id + "-sent", type: "user_message", status: "completed", messageId: id },
    {
      ...shared,
      id: id + "-error",
      type: "error",
      status: "failed",
      title: "Provider error",
      failure: {
        class: "provider_error",
        code: "model_unavailable",
        message: sentence,
        retryable: null,
      },
    },
  ].map((item) => ({ visibility: "local", item }));
}

const props = (runs: string[]): ComponentProps<typeof ThreadTimeline> => {
  const runId = RunId.make(runs.at(-1)!);
  return {
    installRuns: runs.map((run) => RunId.make(run)),
    threadDetailRef: { environmentId, threadId: ThreadId.make("get") },
    entriesInput: { optimisticMessages: [] },
    draftEntries: null,
    activeThreadKey: "environment-local:get",
    syncing: false,
    detailLoading: false,
    isWorking: false,
    canOperateThread: true,
    listRef: createRef(),
    latestRun: { runId, status: "failed", startedAt: null, completedAt: null, turnEnded: true },
    turnDiffSummaries: [],
    routeThreadKey: "environment-local:get",
    onOpenThread: () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: environmentId,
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
  };
};

it("says once why a Store Get ended when every model was refused before any answer", async () => {
  const runs = ["first", "second", "third"];
  items.mockReturnValue(runs.flatMap(failedRun));
  const container = document.createElement("div");
  container.style.height = "600px";
  await using screen = await render(<ThreadTimeline {...props(runs)} />, { container });
  await expect.element(screen.getByText(sentence)).toBeVisible();
  expect(screen.getByText(sentence).elements()).toHaveLength(1);
});
