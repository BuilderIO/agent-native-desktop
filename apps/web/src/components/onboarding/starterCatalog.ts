import { GUEST_STARTER_APPS } from "@agent-native/shell";
import { msg } from "gt-react";

type MsgText = string;

export type StarterModKind = "ai" | "ui";

export const MOD_PUBLISHER = "Agent-Native";
export const ASSISTANT_MENTIONS_MOD = "local-assistant-mentions";
export const MOD_COMPATIBILITY = msg("Built-in Agent-Native apps");

export interface StarterModOption {
  readonly featured?: boolean;
  readonly isNew?: boolean;
  readonly requiresCatalog?: boolean;
  readonly permissions: {
    readonly data: MsgText;
    readonly actions: MsgText;
    readonly triggers: MsgText;
  };
  readonly id: string;
  readonly appCatalogId: string;
  readonly appName: MsgText;
  readonly appIcon: string;
  readonly kind: StarterModKind;
  readonly title: MsgText;
  readonly tagline: MsgText;
  readonly defaultSelected?: boolean;
  readonly defaultEnabled?: boolean;
}

export const STARTER_MODS: ReadonlyArray<StarterModOption> = [
  {
    id: "clips-copy-chapters",
    appCatalogId: GUEST_STARTER_APPS["clips-copy-chapters"],
    appName: msg("Clips"),
    appIcon: "clips",
    kind: "ui",
    title: msg("Copy chapters"),
    tagline: msg("Preview and copy edited chapters as YouTube timestamps."),
    permissions: {
      data: msg("Chapter titles and edited times"),
      actions: msg("Preview and copy edited chapters as YouTube timestamps."),
      triggers: msg("Only when you choose the command"),
    },
  },
  {
    id: "clips-loop-selection",
    appCatalogId: GUEST_STARTER_APPS["clips-loop-selection"],
    appName: msg("Clips"),
    appIcon: "clips",
    kind: "ui",
    title: msg("Loop selection"),
    tagline: msg("Replay a selected transcript passage until you press Escape."),
    permissions: {
      data: msg("Transcript timing and playback"),
      actions: msg("Replay a selected transcript passage until you press Escape."),
      triggers: msg("Only when you choose the command"),
    },
  },
  {
    id: "design-stress-text",
    appCatalogId: GUEST_STARTER_APPS["design-stress-text"],
    appName: msg("Design"),
    appIcon: "design",
    kind: "ui",
    title: msg("Stress text"),
    tagline: msg("Expand labels by 35% without changing the design."),
    permissions: {
      data: msg("Selected screen"),
      actions: msg("Expand labels by 35% without changing the design."),
      triggers: msg("Only when you choose the command"),
    },
  },
  {
    id: "design-check-tap-zones",
    appCatalogId: GUEST_STARTER_APPS["design-check-tap-zones"],
    appName: msg("Design"),
    appIcon: "design",
    kind: "ui",
    title: msg("Check tap zones"),
    tagline: msg("Highlight small or overlapping touch targets."),
    permissions: {
      data: msg("Selected screen"),
      actions: msg("Highlight small or overlapping touch targets."),
      triggers: msg("Only when you choose the command"),
    },
  },
  {
    id: ASSISTANT_MENTIONS_MOD,
    requiresCatalog: true,
    appCatalogId: "dispatch",
    appName: msg("Agent-Native"),
    appIcon: "apps",
    kind: "ai",
    title: msg("Assistant Mentions"),
    tagline: msg("Tag a named desktop assistant in a Docs comment or Team Chat thread."),
    permissions: {
      data: msg("The comment or message you post and its originating discussion"),
      actions: msg("Open a discussion chat with your assistant and prepare a reply"),
      triggers: msg("When you post a mention of one of your assistants"),
    },
  },
  {
    id: "calendar-focus-blocks",
    requiresCatalog: true,
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ui",
    title: msg("Focus Blocks"),
    tagline: msg("Find two-hour openings and review a focus block before saving it."),
    permissions: {
      data: msg("Calendar availability"),
      actions: msg("Suggest available time and open the event editor"),
      triggers: msg("When you look for focus time in Calendar"),
    },
  },
  {
    id: "calendar-meeting-briefs",
    requiresCatalog: true,
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ai",
    title: msg("Pre-Meeting Briefs"),
    tagline: msg("Generate a private prep brief directly from a calendar event."),
    permissions: {
      data: msg("The calendar event and relevant information from connected apps"),
      actions: msg("Save a private prep brief"),
      triggers: msg("When you request a brief from a calendar event"),
    },
  },
  {
    id: "meetings-to-tasks",
    requiresCatalog: true,
    appCatalogId: "meeting-notes-2",
    appName: msg("Meetings"),
    appIcon: "notes",
    kind: "ai",
    title: msg("Meetings to Tasks"),
    tagline: msg("Turn saved meeting action items into task proposals for review."),
    permissions: {
      data: msg("Saved action items from your meeting notes"),
      actions: msg("Prepare task proposals for you to review"),
      triggers: msg("When you send meeting action items for review"),
    },
  },
  {
    id: "mail-priority-inbox",
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Priority Inbox"),
    tagline: msg("See the conversations that need your attention first."),
    featured: true,
    defaultEnabled: true,
    permissions: {
      data: msg("Inbox conversations and their importance"),
      actions: msg("Show the priority inbox"),
      triggers: msg("When you open Mail"),
    },
  },
  {
    id: "mail-split-pane",
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Split Reading Pane"),
    tagline: msg("Keep your inbox list open on the left while reading an email."),
    permissions: {
      data: msg("Your inbox and the email you open"),
      actions: msg("Show the message and inbox side by side"),
      triggers: msg("When you read a message in Mail"),
    },
  },
  {
    id: "mail-compose-dock",
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Docked Compose"),
    tagline: msg("Keep your inbox in view while writing a new message."),
    permissions: {
      data: msg("Your inbox and the draft you are writing"),
      actions: msg("Dock the compose window"),
      triggers: msg("When you start writing an email"),
    },
  },
  {
    id: "slack-priority-feed",
    appCatalogId: "slack-2",
    appName: msg("Team Chat"),
    appIcon: "hash",
    kind: "ui",
    title: msg("Priority Feed"),
    tagline: msg("Sort unread team activity by importance."),
    featured: true,
    defaultEnabled: true,
    permissions: {
      data: msg("Your unread team activity and its importance"),
      actions: msg("Show the priority feed"),
      triggers: msg("When you open Team Chat"),
    },
  },
  {
    id: "tasks-meeting-follow-ups",
    appCatalogId: "tasks-2",
    appName: msg("Tasks"),
    appIcon: "checklist",
    kind: "ai",
    title: msg("Meeting Follow-ups"),
    tagline: msg("Review agent-proposed tasks and edits from meetings before applying them."),
    isNew: true,
    permissions: {
      data: msg("Meeting follow-up proposals and the task list"),
      actions: msg("Show proposed task changes for you to accept or reject"),
      triggers: msg("When you open a meeting follow-up review"),
    },
  },
  {
    id: "merge-review-draft-tray",
    requiresCatalog: true,
    appCatalogId: "merge-2",
    appName: msg("Merge"),
    appIcon: "git-pull-request",
    kind: "ui",
    title: msg("Review draft tray"),
    tagline: msg("Keep your pending review comments in one tray."),
    permissions: {
      data: msg("Your unsent draft review comments on a pull request"),
      actions: msg("Jump to, discard and restore your unsent draft comments. Nothing is submitted"),
      triggers: msg("When you review a pull request"),
    },
  },
  {
    id: "mail-unanswered-questions",
    requiresCatalog: true,
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Unanswered questions"),
    tagline: msg("Check every question in a message before you reply."),
    permissions: {
      data: msg("The questions in the message you are replying to, and your reply draft"),
      actions: msg(
        "Show which questions your reply has not answered, and optionally insert an answer stub you can undo",
      ),
      triggers: msg("When you open a reply in Mail"),
    },
  },
  {
    id: "calendar-conflict-preview",
    requiresCatalog: true,
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ui",
    title: msg("Conflict Preview"),
    tagline: msg("See overlapping events and preview a new time before you save."),
    permissions: {
      data: msg(
        "Overlapping events you can see in Calendar, and an unsent draft of the event's time",
      ),
      actions: msg(
        "Show overlapping events and alternative times, and preview one in an unsent draft. Nothing is saved or sent, and attendee availability is not checked",
      ),
      triggers: msg("When you open an event that overlaps another"),
    },
  },
  {
    id: "slack-new-replies",
    requiresCatalog: true,
    appCatalogId: "slack-2",
    appName: msg("Team Chat"),
    appIcon: "hash",
    kind: "ui",
    title: msg("Reply Catch-up"),
    tagline: msg(
      "Compare new replies with your unsent draft, follow a source, and add a sentence you can undo.",
    ),
    permissions: {
      data: msg(
        "Replies already loaded in the thread you have open, and your saved unsent draft. Reopening keeps the draft and counts replies from its first save",
      ),
      actions: msg(
        "Compare replies with your draft, follow a source, and add an editable sentence to the draft. Undo works while the composer stays open. Nothing is sent and no model is used",
      ),
      triggers: msg("When you open a thread in Team Chat that has an unsent draft"),
    },
  },
  {
    id: "content-promise-checklist",
    requiresCatalog: true,
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    kind: "ui",
    title: msg("Reviewed Promise Checklist"),
    tagline: msg(
      "Find promises in your own note, jump to each one, and add a checklist you can undo.",
    ),
    permissions: {
      data: msg("The text of the note you have open. Nothing is sent anywhere"),
      actions: msg(
        "Find promises and jump to each one. Nothing is added until you choose Append reviewed, which adds a heading and a checklist. Undo appended block removes only that block",
      ),
      triggers: msg("When you open one of your notes in Docs"),
    },
  },
];
