import { describe, expect, it } from "@effect/vitest";
import { DESKTOP_WORKSPACES } from "@agent-native/shell/appProfile";
import { buildAppGuideContext } from "./appGuides.ts";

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
        apps.map(({ appId, displayName }) => ({ app: appId, name: displayName })),
      ),
    );
    expect(new TextEncoder().encode(allApps.text).byteLength).toBeLessThanOrEqual(2048);
    expect(new TextEncoder().encode(context.text).byteLength).toBeLessThanOrEqual(2048);
    expect(context.text).toContain("meeting-notes (Meeting Notes)");
    expect(context.text).not.toContain("crm");
    expect(context.deliveredTools).toEqual([
      { app: "mail", tools: ["manage-gmail-thread", "manage-gmail-draft"] },
      { app: "calendar", tools: ["list-events", "manage-event"] },
    ]);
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
