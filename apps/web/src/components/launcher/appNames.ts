// The one place a Store app's visible name is decided. Anything not listed keeps the name it ships with.
const workspaceNames: Readonly<Record<string, string>> = {
  "mail-2": "Agent Native Mail",
  "calendar-2": "Agent Native Calendar",
  "content-2": "Agent Native Docs",
};

type NamedWorkspaceApp = {
  catalogId?: string;
  displayName: string;
  workspaceId: string;
  workspaceName: string;
  description?: string;
};

// Agent Native's own workspace (the shell's Labs profile). Plain literals keep this module free of the shell import, which suites mock.
const OWN_WORKSPACE_ID = "beta";
const OWN_WORKSPACE_NAME = "Agent Native";

// Only Agent Native's own apps are renamed. A connected workspace's namesake keeps its name.
export const workspaceAppName = (app: NamedWorkspaceApp) =>
  app.workspaceId === OWN_WORKSPACE_ID && app.workspaceName === OWN_WORKSPACE_NAME
    ? (workspaceNames[app.catalogId ?? ""] ?? app.displayName)
    : app.displayName;

// The workspace is already in a canonical name, so the line under it says what the app does instead.
export const workspaceLine = (app: NamedWorkspaceApp) =>
  workspaceAppName(app).startsWith(app.workspaceName) ? (app.description ?? "") : app.workspaceName;
