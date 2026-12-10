import { msg } from "gt-react";

type MsgText = string;

export type StarterModKind = "ai" | "ui";

export const MOD_PUBLISHER = "Agent-Native";
export const MOD_COMPATIBILITY = msg("Agent-Native app generation 2");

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

// Only the flag-backed Labs setups and the live Tasks review belong in the installable catalog.
export const STARTER_MODS: ReadonlyArray<StarterModOption> = [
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
