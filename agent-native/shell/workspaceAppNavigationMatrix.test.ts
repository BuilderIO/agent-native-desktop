// @effect-diagnostics globalDate:off - Matrix tests use deterministic local civil dates.
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  parseDispatchCatalog,
  resolveWorkspaceApps,
  shellAppKey,
} from "./appProfile";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ): T => getSnapshot(),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface NavigationMatrixCase {
  readonly id: string;
  readonly category:
    | "short"
    | "vague"
    | "explicit-open"
    | "off-screen-write"
    | "multi-step"
    | "correction"
    | "undo"
    | "bulk"
    | "cross-entity"
    | "on-screen"
    | "edge";
  readonly prompt: string;
  readonly openApp: string | null;
  readonly initialRoute: string;
  /** Whether the user's send itself should navigate the pane. */
  readonly expectSendRoute: boolean;
  readonly expectedSendApp?: string;
  readonly expectedSendPath?: string;
  /** Simulated pane action after the tool runs: read-only, in-place write, write with show, or explicit open. */
  readonly paneOp:
    | { readonly kind: "none" }
    | { readonly kind: "read-current"; readonly app: string }
    | { readonly kind: "write-inplace"; readonly app: string; readonly tool: string }
    | {
        readonly kind: "write-show";
        readonly app: string;
        readonly tool: string;
        readonly path: string;
      }
    | { readonly kind: "explicit-open"; readonly app: string; readonly path: string };
  /** Expected final route on the guest (relative to app baseUrl) after the request finishes. */
  readonly expectedFinalRoute: string;
  readonly expectToolDone: boolean;
}

const FIXED_NOW = new Date(2026, 10, 19, 12, 0, 0); // Thu 2026-11-19 (week of Sun 2026-11-15)

