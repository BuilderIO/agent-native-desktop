import type { StarterModOption } from "../onboarding/starterCatalog";

/** The shipped catalog is empty; these listings exercise the store, state and prompt matching. */
export const FIXTURE_MODS: ReadonlyArray<StarterModOption> = [
  {
    id: "docs-editorial-seo",
    featured: true,
    permissions: {
      data: "The open document and its headings",
      actions: "Check the outline and draft social copy in chat",
      triggers: "When you use the editorial tools",
    },
    appCatalogId: "content-2",
    appName: "Docs",
    appIcon: "file",
    kind: "ui",
    title: "Editorial SEO Suite",
    tagline: "Check headings for skipped levels and draft social copy from the open document.",
  },
  {
    id: "mail-triage-lanes",
    permissions: {
      data: "Inbox threads and your lane choices",
      actions: "Move threads between private lanes",
      triggers: "When you open Board in Mail",
    },
    appCatalogId: "mail-2",
    appName: "Mail",
    appIcon: "mail",
    kind: "ui",
    title: "3-Lane Triage Board",
    tagline: "Sort inbox threads into Action, Waiting, and Reading.",
  },
  {
    id: "content-undo-one-change",
    permissions: {
      data: "The open document and its version history",
      actions: "Revert individual block changes",
      triggers: "When you choose Undo this change",
    },
    appCatalogId: "content-2",
    appName: "Docs",
    appIcon: "file",
    kind: "ui",
    title: "Undo One Change",
    tagline: "Undo one saved edit and keep later changes.",
  },
];
