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
    const allApps = buildAppGuideContext(
      DESKTOP_WORKSPACES.flatMap(({ apps }) =>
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
    );
    expect(new TextEncoder().encode(allApps.text).byteLength).toBeLessThanOrEqual(2048);
    expect(new TextEncoder().encode(context.text).byteLength).toBeLessThanOrEqual(2048);
    expect(context.text).toContain("meeting-notes (Meeting Notes)");
    expect(context.text).not.toContain("crm");
    expect(context.text).toContain("show?,suggest?");
    expect(context.text).toContain("/week/YYYY/MM/DD");
    expect(context.text).toContain("list-events {from,to}");
    expect(context.text).toContain("list-mail-for-chat");
    expect(context.text).toContain("read-mail-thread");
    expect(context.text).toContain("aiPrompt");
    expect(context.text).not.toContain('click:"Reply"');
    expect(context.text).not.toContain("never flip /thread/<id> to read");
    expect(context.text).not.toContain("keep list (no show)");
    expect(context.text).not.toContain('show:"/issue/<issueId>"');
    expect(context.deliveredTools).toEqual([
      {
        app: "mail",
        tools: [
          "list-mail-for-chat",
          "read-mail-thread",
          "get-mail-split-config",
          "manage-gmail-thread",
          "manage-gmail-draft",
        ],
      },
      { app: "calendar", tools: ["list-events", "manage-event"] },
      { app: "tasks", tools: ["create-issue", "update-issue", "list-workspace-data"] },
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
      { app: "calendar", tools: ["list-events", "manage-event"] },
    ]);
    expect(appGuideToolReadonly("mail", "list-mail-for-chat")).toBe(true);
    expect(appGuideToolReadonly("mail", "read-mail-thread")).toBe(true);
    expect(appGuideToolReadonly("mail", "get-mail-split-config")).toBe(true);
    expect(appGuideToolReadonly("mail", "manage-gmail-thread")).toBe(false);
    expect(appGuideToolReadonly("mail", "manage-gmail-draft")).toBe(false);
    expect(appGuideToolReadonly("calendar", "manage-event")).toBe(false);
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
    expect(context.text).toContain("agent_native_app_tools({app,query})");
    expect(context.deliveredTools).toEqual([]);
  });
});
