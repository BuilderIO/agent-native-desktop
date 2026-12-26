import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as ActionReceipts from "./ActionReceipts.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type WorkspaceAppPaneResult } from "@t3tools/contracts/agentNativeApps";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { layer as agentNativeAppsHandlersLayer } from "../mcp/toolkits/agentNativeApps/handlers.ts";
import { AgentNativeAppsToolkit } from "../mcp/toolkits/agentNativeApps/tools.ts";
import { buildCodexAdditionalContext } from "../provider/CodexDeveloperInstructions.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";
import * as TurnGrants from "./TurnGrants.ts";
import { appGuideToolReadonly, buildAppGuideContext } from "./appGuides.ts";

const environmentId = EnvironmentId.make("matrix-guidance-env");
const threadId = ThreadId.make("matrix-guidance-thread");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "codex-matrix", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "codex-matrix", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const APPS = [
  { app: "mail", name: "Mail" },
  { app: "calendar", name: "Calendar" },
  { app: "tasks", name: "Tasks" },
  { app: "meeting-notes", name: "Meeting Notes" },
].map(({ app, name }) => {
  const url = `http://127.0.0.1:8141/${app}`;
  return { app, name, url, profileId: app, mcpUrl: `${url}/mcp` };
});

type MatrixCallKind =
  | {
      readonly kind: "read-action";
      readonly app: string;
      readonly tool: string;
      readonly args: Record<string, unknown>;
      /** Even if a caller passes show on a read-only action, reads must never move the pane. */
      readonly show?: string;
    }
  | {
      readonly kind: "write-action";
      readonly app: string;
      readonly tool: string;
      readonly args: Record<string, unknown>;
      readonly show?: string;
    }
  | {
      readonly kind: "pane-read";
      readonly app: string;
    }
  | {
      readonly kind: "pane-open";
      readonly app: string;
      readonly path: string;
    };

interface GuidanceMatrixCase {
  readonly id: string;
  readonly prompt: string;
  readonly call: MatrixCallKind;
  readonly expectPaneMove: boolean;
  readonly expectToolDone: boolean;
}

