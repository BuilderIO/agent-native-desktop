import { LABS_WORKSPACE_ID, LABS_WORKSPACE_NAME, type ShellAppEntry } from "./appProfile.ts";

// The desktop stage rebrands literal product names in host bundles. The guest keeps its own name.
export const T3_APP_ID = "t3";
export const T3_APP_NAME = `${T3_APP_ID.toLocaleUpperCase("en-US")} Code`;

const productNames = new Map([
  ["design", "Design"],
  ["clips", "Clips"],
  ["studio", "Studio"],
  ["mail-2", "Mail"],
  ["calendar-2", "Calendar"],
  ["content-2", "Docs"],
]);

// The same catalog ID in a connected workspace belongs to that workspace.
export function workspaceAppName(
  app: Pick<ShellAppEntry, "workspaceId" | "workspaceName" | "catalogId" | "displayName">,
) {
  if (app.workspaceId !== LABS_WORKSPACE_ID || app.workspaceName !== LABS_WORKSPACE_NAME)
    return app.displayName;
  return firstPartyAppName(app.catalogId, app.displayName);
}

export function firstPartyAppName(catalogId: string | undefined, displayName: string) {
  if (catalogId === "dispatch" && displayName === "Agent-Native") return "Agent-Native";
  const name = productNames.get(catalogId ?? "") ?? displayName;
  return "Agent-Native " + name.replace(/^Agent[ -]Native /, "");
}

// Home screen tiles sit inside Agent-Native, so the product prefix is redundant there.
export function compactAppName(name: string, workspaceId?: string) {
  return workspaceId === LABS_WORKSPACE_ID ? name.replace(/^Agent-Native /, "") : name;
}
