import { LABS_WORKSPACE_ID, LABS_WORKSPACE_NAME } from "@agent-native/shell";

// The one place a Store app's visible name is decided. Anything not listed keeps the name it ships with.
const workspaceNames: Readonly<Record<string, string>> = {
  "mail-2": "Agent Native Mail",
  "calendar-2": "Agent Native Calendar",
  "content-2": "Agent Native Docs",
};

export const T3_NAME = "T3 Code";

type NamedWorkspaceApp = {
  catalogId?: string;
  displayName: string;
  workspaceId: string;
  workspaceName: string;
  description?: string;
};

// Only Agent Native's own apps are renamed. A connected workspace's namesake keeps its name.
export const workspaceAppName = (app: NamedWorkspaceApp) =>
  app.workspaceId === LABS_WORKSPACE_ID && app.workspaceName === LABS_WORKSPACE_NAME
    ? (workspaceNames[app.catalogId ?? ""] ?? app.displayName)
    : app.displayName;

// The workspace is already in a canonical name, so the line under it says what the app does instead.
export const workspaceLine = (app: NamedWorkspaceApp) =>
  workspaceAppName(app).startsWith(app.workspaceName) ? (app.description ?? "") : app.workspaceName;
