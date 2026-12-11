import { describe, expect, it } from "vite-plus/test";

import { COLLAPSED_APP_COUNT } from "./AppsLauncher";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  LABS_WORKSPACE_ID,
  desktopWorkspaces,
  parseDispatchCatalog,
  resolveWorkspaceApps,
} from "./appProfile";
import { groupWorkspaceApps } from "./workspaceAppGroups";

const CORE = ["Mail", "Calendar", "Docs", "Team Chat", "Clips", "Design"];

// Dispatch lists the Builder workspace's apps in its own order, with Clips and Design late.
const dispatchRows = [
  "tasks-2",
  "merge-2",
  "analytics-2",
  "meeting-notes-2",
  "voice-2",
  "decks-2",
  "brain-2",
  "forms-2",
  "mail-2",
  "calendar-2",
  "content-2",
  "slack-2",
  "clips",
  "design",
].map((id) => ({ id, name: "", path: `/${id}`, status: "ready" }));

function collapsedLabsNames(workspaces: Parameters<typeof resolveWorkspaceApps>[0]): string[] {
  const { entries } = resolveWorkspaceApps(workspaces, DESKTOP_ORIGIN_ALLOWLIST);
  const labs = groupWorkspaceApps(entries, [], []).find((group) => group.id === LABS_WORKSPACE_ID);
  return (labs?.entries ?? []).slice(0, COLLAPSED_APP_COUNT).map((entry) => entry.displayName);
}

describe("apps launcher under the prompt box", () => {
  it.each([
    ["a Builder member", true],
    ["anyone else", false],
  ])("leads with the core apps, Clips and Design included, for %s", (_who, builder) => {
    const workspace = parseDispatchCatalog({ apps: dispatchRows, builder }, true);
    expect(workspace).not.toBeNull();
    expect(collapsedLabsNames([workspace!]).slice(0, CORE.length)).toEqual(CORE);
  });

  it("leads with the core apps before Dispatch answers", () => {
    expect(collapsedLabsNames(desktopWorkspaces()).slice(0, CORE.length)).toEqual(CORE);
  });
});
