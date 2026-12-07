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
}

export const STARTER_MODS: ReadonlyArray<StarterModOption> = [
  {
    id: "docs-editorial-seo",
    featured: true,
    permissions: {
      data: msg("The open document and its headings"),
      actions: msg("Check the outline and draft social copy in chat"),
      triggers: msg("When you use the editorial tools"),
    },
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    kind: "ui",
    title: msg("Editorial SEO Suite"),
    tagline: msg("Check headings for skipped levels and draft social copy from the open document."),
  },
  {
    id: "mail-triage-lanes",
    permissions: {
      data: msg("Inbox threads and your lane choices"),
      actions: msg("Move threads between private lanes"),
      triggers: msg("When you open Board in Mail"),
    },
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("3-Lane Triage Board"),
    tagline: msg("Sort inbox threads into Action, Waiting, and Reading."),
  },
  {
    id: "content-undo-one-change",
    permissions: {
      data: msg("The open document and its version history"),
      actions: msg("Revert individual block changes"),
      triggers: msg("When you choose Undo this change"),
    },
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    kind: "ui",
    title: msg("Undo One Change"),
    tagline: msg("Undo one saved edit and keep later changes."),
  },
];