const MATRIX: ReadonlyArray<NavigationMatrixCase> = [
  // 1. Short & terse requests (8)
  {
    id: "01-short-inbox",
    category: "short",
    prompt: "inbox?",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: false,
  },
  {
    id: "02-short-today-calendar",
    category: "short",
    prompt: "today?",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: false,
  },
  {
    id: "03-short-tasks",
    category: "short",
    prompt: "tasks?",
    openApp: "tasks",
    initialRoute: "/view/high-priority",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/view/high-priority",
    expectToolDone: false,
  },
  {
    id: "04-short-archive",
    category: "short",
    prompt: "archive it",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "05-short-mark-done",
    category: "short",
    prompt: "mark done",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },
  {
    id: "06-short-snooze",
    category: "short",
    prompt: "snooze it",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "07-short-delete-event",
    category: "short",
    prompt: "delete it",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "08-short-star-email",
    category: "short",
    prompt: "star it",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: true,
  },

  // 2. Vague & conversational requests (8)
  {
    id: "09-vague-urgent-mail",
    category: "vague",
    prompt: "anything urgent in my email?",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: false,
  },
  {
    id: "10-vague-on-my-plate",
    category: "vague",
    prompt: "what's on my plate?",
    openApp: "tasks",
    initialRoute: "/view/sprint",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/view/sprint",
    expectToolDone: false,
  },
  {
    id: "11-vague-free-tomorrow",
    category: "vague",
    prompt: "am I free tomorrow afternoon?",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: false,
  },
  {
    id: "12-vague-sarah-replied",
    category: "vague",
    prompt: "did Sarah email me back?",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: false,
  },
  {
    id: "13-vague-push-3pm",
    category: "vague",
    prompt: "push the 3pm meeting back an hour",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "14-vague-clean-newsletter",
    category: "vague",
    prompt: "clean up the newsletter email",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "15-vague-remind-task",
    category: "vague",
    prompt: "remind me to prep board notes as a task",
    openApp: "tasks",
    initialRoute: "/view/high-priority",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "create-issue" },
    expectedFinalRoute: "/view/high-priority",
    expectToolDone: true,
  },
  {
    id: "16-vague-bump-task",
    category: "vague",
    prompt: "bump the launch task priority up",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },

  // 3. Explicit open / show / filter asks (10)
  {
    id: "17-explicit-show-tasks-cold",
    category: "explicit-open",
    prompt: "show my tasks",
    openApp: null,
    initialRoute: "/my-issues",
    expectSendRoute: true,
    expectedSendApp: "tasks",
    expectedSendPath: "/my-issues",
    paneOp: { kind: "explicit-open", app: "tasks", path: "/my-issues" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: false,
  },
  {
    id: "18-explicit-open-drafts",
    category: "explicit-open",
    prompt: "open my drafts",
    openApp: "mail",
    initialRoute: "/home?split=important",
    // Unnamed-app prompts defer to the hosted context-aware router; agent explicit-open moves the pane.
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "mail", path: "/home?folder=drafts" },
    expectedFinalRoute: "/home?folder=drafts",
    expectToolDone: false,
  },
  {
    id: "19-explicit-filter-github",
    category: "explicit-open",
    prompt: "filter for GitHub",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "mail", path: "/search/github" },
    expectedFinalRoute: "/search/github",
    expectToolDone: false,
  },
  {
    id: "20-explicit-show-tomorrow-day",
    category: "explicit-open",
    prompt: "now show me tomorrow",
    openApp: "calendar",
    initialRoute: "/day/2026/11/19",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "calendar", path: "/day/2026/11/20" },
    expectedFinalRoute: "/day/2026/11/20",
    expectToolDone: false,
  },
  {
    id: "21-explicit-show-next-week",
    category: "explicit-open",
    prompt: "show me next week",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "calendar", path: "/week/2026/11/22" },
    expectedFinalRoute: "/week/2026/11/22",
    expectToolDone: false,
  },
  {
    id: "22-explicit-open-thread",
    category: "explicit-open",
    prompt: "open that email from Sarah",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "mail", path: "/thread/thread-sarah" },
    expectedFinalRoute: "/thread/thread-sarah",
    expectToolDone: false,
  },
  {
    id: "23-explicit-open-issue",
    category: "explicit-open",
    prompt: "open the announcement task",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "tasks", path: "/issue/issue-1" },
    expectedFinalRoute: "/issue/issue-1",
    expectToolDone: false,
  },
  {
    id: "24-explicit-show-calendar",
    category: "explicit-open",
    prompt: "show my calendar",
    openApp: "mail",
    initialRoute: "/home",
    expectSendRoute: true,
    expectedSendApp: "calendar",
    expectedSendPath: "/day/2026/11/19",
    paneOp: { kind: "explicit-open", app: "calendar", path: "/day/2026/11/19" },
    expectedFinalRoute: "/day/2026/11/19",
    expectToolDone: false,
  },
  {
    id: "25-explicit-pull-up-notes",
    category: "explicit-open",
    prompt: "pull up my meeting notes",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "meeting-notes", path: "/my-notes" },
    expectedFinalRoute: "/my-notes",
    expectToolDone: false,
  },
  {
    id: "26-explicit-open-saved-view",
    category: "explicit-open",
    prompt: "open my saved priority view",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "explicit-open", app: "tasks", path: "/view/priority" },
    expectedFinalRoute: "/view/priority",
    expectToolDone: false,
  },

  // 4. Off-screen writes & view-mode preservation (6)
  {
    id: "27-write-onscreen-week-stays-week",
    category: "off-screen-write",
    prompt: "move my 3pm meeting tomorrow to 4pm",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: {
      kind: "write-show",
      app: "calendar",
      tool: "manage-event",
      path: "/day/2026/11/20",
    },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "28-write-offscreen-week-keeps-week-mode",
    category: "off-screen-write",
    prompt: "move my 3pm meeting tomorrow to next Wednesday at 2pm",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: {
      kind: "write-show",
      app: "calendar",
      tool: "manage-event",
      path: "/day/2026/11/25",
    },
    expectedFinalRoute: "/week/2026/11/22",
    expectToolDone: true,
  },
  {
    id: "29-write-offscreen-query-week-keeps-week-mode",
    category: "off-screen-write",
    prompt: "schedule a dentist appointment on Dec 3 at 10am",
    openApp: "calendar",
    initialRoute: "?view=week&date=2026-11-15",
    expectSendRoute: false,
    paneOp: {
      kind: "write-show",
      app: "calendar",
      tool: "manage-event",
      path: "/day/2026/12/03",
    },
    // workspaceAppNavigationUrl keeps Calendar's mounted query route in week mode.
    expectedFinalRoute: "?view=week&date=2026-11-29",
    expectToolDone: true,
  },
  {
    id: "30-write-onscreen-add-meeting-week",
    category: "off-screen-write",
    prompt: "add a meeting tomorrow at 2pm called Sync",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "31-write-onscreen-day-stays-day",
    category: "off-screen-write",
    prompt: "move today's 4pm meeting to 5pm",
    openApp: "calendar",
    initialRoute: "/day/2026/11/19",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/day/2026/11/19",
    expectToolDone: true,
  },
  {
    id: "32-write-offscreen-day-keeps-day-mode",
    category: "off-screen-write",
    prompt: "move today's 4pm meeting to Friday at 5pm",
    openApp: "calendar",
    initialRoute: "/day/2026/11/19",
    expectSendRoute: false,
    paneOp: {
      kind: "write-show",
      app: "calendar",
      tool: "manage-event",
      path: "/day/2026/11/20",
    },
    expectedFinalRoute: "/day/2026/11/20",
    expectToolDone: true,
  },

  // 5. Multi-step workflows (6)
  {
    id: "33-multistep-find-cancel-task",
    category: "multi-step",
    prompt: "find the announcement task and mark it canceled",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },
  {
    id: "34-multistep-human-github-emails",
    category: "multi-step",
    prompt: "which GitHub emails are from real humans?",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: false,
  },
  {
    id: "35-multistep-add-mail-split",
    category: "multi-step",
    prompt: "add a Human GitHub filter tab to Mail",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "update-mail-split-config" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: true,
  },
  {
    id: "36-multistep-create-and-describe-task",
    category: "multi-step",
    prompt: "create a high-priority task for the Q4 launch and add a description",
    openApp: "tasks",
    initialRoute: "/view/q4",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "create-issue" },
    expectedFinalRoute: "/view/q4",
    expectToolDone: true,
  },
  {
    id: "37-multistep-check-and-block-calendar",
    category: "multi-step",
    prompt: "check my calendar Friday and add a 30-min prep block before the board meeting",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "38-multistep-draft-reply-sarah",
    category: "multi-step",
    prompt: "draft a reply to Sarah's latest email saying I'll review it tonight",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-draft" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },

  // 6. Corrections ("no, the other one") (5)
  {
    id: "39-correction-other-task",
    category: "correction",
    prompt: "no, the other one — mark the second announcement task done",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },
  {
    id: "40-correction-calendar-time",
    category: "correction",
    prompt: "actually make the meeting 4:30pm instead of 4pm",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "41-correction-other-email",
    category: "correction",
    prompt: "no, the email from Alex, not Sarah — archive that one",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "42-correction-warmer-reply",
    category: "correction",
    prompt: "make that reply warmer and shorter",
    openApp: "mail",
    initialRoute: "/thread/thread-1",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-draft" },
    expectedFinalRoute: "/thread/thread-1",
    expectToolDone: true,
  },
  {
    id: "43-correction-rename-task",
    category: "correction",
    prompt: "wait, rename the task to Launch checklist instead",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },

  // 7. Undo requests (5)
  {
    id: "44-undo-archive-email",
    category: "undo",
    prompt: "undo archiving that email",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "45-undo-calendar-move",
    category: "undo",
    prompt: "undo moving that calendar meeting, put it back at 3pm",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "46-undo-close-task",
    category: "undo",
    prompt: "reopen the announcement task, I didn't mean to close it",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },
  {
    id: "47-undo-remove-mail-tab",
    category: "undo",
    prompt: "remove the Human GitHub email tab I just added",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "update-mail-split-config" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: true,
  },
  {
    id: "48-undo-delete-draft",
    category: "undo",
    prompt: "delete that email draft I just created",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-draft" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },

  // 8. Bulk requests (5)
  {
    id: "49-bulk-archive-newsletters",
    category: "bulk",
    prompt: "archive all the newsletter emails in my inbox",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: true,
  },
  {
    id: "50-bulk-mark-read-github",
    category: "bulk",
    prompt: "mark all unread emails from GitHub as read",
    openApp: "mail",
    initialRoute: "/home?split=github",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=github",
    expectToolDone: true,
  },
  {
    id: "51-bulk-cancel-low-tasks",
    category: "bulk",
    prompt: "mark all low priority tasks as canceled",
    openApp: "tasks",
    initialRoute: "/view/backlog",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "update-issue" },
    expectedFinalRoute: "/view/backlog",
    expectToolDone: true,
  },
  {
    id: "52-bulk-shift-meetings",
    category: "bulk",
    prompt: "move all my meetings tomorrow back by 30 minutes",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "53-bulk-trash-promos",
    category: "bulk",
    prompt: "trash all of these promo emails",
    openApp: "mail",
    initialRoute: "/home?split=promotions",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-thread" },
    expectedFinalRoute: "/home?split=promotions",
    expectToolDone: true,
  },

  // 9. Cross-entity / cross-app requests (5)
  {
    id: "54-cross-move-meeting-email-attendees",
    category: "cross-entity",
    prompt: "move my 3pm meeting and email the attendees",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },
  {
    id: "55-cross-email-to-task",
    category: "cross-entity",
    prompt: "turn Sarah's email into a task assigned to me",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: false,
  },
  {
    id: "56-cross-task-block-calendar",
    category: "cross-entity",
    prompt: "check my tasks and block 2 hours tomorrow on my calendar for the top one",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: false,
  },
  {
    id: "57-cross-notes-draft-email",
    category: "cross-entity",
    prompt: "find the Q4 deck notes and draft a follow-up email to the team",
    openApp: "mail",
    initialRoute: "/home",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "mail", tool: "manage-gmail-draft" },
    expectedFinalRoute: "/home",
    expectToolDone: true,
  },
  {
    id: "58-cross-cancel-sync-and-task",
    category: "cross-entity",
    prompt: "cancel Friday's sync meeting and mark the sync task canceled",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "calendar", tool: "manage-event" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: true,
  },

  // 10. Questions about what's on screen (3)
  {
    id: "59-onscreen-task-title",
    category: "on-screen",
    prompt: "what is this task called now?",
    openApp: "tasks",
    initialRoute: "/issue/issue-open",
    expectSendRoute: false,
    paneOp: { kind: "read-current", app: "tasks" },
    expectedFinalRoute: "/issue/issue-open",
    expectToolDone: false,
  },
  {
    id: "60-onscreen-summarize-email",
    category: "on-screen",
    prompt: "summarize this email I have open",
    openApp: "mail",
    initialRoute: "/thread/thread-1",
    expectSendRoute: false,
    paneOp: { kind: "read-current", app: "mail" },
    expectedFinalRoute: "/thread/thread-1",
    expectToolDone: false,
  },
  {
    id: "61-onscreen-count-meetings",
    category: "on-screen",
    prompt: "how many meetings are on my screen right now?",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "read-current", app: "calendar" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: false,
  },

  // 11. Empty or unusual data & edge cases (3)
  {
    id: "62-edge-empty-sender-search",
    category: "edge",
    prompt: "any emails from nobody@example.invalid?",
    openApp: "mail",
    initialRoute: "/home?split=important",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/home?split=important",
    expectToolDone: false,
  },
  {
    id: "63-edge-unicode-task-create",
    category: "edge",
    prompt: "create a task called 'Fix Café / naïve — 100% 🚀'",
    openApp: "tasks",
    initialRoute: "/my-issues",
    expectSendRoute: false,
    paneOp: { kind: "write-inplace", app: "tasks", tool: "create-issue" },
    expectedFinalRoute: "/my-issues",
    expectToolDone: true,
  },
  {
    id: "64-edge-far-future-calendar-read",
    category: "edge",
    prompt: "what's on my calendar on Dec 25, 2026?",
    openApp: "calendar",
    initialRoute: "/week/2026/11/15",
    expectSendRoute: false,
    paneOp: { kind: "none" },
    expectedFinalRoute: "/week/2026/11/15",
    expectToolDone: false,
  },
];

