import { describe, expect, it } from "@effect/vitest";
import { DESKTOP_WORKSPACES } from "@agent-native/shell/appProfile";
import { appGuideToolReadonly, buildAppGuideContext } from "./appGuides.ts";

describe("workspace app guides", () => {
  it("bounds the full built-in context and includes only the supplied apps", () => {
    const context = buildAppGuideContext([
      { app: "mail", name: "Mail" },
      { app: "calendar", name: "Calendar" },
      { app: "tasks", name: "Tasks" },
      { app: "meeting-notes", name: "Meeting Notes" },
    ]);
    const allApps = buildAppGuideContext([
      ...DESKTOP_WORKSPACES.flatMap(({ apps }) =>
        apps.map(({ appId, displayName }) => ({
          app: appId,
          name: displayName,
          ...(appId === "calendar"
            ? {
                context: {
                  calendarId: "gcal_calendar_" + "x".repeat(220),
                  accountEmail: "user@example.com",
                  timeZone: "America/Los_Angeles",
                },
              }
            : {}),
        })),
      ),
      { app: "brain", name: "Brain" },
      { app: "product-analytics", name: "Product Analytics" },
    ]);
    expect(new TextEncoder().encode(allApps.text).byteLength).toBeLessThanOrEqual(3072);
    expect(new TextEncoder().encode(context.text).byteLength).toBeLessThanOrEqual(2048);
    expect(context.text).toContain("meeting-notes (Meeting Notes)");
    expect(context.text).not.toContain("crm");
    expect(context.text).toContain("Read via list-*, not the pane (never mention it loading)");
    expect(context.text).toContain("show with app_open {navigate:{…}}");
    expect(context.text).toContain("check with view-screen");
    expect(context.text).toContain("calendarViewMode:day|week|month,date:YYYY-MM-DD,eventId");
    expect(context.text).toContain("truncated → list-events {from,to}");
    // Routes the live apps serve: month has no day segment, the Tasks inbox is not My issues.
    expect(context.text).toContain("month=/month/YYYY/MM");
    expect(context.text).toContain("searchQuery");
    expect(context.text).toContain("inbox:/inbox;reviews:/reviews");
    expect(context.text).toContain("create-event {title,startAt,endAt}");
    expect(context.text).toContain('list-mail-for-chat {folder:"inbox"}');
    expect(context.text).toContain("navigate {threadId}");
    expect(context.text).toContain('app_open {navigate:{threadId,compose:"reply",body}}');
    expect(context.text).toContain("keep unsaved;never create-issue");
    expect(context.text).toContain("chat one line");
    // Reads and writes keep the user's view; a thread or issue opens only on request.
    expect(context.text).toContain("Never flip /thread/<id> to read");
    expect(context.text).toContain("Keep list;open only if asked.");
    expect(context.text).not.toContain("Show:navigate else /issue");
    expect(context.deliveredTools).toEqual([
      {
        app: "mail",
        tools: ["list-mail-for-chat", "manage-gmail-draft", "navigate", "view-screen"],
      },
      {
        app: "calendar",
        tools: ["list-events", "create-event", "manage-event", "navigate", "view-screen"],
      },
      {
        app: "tasks",
        tools: ["create-issue", "update-issue", "list-workspace-data", "navigate", "view-screen"],
      },
    ]);
    const withIdentity = buildAppGuideContext([
      {
        app: "calendar",
        name: "Calendar",
        context: {
          calendarId: "gcal_calendar_" + "x".repeat(220),
          accountEmail: "user@example.com",
          timeZone: "America/Los_Angeles",
        },
      },
    ]);
    expect(withIdentity.text).toContain('"calendarId":"workspace-own-calendar"');
    expect(withIdentity.text).not.toContain("gcal_calendar_");
    expect(new TextEncoder().encode(withIdentity.text).byteLength).toBeLessThanOrEqual(2048);
    const oversized = buildAppGuideContext([
      { app: "calendar", name: "Calendar", context: { accountEmail: "x".repeat(3000) } },
    ]);
    expect(oversized.text).not.toContain("cached pane identity");
    expect(oversized.deliveredTools).toEqual([
      {
        app: "calendar",
        tools: ["list-events", "create-event", "manage-event", "navigate", "view-screen"],
      },
    ]);
    expect(appGuideToolReadonly("calendar", "navigate")).toBe(true);
    expect(appGuideToolReadonly("mail", "view-screen")).toBe(true);
    expect(appGuideToolReadonly("mail", "list-mail-for-chat")).toBe(true);
    expect(appGuideToolReadonly("calendar", "manage-event")).toBe(false);
    expect(appGuideToolReadonly("calendar", "create-event")).toBe(false);
    expect(appGuideToolReadonly("calendar", "list-events")).toBe(true);
    expect(appGuideToolReadonly("tasks", "create-issue")).toBe(false);
    expect(appGuideToolReadonly("tasks", "update-issue")).toBe(false);
    expect(appGuideToolReadonly("tasks", "invented-tool")).toBeUndefined();
    const onlyMail = buildAppGuideContext([{ app: "mail", name: "Mail" }]);
    expect(onlyMail.text).not.toContain("manage-event");
    expect(onlyMail.text).not.toContain("Tasks");
    expect(buildAppGuideContext([])).toEqual({ text: "", deliveredTools: [] });
  });

  it("gives unknown apps look and targeted write discovery without crediting a schema", () => {
    const context = buildAppGuideContext([{ app: "custom", name: "My App" }]);
    expect(context.text).toContain("custom (My App)");
    expect(context.text).toContain("agent_native_app_open");
    expect(context.text).toContain("app_tools {app,query}");
    expect(context.text).toContain("create decks/designs/posts in-app");
    expect(context.deliveredTools).toEqual([]);
  });
});