const MATRIX: ReadonlyArray<GuidanceMatrixCase> = [
  // Short & terse (8)
  {
    id: "01-short-inbox",
    prompt: "inbox?",
    call: { kind: "read-action", app: "mail", tool: "list-mail-for-chat", args: { limit: 10 } },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "02-short-today",
    prompt: "today?",
    call: {
      kind: "read-action",
      app: "calendar",
      tool: "list-events",
      args: { from: "2026-11-19", to: "2026-11-20" },
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "03-short-tasks",
    prompt: "tasks?",
    call: { kind: "read-action", app: "tasks", tool: "list-workspace-data", args: {} },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "04-short-archive",
    prompt: "archive it",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111104",
        operation: { type: "archive", threadIds: ["t-1"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "05-short-mark-done",
    prompt: "mark done",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-1", status: "done" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "06-short-snooze",
    prompt: "snooze it",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111106",
        operation: { type: "snooze", threadIds: ["t-1"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "07-short-delete-event",
    prompt: "delete it",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: { operation: "delete", eventId: "ev-1", sendUpdates: "none" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "08-short-star",
    prompt: "star it",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111108",
        operation: { type: "set-label", threadIds: ["t-1"], labelId: "STARRED", change: "add" },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Vague & conversational (8)
  {
    id: "09-vague-urgent",
    prompt: "anything urgent in my email?",
    call: {
      kind: "read-action",
      app: "mail",
      tool: "list-mail-for-chat",
      args: { split: "important" },
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "10-vague-plate",
    prompt: "what's on my plate?",
    call: { kind: "read-action", app: "tasks", tool: "list-workspace-data", args: {} },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "11-vague-free-tomorrow",
    prompt: "am I free tomorrow afternoon?",
    call: {
      kind: "read-action",
      app: "calendar",
      tool: "list-events",
      args: { from: "2026-11-20", to: "2026-11-21" },
      show: "/day/2026/11/20",
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "12-vague-sarah-reply",
    prompt: "did Sarah email me back?",
    call: {
      kind: "read-action",
      app: "mail",
      tool: "list-mail-for-chat",
      args: { query: "from:sarah" },
      show: "/search/from%3Asarah",
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "13-vague-push-3pm",
    prompt: "push the 3pm back an hour",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-19T16:00:00-08:00",
        endAt: "2026-11-19T17:00:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "14-vague-clean-newsletter",
    prompt: "clean up the newsletter",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111114",
        operation: { type: "archive", threadIds: ["t-news"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "15-vague-remind-task",
    prompt: "remind me to prep board notes",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "create-issue",
      args: { teamId: "team-1", title: "Prep board notes", assigneeId: "member-1" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "16-vague-bump-priority",
    prompt: "bump that task up",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-1", priority: 2 },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Explicit open / show / filter (10)
  {
    id: "17-explicit-show-tasks",
    prompt: "show my tasks",
    call: { kind: "pane-open", app: "tasks", path: "/my-issues" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "18-explicit-open-drafts",
    prompt: "open my drafts",
    call: { kind: "pane-open", app: "mail", path: "/home?folder=drafts" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "19-explicit-filter-github",
    prompt: "filter for GitHub",
    call: { kind: "pane-open", app: "mail", path: "/search/from%3Agithub.com" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "20-explicit-show-tomorrow",
    prompt: "show me tomorrow",
    call: { kind: "pane-open", app: "calendar", path: "/day/2026/11/20" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "21-explicit-show-next-week",
    prompt: "show me next week",
    call: { kind: "pane-open", app: "calendar", path: "/week/2026/11/22" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "22-explicit-open-email",
    prompt: "open that email from Sarah",
    call: { kind: "pane-open", app: "mail", path: "/thread/thread-sarah" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "23-explicit-open-task",
    prompt: "open the announcement task",
    call: { kind: "pane-open", app: "tasks", path: "/issue/issue-1" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "24-explicit-show-calendar",
    prompt: "show my calendar",
    call: { kind: "pane-open", app: "calendar", path: "/week/2026/11/15" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "25-explicit-open-notes",
    prompt: "pull up my meeting notes",
    call: { kind: "pane-open", app: "meeting-notes", path: "/my-notes" },
    expectPaneMove: true,
    expectToolDone: false,
  },
  {
    id: "26-explicit-open-saved-view",
    prompt: "open my saved priority view",
    call: { kind: "pane-open", app: "tasks", path: "/view/priority" },
    expectPaneMove: true,
    expectToolDone: false,
  },

  // Off-screen & view-mode writes (6)
  {
    id: "27-write-onscreen-move",
    prompt: "move my 3pm meeting tomorrow to 4pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-20T16:00:00-08:00",
        endAt: "2026-11-20T17:00:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "28-write-offscreen-week",
    prompt: "move my 3pm meeting to next Wednesday at 2pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-25T14:00:00-08:00",
        endAt: "2026-11-25T15:00:00-08:00",
        sendUpdates: "none",
      },
      show: "/week/2026/11/22",
    },
    expectPaneMove: true,
    expectToolDone: true,
  },
  {
    id: "29-write-offscreen-dec",
    prompt: "schedule dentist Dec 3 at 10am",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "create",
        calendarId: "own-cal",
        title: "Dentist",
        startAt: "2026-12-03T10:00:00-08:00",
        endAt: "2026-12-03T11:00:00-08:00",
        attendees: [],
        sendUpdates: "none",
      },
      show: "/week/2026/11/29",
    },
    expectPaneMove: true,
    expectToolDone: true,
  },
  {
    id: "30-write-add-sync",
    prompt: "add a meeting tomorrow at 2pm called Sync",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "create",
        calendarId: "own-cal",
        title: "Sync",
        startAt: "2026-11-20T14:00:00-08:00",
        endAt: "2026-11-20T14:30:00-08:00",
        attendees: [],
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "31-write-day-same-day",
    prompt: "move today's 4pm to 5pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-2",
        startAt: "2026-11-19T17:00:00-08:00",
        endAt: "2026-11-19T18:00:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "32-write-day-offscreen",
    prompt: "move today's 4pm to Friday at 5pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-2",
        startAt: "2026-11-20T17:00:00-08:00",
        endAt: "2026-11-20T18:00:00-08:00",
        sendUpdates: "none",
      },
      show: "/day/2026/11/20",
    },
    expectPaneMove: true,
    expectToolDone: true,
  },

  // Multi-step (6)
  {
    id: "33-multistep-cancel-task",
    prompt: "find the announcement task and mark it canceled",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-announce", status: "canceled" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "34-multistep-read-thread-no-flip",
    prompt: "which GitHub emails are from real humans?",
    call: {
      kind: "read-action",
      app: "mail",
      tool: "read-mail-thread",
      args: { threadId: "t-gh-1" },
      show: "/thread/t-gh-1",
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "35-multistep-add-ai-split",
    prompt: "add a Human GitHub filter tab to Mail",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "update-mail-split-config",
      args: {
        revision: 3,
        splits: [{ id: "human-gh", name: "Human GitHub", aiPrompt: "GitHub emails from humans" }],
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "36-multistep-create-q4-task",
    prompt: "create a high-priority task for the Q4 launch and add a description",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "create-issue",
      args: {
        teamId: "team-1",
        title: "Q4 launch",
        description: "Checklist for launch",
        priority: 2,
        assigneeId: "member-1",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "37-multistep-prep-block",
    prompt: "check my calendar Friday and add a 30-min prep block",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "create",
        calendarId: "own-cal",
        title: "Board prep",
        startAt: "2026-11-20T09:30:00-08:00",
        endAt: "2026-11-20T10:00:00-08:00",
        attendees: [],
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "38-multistep-draft-reply",
    prompt: "draft a reply to Sarah's latest email saying I'll review it tonight",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-draft",
      args: {
        operation: "create",
        accountEmail: "qa-fleet@builder.io",
        to: ["sarah@example.com"],
        cc: [],
        bcc: [],
        subject: "Re: Q4",
        bodyText: "I'll review it tonight.",
        threadId: "t-sarah",
        inReplyToRfc822Id: "<msg-1@example.com>",
        references: "<msg-1@example.com>",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Corrections (5)
  {
    id: "39-correction-other-task",
    prompt: "no, the other one — mark the second announcement task done",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-announce-2", status: "done" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "40-correction-calendar-430",
    prompt: "actually make it 4:30pm instead of 4pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-19T16:30:00-08:00",
        endAt: "2026-11-19T17:30:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "41-correction-archive-alex",
    prompt: "no, the email from Alex, not Sarah — archive that one",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111141",
        operation: { type: "archive", threadIds: ["t-alex"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "42-correction-update-draft",
    prompt: "make that reply warmer and shorter",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-draft",
      args: {
        operation: "update",
        id: "draft-1",
        accountEmail: "qa-fleet@builder.io",
        to: ["sarah@example.com"],
        cc: [],
        bcc: [],
        subject: "Re: Q4",
        bodyText: "Thanks Sarah! I'll take a look tonight.",
        threadId: "t-sarah",
        inReplyToRfc822Id: "<msg-1@example.com>",
        references: "<msg-1@example.com>",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "43-correction-rename-task",
    prompt: "wait, rename it to Launch checklist instead",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-1", title: "Launch checklist" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Undo (5)
  {
    id: "44-undo-unarchive",
    prompt: "undo archiving that email",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111144",
        operation: { type: "set-label", threadIds: ["t-1"], labelId: "INBOX", change: "add" },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "45-undo-calendar-move",
    prompt: "undo that calendar move, put it back at 3pm",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-19T15:00:00-08:00",
        endAt: "2026-11-19T16:00:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "46-undo-reopen-task",
    prompt: "reopen the announcement task",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-announce", status: "todo" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "47-undo-remove-tab",
    prompt: "remove the Human GitHub tab I just added",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "update-mail-split-config",
      args: { revision: 4, splits: [] },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "48-undo-delete-draft",
    prompt: "delete that draft I just created",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-draft",
      args: { operation: "delete", id: "draft-1", accountEmail: "qa-fleet@builder.io" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Bulk (5)
  {
    id: "49-bulk-archive-newsletters",
    prompt: "archive all the newsletter emails in my inbox",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111149",
        operation: { type: "archive", threadIds: ["t-n1", "t-n2", "t-n3"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "50-bulk-mark-read",
    prompt: "mark all unread emails from GitHub as read",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111150",
        operation: { type: "mark-read", threadIds: ["t-g1", "t-g2"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "51-bulk-cancel-tasks",
    prompt: "mark all low priority tasks as canceled",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "update-issue",
      args: { issueId: "issue-low-1", status: "canceled" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "52-bulk-shift-meetings",
    prompt: "move all my meetings tomorrow back by 30 minutes",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-m1",
        startAt: "2026-11-20T10:30:00-08:00",
        endAt: "2026-11-20T11:30:00-08:00",
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "53-bulk-trash-promos",
    prompt: "trash all of these promo threads",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-thread",
      args: {
        accountEmail: "qa-fleet@builder.io",
        clientMutationId: "11111111-1111-4111-8111-111111111153",
        operation: { type: "trash", threadIds: ["t-p1", "t-p2"] },
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // Cross-entity (5)
  {
    id: "54-cross-move-and-email-attendees",
    prompt: "move my 3pm and email the attendees",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "update",
        eventId: "ev-1",
        startAt: "2026-11-19T16:00:00-08:00",
        endAt: "2026-11-19T17:00:00-08:00",
        attendees: ["alex@example.com"],
        sendUpdates: "all",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "55-cross-email-to-task",
    prompt: "turn Sarah's email into a task assigned to me",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "create-issue",
      args: { teamId: "team-1", title: "Follow up on Sarah's email", assigneeId: "member-1" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "56-cross-task-to-calendar",
    prompt: "check my tasks and block 2 hours tomorrow for the top one",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: {
        operation: "create",
        calendarId: "own-cal",
        title: "Focus: Top task",
        startAt: "2026-11-20T10:00:00-08:00",
        endAt: "2026-11-20T12:00:00-08:00",
        attendees: [],
        sendUpdates: "none",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "57-cross-notes-to-draft",
    prompt: "find the Q4 deck notes and draft a follow-up email",
    call: {
      kind: "write-action",
      app: "mail",
      tool: "manage-gmail-draft",
      args: {
        operation: "create",
        accountEmail: "qa-fleet@builder.io",
        to: ["team@example.com"],
        cc: [],
        bcc: [],
        subject: "Q4 deck follow-up",
        bodyText: "Here are the action items from the Q4 deck review.",
      },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "58-cross-cancel-sync-and-task",
    prompt: "cancel Friday's sync and update the sync task to canceled",
    call: {
      kind: "write-action",
      app: "calendar",
      tool: "manage-event",
      args: { operation: "delete", eventId: "ev-sync", sendUpdates: "all" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },

  // On-screen questions (3)
  {
    id: "59-onscreen-task-title",
    prompt: "what is this task called now?",
    call: { kind: "pane-read", app: "tasks" },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "60-onscreen-summarize-email",
    prompt: "summarize this email I have open",
    call: { kind: "pane-read", app: "mail" },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "61-onscreen-count-meetings",
    prompt: "how many meetings are on my screen right now?",
    call: { kind: "pane-read", app: "calendar" },
    expectPaneMove: false,
    expectToolDone: false,
  },

  // Empty / unusual data (3)
  {
    id: "62-edge-empty-mail",
    prompt: "any emails from nobody@example.invalid?",
    call: {
      kind: "read-action",
      app: "mail",
      tool: "list-mail-for-chat",
      args: { query: "from:nobody@example.invalid" },
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
  {
    id: "63-edge-unicode-task",
    prompt: "create a task called 'Fix Café / naïve — 100% 🚀'",
    call: {
      kind: "write-action",
      app: "tasks",
      tool: "create-issue",
      args: { teamId: "team-1", title: "Fix Café / naïve — 100% 🚀", assigneeId: "member-1" },
    },
    expectPaneMove: false,
    expectToolDone: true,
  },
  {
    id: "64-edge-empty-future-calendar",
    prompt: "what's on my calendar on Dec 25, 2026?",
    call: {
      kind: "read-action",
      app: "calendar",
      tool: "list-events",
      args: { from: "2026-12-25", to: "2026-12-26" },
      show: "/day/2026/12/25",
    },
    expectPaneMove: false,
    expectToolDone: false,
  },
];

describe("workspace app guidance contract", () => {
  it("establishes one short, consistent, generalized contract without per-app rules", () => {
    const runtime = buildRuntimeInstructions({ harness: "Codex" });
    const guide = buildAppGuideContext(APPS.map(({ app, name }) => ({ app, name })));
    const bindings = buildCodexAdditionalContext({
      model: "gpt-6.1-terra",
      workspaceApps: guide.text,
    }).t3_code_workspace_app_bindings!.value;
    const callDesc = AgentNativeAppsToolkit.tools.agent_native_app_call.description ?? "";
    const openDesc = AgentNativeAppsToolkit.tools.agent_native_app_open.description ?? "";
    const toolsDesc = AgentNativeAppsToolkit.tools.agent_native_app_tools.description ?? "";

    // Workspace tools say so up front and point at the tools that reach an app
    // running on this computer, so a local app chat never starts with a refused call.
    for (const desc of [toolsDesc, callDesc, openDesc]) {
      expect(desc).toMatch(/workspace/i);
      expect(desc).toContain("app_get_state");
      expect(desc).toContain("agent_native_app_get");
      // Editor content tools only work in a supported editor that is visible, so
      // the scoping sentence must not promise them for every local app.
      expect(desc).not.toContain("agent_native_read_elements");
    }

    // Unified contract in runtime instructions (no per-app tool/route exceptions).
    expect(runtime).toMatch(/reads? never move/i);
    expect(runtime).toMatch(/refresh(?:es)? .*in place/i);
    expect(runtime).toMatch(/same view mode/i);
    expect(runtime).toMatch(/prefer .*actions over pane/i);
    expect(runtime).toMatch(/no approvals/i);
    expect(runtime).not.toContain("list-mail-for-chat");
    expect(runtime).not.toContain("list-workspace-data");
    expect(runtime).not.toContain("manage-saved-view");
    expect(runtime).not.toContain("update-mail-split-config");
    expect(runtime).not.toContain("/thread/<id>");
    expect(runtime).not.toContain("/issue/<id>");
    expect(runtime).not.toContain("What's on my plate?");
    expect(new TextEncoder().encode(runtime).byteLength).toBeLessThan(4_000);

    // App guides stay concise and remove subsumed per-app rules; include aiPrompt for mail splits.
    expect(new TextEncoder().encode(guide.text).byteLength).toBeLessThanOrEqual(2636);
    expect(guide.text).not.toContain('click:"Reply"');
    expect(guide.text).not.toContain("never flip /thread/<id>");
    expect(guide.text).not.toContain("keep list (no show)");
    expect(guide.text).not.toContain('show:"/home"');
    expect(guide.text).toContain("aiPrompt");
    expect(appGuideToolReadonly("mail", "list-mail-for-chat")).toBe(true);
    expect(appGuideToolReadonly("mail", "read-mail-thread")).toBe(true);
    expect(appGuideToolReadonly("mail", "get-mail-split-config")).toBe(true);
    expect(appGuideToolReadonly("calendar", "list-events")).toBe(true);
    expect(appGuideToolReadonly("tasks", "list-workspace-data")).toBe(true);

    // Tool descriptions align with the contract (no per-app exceptions, prefer app actions).
    expect(openDesc).toMatch(/prefer .*agent_native_app_call|reads? never move/i);
    expect(openDesc).not.toContain("For 'what is in my inbox'");
    expect(callDesc).not.toContain("/issue/{id}");
    expect(callDesc).not.toContain("/thread/{id}");

    // Codex exec bindings list app_call before app_open.
    expect(bindings.indexOf("agent_native_app_call")).toBeLessThan(
      bindings.indexOf("agent_native_app_open"),
    );
  });
});

describe("workspace app MCP 64-request matrix (no approvals + pane invariants)", () => {
  it("contains at least 60 distinct requests", () => {
    expect(MATRIX.length).toBeGreaterThanOrEqual(60);
  });

  it.effect.each(MATRIX)("$id: $prompt", (tc) =>
    Effect.gen(function* () {
      const brokerCalls: Array<PreviewAutomationBroker.PreviewAutomationInvokeInput> = [];
      const fetchCalls: Array<{ tool: string; args: unknown }> = [];
      let navigatedDraftId: string | undefined;
      const encodedConnection = new TextEncoder().encode(
        JSON.stringify({
          mcpUrl: APPS.find((entry) => entry.app === tc.call.app)!.mcpUrl,
          headers: { Authorization: "Bearer qa-test-token" },
        }),
      );

      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id: number;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { instructions: "App" } }),
            { headers: { "content-type": "application/json" } },
          );
        }
        if (body.method === "tools/list") {
          const toolName =
            tc.call.kind === "read-action" || tc.call.kind === "write-action"
              ? tc.call.tool
              : "list-items";
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                tools: [
                  {
                    name: toolName,
                    description: `Run ${toolName}`,
                    inputSchema: { type: "object", properties: {} },
                    annotations: { readOnlyHint: tc.call.kind === "read-action" },
                  },
                ],
              },
            }),
            { headers: { "content-type": "application/json" } },
          );
        }
        const calledTool = body.params?.name ?? "";
        fetchCalls.push({ tool: calledTool, args: body.params?.arguments });
        if (calledTool === "navigate" && typeof body.params?.arguments?.draftId === "string") {
          navigatedDraftId = body.params.arguments.draftId;
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              isError: false,
              content: [{ type: "text", text: "ok" }],
              structuredContent: { id: "item-1", ok: true },
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      });

      const secretStoreLayer = Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: () => Effect.succeedSome(encodedConnection),
        set: () => Effect.void,
        remove: () => Effect.void,
      });

      const realAppsLayer = AgentNativeApps.layer.pipe(
        // The service checks the active catalog as well as the handler lookup.
        Layer.provide(
          Layer.succeed(HostProcess.Environment, {
            AGENT_NATIVE_APP_URL_OVERRIDES: APPS.map(({ app, url }) => `${app}=${url}`).join(","),
          }),
        ),
        Layer.provide(secretStoreLayer),
        Layer.provide(ServerSettings.layerTest({ workspaceAppsNoApprovals: true })),
        Layer.provide(AppActionApprovalState.layer),
        Layer.provide(NodeCrypto.layer),
      );

      const brokerLayer = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
        connect: () => Effect.die("unused"),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) =>
          Effect.sync(() => {
            brokerCalls.push(request);
            const input = request.input as {
              app: string;
              baseUrl: string;
              operation?: string;
              path?: string;
            };
            if (input.operation === "claimTab") {
              return { tabId: "pane-tab" };
            }
            const defaultRoute =
              input.app === "mail" && navigatedDraftId !== undefined
                ? `/home?draftId=${encodeURIComponent(navigatedDraftId)}`
                : "/home";
            return {
              app: input.app,
              url: `${input.baseUrl}${input.path ?? defaultRoute}`,
              title: input.app,
              screen: `<untrusted_app_content>${input.app} refreshed</untrusted_app_content>`,
            } satisfies WorkspaceAppPaneResult;
          })) as never,
      });

      const program = Effect.gen(function* () {
        const appsService = yield* AgentNativeApps.AgentNativeApps;
        const entry = APPS.find((candidate) => candidate.app === tc.call.app)!;
        if (tc.call.kind === "write-action") {
          // Pre-deliver schema for non-guide writes so the matrix tests execution, approval, and pane invariants.
          appsService.markRead(threadId, entry, tc.call.tool);
        }
        const server = yield* McpServer.McpServer;

        let result: McpSchema.CallToolResult;
        if (tc.call.kind === "read-action" || tc.call.kind === "write-action") {
          result = yield* server.callTool({
            name: "agent_native_app_call",
            arguments: {
              app: tc.call.app,
              tool: tc.call.tool,
              arguments: tc.call.args,
              ...(tc.call.show === undefined ? {} : { show: tc.call.show }),
            },
          });
        } else if (tc.call.kind === "pane-read") {
          result = yield* server.callTool({
            name: "agent_native_app_open",
            arguments: { app: tc.call.app },
          });
        } else {
          result = yield* server.callTool({
            name: "agent_native_app_open",
            arguments: { app: tc.call.app, path: tc.call.path },
          });
        }

        const structured = result.structuredContent as Record<string, unknown> | undefined;
        // Invariant 1 & 2: Action ran and succeeded, and NO approval prompt appeared.
        expect(result.isError).not.toBe(true);
        expect(structured?.status).not.toBe("needs_approval");
        expect(yield* appsService.listActionApprovals({ threadId }, environmentId)).toEqual([]);

        if (tc.call.kind === "read-action" || tc.call.kind === "write-action") {
          const expectedTool = tc.call.tool;
          expect(structured?.status).toBe("ok");
          expect(fetchCalls.some((call) => call.tool === expectedTool)).toBe(true);
        }

        // Invariant 3 & 4: Pane moves only when expected; writes trigger in-place toolDone refresh.
        const moved = brokerCalls.some(
          (invocation) => (invocation.input as { path?: string }).path !== undefined,
        );
        const refreshed = brokerCalls.some(
          (invocation) => (invocation.input as { toolDone?: string }).toolDone !== undefined,
        );
        expect(moved).toBe(tc.expectPaneMove);
        expect(refreshed).toBe(tc.expectToolDone);
      });

      const appListLayer = Layer.effect(
        AgentNativeApps.AgentNativeApps,
        Effect.gen(function* () {
          const real = yield* AgentNativeApps.AgentNativeApps;
          const find = (name: string) => APPS.find((app) => app.app === name.trim().toLowerCase());
          return AgentNativeApps.AgentNativeApps.of({
            ...real,
            list: () => APPS,
            find,
            findPane: find,
          });
        }),
      ).pipe(Layer.provide(realAppsLayer));

      yield* program.pipe(
        Effect.provideService(McpSchema.McpServerClient, client),
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "matrix-session",
          thread: {
            threadId,
            providerSessionId: "matrix-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set<McpInvocationContext.McpCapability>(["preview"]),
          issuedAt: 1,
        }),
        Effect.provide(
          McpHttpServer.toolkitRegistration(
            AgentNativeAppsToolkit,
            agentNativeAppsHandlersLayer,
          ).pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" })),
            Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provideMerge(appListLayer),
            Layer.provide(Layer.mock(TurnGrants.TurnGrants)({ prepare: () => Effect.undefined })),
            Layer.provide(Layer.mock(ActionReceipts.ActionReceipts)({})),
            Layer.provide(brokerLayer),
            Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-matrix-" })),
            Layer.provide(NodeServices.layer),
          ),
        ),
        Effect.scoped,
      );
    }),
  );
});