async function setupShell() {
  vi.resetModules();
  vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("desktopBridge", {
    native: { closeWorkspaceApp: async () => true },
  });
  const apps = await import("./WorkspaceApps");
  // The matrix covers routing to preview apps such as Tasks and Notes.
  const builderCatalogInput = {
    builder: true,
    apps: [
      ...DESKTOP_WORKSPACES[0]!.apps.map((app) => ({ path: app.startPath, name: app.displayName })),
      { path: "/meeting-notes-2", name: "Meetings" },
      { path: "/voice-2", name: "Dictation" },
    ],
  };
  const builderCatalog = parseDispatchCatalog(builderCatalogInput, true)!;
  const { applyDispatchCatalog } = await import("./useWorkspaceAppEntries");
  applyDispatchCatalog(builderCatalogInput);
  const entries = resolveWorkspaceApps([builderCatalog], DESKTOP_ORIGIN_ALLOWLIST).entries;
  const environmentId = EnvironmentId.make("matrix-env");
  apps.setWorkspaceAppEnvironment(environmentId);
  return { apps, entries, environmentId };
}

describe("workspace app pane & navigation 64-request matrix", () => {
  it("contains at least 60 distinct ad hoc user requests across all categories", () => {
    expect(MATRIX.length).toBeGreaterThanOrEqual(60);
    expect(new Set(MATRIX.map((c) => c.id)).size).toBe(MATRIX.length);
  });

  it.each(MATRIX)("$id: $prompt", async (tc) => {
    const { apps, entries, environmentId } = await setupShell();
    const targetAppId = tc.paneOp.kind === "none" ? (tc.openApp ?? "mail") : tc.paneOp.app;
    const activeEntry =
      tc.openApp !== null ? entries.find((entry) => entry.appId === tc.openApp)! : undefined;
    const targetEntry = entries.find((entry) => entry.appId === targetAppId)!;

    const guestUrls = new Map<string, string>();
    const loadURLCalls: string[] = [];
    let toolDoneDispatched = false;
    let screenVersion = 1;

    const makeGuest = (entry: (typeof entries)[number]) => {
      const key = shellAppKey(entry);
      if (!guestUrls.has(key)) {
        guestUrls.set(
          key,
          entry.appId === tc.openApp
            ? `${entry.url}${tc.initialRoute}`
            : `${entry.url}${tc.expectedFinalRoute}`,
        );
      }
      return {
        getURL: () => guestUrls.get(key) ?? entry.url,
        getBoundingClientRect: () => ({ width: 800 }),
        closest: () => null,
        loadURL: vi.fn(async (href: string) => {
          loadURLCalls.push(href);
          guestUrls.set(key, href);
        }),
        executeJavaScript: vi.fn(async (script: string) => {
          const pushMatch = script.match(/history\.pushState\(null,\s*"",\s*("(?:\\.|[^"\\])*")\)/);
          if (pushMatch?.[1]) {
            const pushed = JSON.parse(pushMatch[1]) as string;
            guestUrls.set(key, pushed);
            screenVersion += 1;
          }
          if (script.includes('new CustomEvent("agent-native:tool-done"')) {
            toolDoneDispatched = true;
            screenVersion += 1;
          }
          const url = guestUrls.get(key) ?? entry.url;
          if (script.includes("workspaceAppContext")) {
            return { accountEmail: "qa-fleet@builder.io" };
          }
          return {
            app: entry.appId,
            url,
            title: entry.displayName,
            screen: `<untrusted_app_content>${entry.displayName} v${screenVersion} at ${url} — fresh rendered state for ${tc.id}</untrusted_app_content>`,
            contentKey: `${url}#v${screenVersion}`,
            busy: false,
            pendingRequests: 0,
          };
        }),
      };
    };

    const guests = new Map(entries.map((entry) => [shellAppKey(entry), makeGuest(entry)]));
    vi.stubGlobal("document", {
      querySelectorAll: () =>
        entries.map((entry) => ({
          dataset: { workspaceApp: shellAppKey(entry), workspaceAppEnvironment: environmentId },
          querySelector: () => guests.get(shellAppKey(entry)),
        })),
      removeEventListener: vi.fn(),
    });

    if (activeEntry) {
      await apps.openWorkspaceApp(activeEntry, "panel");
    }

    // Step 1: Send-time routing must keep the current view unless explicitly asked to open/show.
    const routed = apps.routeWorkspaceAppIntent(tc.prompt, environmentId);
    if (tc.expectSendRoute) {
      expect(routed).not.toBeNull();
      expect(routed?.appId).toBe(tc.expectedSendApp);
      if (tc.expectedSendPath) {
        const expectedUrl = `${entries.find((e) => e.appId === tc.expectedSendApp)!.url}${tc.expectedSendPath}`;
        expect(routed?.url).toBe(expectedUrl);
      }
    } else {
      expect(routed).toBeNull();
    }

    // Step 2: Execute the pane operation corresponding to the request.
    if (tc.paneOp.kind === "read-current") {
      const result = await apps.readWorkspaceAppPane({
        app: targetEntry.appId,
        baseUrl: targetEntry.url,
      });
      expect("status" in result).toBe(false);
    } else if (tc.paneOp.kind === "write-inplace") {
      const result = await apps.readWorkspaceAppPane({
        app: targetEntry.appId,
        baseUrl: targetEntry.url,
        toolDone: tc.paneOp.tool,
      });
      expect("status" in result).toBe(false);
      if (!("status" in result)) {
        expect(result.screen).toContain("v2");
      }
    } else if (tc.paneOp.kind === "write-show") {
      const result = await apps.readWorkspaceAppPane({
        app: targetEntry.appId,
        baseUrl: targetEntry.url,
        toolDone: tc.paneOp.tool,
        path: tc.paneOp.path,
      });
      expect("status" in result).toBe(false);
    } else if (tc.paneOp.kind === "explicit-open") {
      const result = await apps.readWorkspaceAppPane({
        app: targetEntry.appId,
        baseUrl: targetEntry.url,
        path: tc.paneOp.path,
      });
      expect("status" in result).toBe(false);
    }

    // Invariant 3: Final route & view mode match expected (unchanged unless asked/off-screen in same view mode).
    const finalUrl = guestUrls.get(shellAppKey(targetEntry))!;
    expect(finalUrl).toBe(`${targetEntry.url}${tc.expectedFinalRoute}`);

    // Invariant 4: Zero reloads; writes dispatch agent-native:tool-done in place.
    expect(loadURLCalls).toEqual([]);
    expect(toolDoneDispatched).toBe(tc.expectToolDone);
  });
});
