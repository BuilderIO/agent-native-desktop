import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { describe, expect, it } from "vite-plus/test";

import { deriveRecentApps, isRecentAppActive } from "./recentApps.logic";

const workspaceApp = (profileId: string) =>
  ({ profileId, displayName: profileId }) as ShellAppEntry;
const editor = (id: string) => ({ id, name: id }) as ArtcraftApp;

describe("deriveRecentApps", () => {
  it("keeps launch order and resolves workspace apps before installed editors", () => {
    const rows = deriveRecentApps({
      recent: ["notes", "mail", "gone", "figcraft"],
      workspaceEntries: [workspaceApp("mail"), workspaceApp("notes")],
      editors: [editor("figcraft"), editor("deckcraft")],
      installed: { figcraft: {}, deckcraft: {} },
    });
    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual([
      "workspace:notes",
      "workspace:mail",
      "editor:figcraft",
    ]);
  });

  it("drops hidden workspace apps and editors that are not installed", () => {
    const rows = deriveRecentApps({
      recent: ["dispatch", "figcraft"],
      workspaceEntries: [workspaceApp("mail")],
      editors: [editor("figcraft")],
      installed: {},
    });
    expect(rows).toEqual([]);
  });

  it("caps the list", () => {
    const entries = ["a", "b", "c", "d"].map(workspaceApp);
    const rows = deriveRecentApps({
      recent: ["a", "b", "c", "d"],
      workspaceEntries: entries,
      editors: [],
      installed: {},
      limit: 2,
    });
    expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
  });
});

describe("isRecentAppActive", () => {
  it("matches the open workspace app or editor only", () => {
    const [mail, figcraft] = deriveRecentApps({
      recent: ["mail", "figcraft"],
      workspaceEntries: [workspaceApp("mail")],
      editors: [editor("figcraft")],
      installed: { figcraft: {} },
    }) as [
      ReturnType<typeof deriveRecentApps>[number],
      ReturnType<typeof deriveRecentApps>[number],
    ];
    const state = { workspaceProfileId: "mail", editorId: null };
    expect(isRecentAppActive(mail, state)).toBe(true);
    expect(isRecentAppActive(figcraft, state)).toBe(false);
    expect(isRecentAppActive(figcraft, { workspaceProfileId: null, editorId: "figcraft" })).toBe(
      true,
    );
  });
});
