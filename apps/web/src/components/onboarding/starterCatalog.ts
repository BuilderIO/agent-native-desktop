import { msg } from "gt-react";

type MsgText = string;

export type StarterModKind = "ai" | "ui";

export const MOD_PUBLISHER = "Agent-Native";
export const MOD_COMPATIBILITY = msg("Agent-Native app generation 2");
export const LOCAL_AGENT_TAGS_ID = "local-agent-tags";

export interface StarterModOption {
  readonly featured?: boolean;
  readonly isNew?: boolean;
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

export interface StarterPrompt {
  readonly id: string;
  readonly appName: MsgText;
  readonly title: MsgText;
  readonly tagline: MsgText;
  readonly prompt: string;
}

// IDs follow the Labs setups catalog. The wording describes one manual run.
export const STARTER_PROMPTS: ReadonlyArray<StarterPrompt> = [
  {
    id: "calendar-focus-blocks",
    appName: msg("Calendar"),
    title: msg("Focus Blocks"),
    tagline: msg("Find openings for deep work and review any meeting conflicts."),
    prompt:
      "Look at my calendar for the next five weekdays. Find a two-hour focus block between 9am and 5pm each day, with 15-minute buffers where possible. Show me the proposed blocks and any conflicts before changing my calendar.",
  },
  {
    id: "calendar-meeting-briefs",
    appName: msg("Calendar"),
    title: msg("Pre-Meeting Briefs"),
    tagline: msg("Draft a brief using recent emails, past notes, and open tasks."),
    prompt:
      "Ask which upcoming meeting I want to prepare for if it is unclear. Gather relevant recent emails, previous meeting notes, and open tasks for its participants from connected apps. Draft a three-bullet brief in this chat for me to review.",
  },
  {
    id: "meetings-to-tasks",
    appName: msg("Meetings"),
    title: msg("Meetings to Tasks"),
    tagline: msg("Draft tasks with suggested owners and dates from a meeting recap."),
    prompt:
      "Ask which finalized meeting recap I want to review if it is unclear. Extract concrete action items and suggest an owner and due date for each where the recap supports them. Show me the proposed tasks in this chat before creating anything.",
  },
];

// Only the flag-backed Labs setups and the live Tasks review belong in the installable catalog.
export const STARTER_MODS: ReadonlyArray<StarterModOption> = [
  {
    id: LOCAL_AGENT_TAGS_ID,
    appCatalogId: "dispatch",
    appName: msg("Agent-Native"),
    appIcon: "apps",
    kind: "ai",
    title: msg("Local Agent Tags"),
    tagline: msg("Send the open Mail, Docs, Team Chat, or Merge context to a named assistant."),
    permissions: {
      data: msg("Your request and the selected app’s visible content"),
      actions: msg("Send a private message to the selected assistant’s chat"),
      triggers: msg("When you tag an assistant from the app menu"),
    },
  },
  {
    id: "calendar-focus-blocks",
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
];
