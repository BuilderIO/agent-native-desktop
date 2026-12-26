import { formatAppTag, workspaceAppEntries } from "@agent-native/shell";
import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { type UnknownContextRecord } from "@t3tools/contracts/composerContext";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { createRef, type ComponentProps } from "react";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { DROPPED_APP_VIEW_NOTE } from "../../lib/appViewContext";
import { APP_VIEW_CONTEXT_KIND } from "../../lib/composerContextRecords";
import type { TimelineEntry } from "../../session-logic";
import { ThreadTimeline } from "./ThreadTimeline";
import "~/index.css";

const CREATED_AT = "2026-11-24T00:00:00Z";

function mailEntry() {
  const entries = workspaceAppEntries();
  return entries.find((entry) => entry.appId === "mail") ?? entries[0]!;
}

function appViewRecord(id: string, note?: string): UnknownContextRecord {
  const mail = mailEntry();
  return {
    version: 1,
    contextId: toKindScopedComposerContextId(APP_VIEW_CONTEXT_KIND, id),
    kind: APP_VIEW_CONTEXT_KIND,
    label: mail.displayName,
    payload: {
      app: mail.displayName,
      appId: mail.appId,
      url: `${mail.url}/home?destination=mail`,
      ...(note ? { note } : {}),
    },
  };
}

function userMessage(text: string, record: UnknownContextRecord, runId: RunId): TimelineEntry {
  return {
    id: "user",
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make("user"),
      role: "user",
      runId,
      text: `${text}\n\n${formatComposerContextReference({
        kind: APP_VIEW_CONTEXT_KIND,
        contextId: record.contextId,
        label: record.label,
      })}`,
      streaming: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      context: { version: 1, records: [record] },
    },
  };
}

function props(entries: TimelineEntry[], runId: RunId): ComponentProps<typeof ThreadTimeline> {
  return {
    threadDetailRef: null,
    entriesInput: { optimisticMessages: [] },
    draftEntries: entries,
    activeThreadKey: `app-name-note-${Math.random().toString(36).slice(2)}`,
    syncing: false,
    detailLoading: false,
    isWorking: false,
    canOperateThread: true,
    listRef: createRef(),
    latestRun: {
      runId,
      status: "completed",
      startedAt: null,
      completedAt: CREATED_AT,
      turnEnded: true,
    },
    turnDiffSummaries: [],
    routeThreadKey: "environment-local:app-name-note",
    onOpenThread: () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "dark",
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
}

it("shows the app the agent used above the message, and no app-name note under the answer", async () => {
  const mail = mailEntry();
  const runId = RunId.make("app-note-run");
  const record = appViewRecord("live-pane");
  const tool = {
    id: "open-mail",
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id: "open-mail",
      label: "Open Mail",
      tone: "tool",
      createdAt: CREATED_AT,
      structuredPayload: {
        type: "dynamic_tool",
        toolName: "agent_native_app_open",
        runId,
        status: "completed",
        input: { app: mail.appId, path: "/home?destination=mail&split=important" },
        output: {
          appView: { app: mail.appId, url: `${mail.url}/home?destination=mail&split=important` },
        },
      },
    },
  } as TimelineEntry;
  const answer: TimelineEntry = {
    id: "answer",
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make("answer"),
      role: "assistant",
      runId,
      text: "Drafted a reply to Tom and Brent.",
      streaming: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  };
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.height = "600px";
  await using screen = await render(
    <ThreadTimeline
      {...props(
        [userMessage("draft a reply to the tom and brent thread", record, runId), tool, answer],
        runId,
      )}
    />,
    { container },
  );
  await expect.element(screen.getByText("draft a reply to the tom and brent thread")).toBeVisible();
  await expect.element(screen.getByText("Drafted a reply to Tom and Brent.")).toBeVisible();
  expect(container.querySelector("[data-post-turn-app-view]")).toBeNull();
  // The live pane's own record still never becomes a chip; the app the agent used does, once.
  expect(container.querySelector(`[aria-label="App, ${mail.displayName}"]`)).toBeNull();
  const chipLabels = Array.from(
    container.querySelectorAll('[data-slot="context-chip-label"]'),
    (label) => label.textContent,
  );
  expect(chipLabels).not.toContain(mail.displayName);
  await expect
    .element(screen.getByRole("button", { name: `Open ${mail.displayName}` }))
    .toBeVisible();
  expect(
    Array.from(container.querySelectorAll("[data-message-app-chip]"), (chip) => chip.textContent),
  ).toEqual([mail.displayName]);
});

it("still shows an item the user dragged into the message from the app", async () => {
  const mail = mailEntry();
  const runId = RunId.make("dropped-run");
  const record = appViewRecord("dropped", DROPPED_APP_VIEW_NOTE);
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.height = "600px";
  await using screen = await render(
    <ThreadTimeline {...props([userMessage("reply to this one", record, runId)], runId)} />,
    { container },
  );
  await expect.element(screen.getByText("reply to this one")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: `Open ${mail.displayName}` }))
    .toBeVisible();
});

it("shows tagged apps as chips above the text instead of their tokens", async () => {
  const entries = workspaceAppEntries();
  const calendar = entries.find((entry) => entry.appId === "calendar") ?? entries[1]!;
  const runId = RunId.make("tagged-run");
  const tagged: TimelineEntry = {
    id: "tagged",
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make("tagged"),
      role: "user",
      runId,
      text: `${formatAppTag(calendar)} what is on today`,
      streaming: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  };
  const container = document.createElement("div");
  container.style.width = "320px";
  container.style.height = "600px";
  await using screen = await render(<ThreadTimeline {...props([tagged], runId)} />, {
    container,
  });
  await expect.element(screen.getByText("what is on today", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: `Open ${calendar.displayName}` }))
    .toBeVisible();
  expect(container.textContent).not.toContain("](app:");
});
