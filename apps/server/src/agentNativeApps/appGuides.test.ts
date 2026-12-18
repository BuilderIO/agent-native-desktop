import { describe, expect, it } from "@effect/vitest";
import { DESKTOP_WORKSPACES } from "@agent-native/shell/appProfile";
import { appGuideHasDataTools, appGuideToolReadonly, buildAppGuideContext } from "./appGuides.ts";

describe("workspace app guides", () => {
  it("bounds the full built-in context and includes only the supplied apps", () => {
    const context = buildAppGuideContext([
      { app: "mail", name: "Mail" },
      { app: "calendar", name: "Calendar" },
      { app: "tasks", name: "Tasks" },
      { app: "meeting-notes", name: "Meeting Notes" },
    ]);
    const builtIns = [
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
      { app: "meeting-notes", name: "Meeting Notes" },
    ];
    expect(context.text).not.toContain("custom_app_prepare");
    const edits = buildAppGuideContext(builtIns, [], "mcp__t3-code__", {
      runtimeMode: "full-access",
      interactionMode: "default",
      localAppEditingEnabled: true,
    });
    expect(edits.text).toContain("mcp__t3-code__custom_app_prepare");
    expect(new TextEncoder().encode(edits.text).byteLength).toBeLessThanOrEqual(4096);
    const blocked = buildAppGuideContext(builtIns, [], "mcp__t3-code__", {
      runtimeMode: "auto",
      interactionMode: "plan",
      localAppEditingEnabled: false,
    });
    expect(new TextEncoder().encode(blocked.text).byteLength).toBeLessThanOrEqual(4096);
    const allApps = buildAppGuideContext(builtIns);
    const piApps = buildAppGuideContext(builtIns, [], "mcp__t3-code__");
    expect(new TextEncoder().encode(piApps.text).byteLength).toBeLessThanOrEqual(4096);
    expect(piApps.text).toContain("Link emails,events,messages,docs you name to their exact URL");
    expect(new TextEncoder().encode(allApps.text).byteLength).toBeLessThanOrEqual(4096);
    expect(new TextEncoder().encode(context.text).byteLength).toBeLessThanOrEqual(2636);
    for (const { text } of [context, allApps])
      expect(text).toContain("Link emails,events,messages,docs you name to their exact URL");
    expect(context.text).toContain("meeting-notes (Meeting Notes)");
    expect(context.text).not.toContain("crm");
    expect(context.text).toContain("Read:list-*(no loading note)");
    expect(context.text).toContain("show:app_open {navigate:{…}}");
    expect(context.text).toContain("check:view-screen");
    // An @-tag only names the app the user means; it does not pick a tool for the agent.
    expect(context.text).toContain(
      "Tag [@Name](app:<id>) in a user message=the user means app <id>;still choose tools yourself.",
    );
    expect(context.text).toContain("calendarViewMode:day|week|month,date:YYYY-MM-DD,eventId");
    expect(context.text).toContain("list-events {from,to}");
    expect(context.text).toContain("/week/YYYY/MM/DD");
    // Routes the live apps serve: month has no day segment, the Tasks inbox is not My issues.
    expect(context.text).toContain("month=/month/YYYY/MM");
    expect(context.text).toContain("searchQuery");
    expect(context.text).toContain("/my-issues,/inbox,/reviews");
    expect(context.text).toContain("create-event {title,startAt,endAt}");
    // Agents often skip loading Calendar's own instructions, so the rules for several moves live here.
    expect(context.text).toContain(
      'ONE manage-event {operation:"update",updates:[{eventId,startAt,endAt}]}',
    );
    expect(context.text).toContain("unless they say everything or name them");
    expect(context.text).toContain("never move meetings others organize");
    expect(context.text).toContain("list-mail-for-chat");
    expect(context.text).toContain("read-mail-thread");
    expect(context.text).toContain("aiPrompt");
    expect(context.text).toContain("navigate {threadId}");
    expect(context.text).toContain('app_open {navigate:{threadId,compose:"reply",body}}');
    expect(context.text).toContain("keep unsaved;never create-issue");
    // Unified contract in runtimeInstructions replaces per-app view rules; never open /issue after every write.
    expect(context.text).not.toContain('click:"Reply"');
    expect(context.text).not.toContain("never flip /thread/<id>");
    expect(context.text).not.toContain("keep list (no show)");
    expect(context.text).not.toContain("Show:navigate else /issue");
    // Team-dmg app guardrails restored within the size cap.
    expect(allApps.text).toContain("never guess ids");
    expect(allApps.text).toContain("never /recording/<id>");
    expect(context.deliveredTools).toEqual([
      {
        app: "mail",
        tools: [
          "list-mail-for-chat",
          "read-mail-thread",
          "get-mail-split-config",
          "manage-gmail-thread",
          "manage-gmail-draft",
          "navigate",
          "view-screen",
        ],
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
    expect(appGuideToolReadonly("mail", "read-mail-thread")).toBe(true);
    expect(appGuideToolReadonly("mail", "get-mail-split-config")).toBe(true);
    expect(appGuideToolReadonly("mail", "manage-gmail-thread")).toBe(false);
    expect(appGuideToolReadonly("mail", "manage-gmail-draft")).toBe(false);
    expect(appGuideToolReadonly("calendar", "manage-event")).toBe(false);
    expect(appGuideToolReadonly("calendar", "create-event")).toBe(false);
    expect(appGuideToolReadonly("calendar", "list-events")).toBe(true);
    expect(appGuideToolReadonly("tasks", "create-issue")).toBe(false);
    expect(appGuideToolReadonly("tasks", "update-issue")).toBe(false);
    expect(appGuideToolReadonly("tasks", "invented-tool")).toBeUndefined();
    expect(appGuideHasDataTools("mail")).toBe(true);
    expect(appGuideHasDataTools("custom")).toBe(false);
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
    expect(context.deliveredTools).toEqual([]);
  });

  it("includes disconnected app names for fast inventory replies without crediting their tools", () => {
    const context = buildAppGuideContext(
      [
        { app: "slides", name: "Decks" },
        { app: "design", name: "Design" },
        { app: "content", name: "Docs" },
        { app: "social", name: "Social" },
      ],
      [
        { app: "mail", name: "Mail" },
        { app: "calendar", name: "Calendar" },
        { app: "tasks", name: "Tasks" },
      ],
    );
    expect(new TextEncoder().encode(context.text).byteLength).toBeLessThanOrEqual(2048);
    expect(context.text).toContain("Not connected:Mail,Calendar,Tasks.");
    expect(context.text).not.toContain("calendar (Calendar)");
    expect(context.deliveredTools.map(({ app }) => app)).toEqual(["content"]);
  });

  it("guides open Docs notes into a saved checklist while keeping the Tasks guide", () => {
    const tasks = { app: "tasks", name: "Tasks" };
    const docs = { app: "content", name: "Docs" };
    const context = buildAppGuideContext([docs, tasks]);
    expect(context.text).toContain("currentPage.id");
    expect(context.text).toContain("update-content-page");
    expect(context.text).toContain("agent_native_app_call");
    expect(context.text).toContain(
      "append-content-checklist {pageId,expectedTitle:title,expectedBodyRevision:bodyRevision,tasks:string[]}",
    );
    expect(context.text).toContain("unchecked item with stated owners and dates");
    expect(context.text).toContain("Tasks only when named as the destination and available");
    expect(context.deliveredTools).toContainEqual({
      app: "content",
      tools: [
        "view-screen",
        "get-content-page",
        "append-content-checklist",
        "update-content-page",
        "create-content-page",
        "navigate",
      ],
    });
    const tasksOnly = buildAppGuideContext([tasks]);
    expect(context.text).toContain(
      tasksOnly.text.split("\n").find((line) => line.startsWith("tasks:"))!,
    );
    expect(tasksOnly.text).toContain("create-issue");
    expect(tasksOnly.text).not.toContain("update-content-page");
    expect(tasksOnly.text).not.toContain("append-content-checklist");
    expect(appGuideToolReadonly("content", "append-content-checklist")).toBe(false);
    expect(appGuideToolReadonly("content", "get-content-page")).toBe(true);
    expect(appGuideToolReadonly("content", "update-content-page")).toBe(false);
  });

  it("shows the registered workspace call for open Docs without rewriting app data", () => {
    const docs = { app: "content", name: "Docs agent_native_app_call" };
    const pi = buildAppGuideContext([docs], [], "mcp__t3-code__");
    const call = 'agent_native_app_call {"app":"content","tool":"view-screen","arguments":{}}';
    expect(pi.text).toContain("mcp__t3-code__" + call);
    expect(pi.text).toContain(
      'mcp__t3-code__agent_native_app_call {"app":"content","tool":"get-content-page","arguments":{"pageId":"<currentPage.id>"}}',
    );
    expect(pi.text).toContain(
      "mcp__t3-code__agent_native_apps;mcp__t3-code__agent_native_app_open",
    );
    expect(pi.text).toContain("content (Docs agent_native_app_call)");
    const standard = buildAppGuideContext([docs]);
    expect(standard.text).toContain("call view-screen for currentPage.id");
    expect(standard.text).not.toContain("mcp__t3-code__");
    expect(pi.deliveredTools).toEqual(standard.deliveredTools);
  });

  it("guides Docs on a cold connection and when a manifest supplies its tool catalog", () => {
    const docs = { app: "content", name: "Docs" };
    const cold = buildAppGuideContext([], [docs]);
    expect(cold.text).toContain("update-content-page");
    expect(cold.text).toContain("append-content-checklist");
    expect(cold.deliveredTools).toEqual([]);

    const withManifest = buildAppGuideContext([
      {
        ...docs,
        manifest: {
          aliases: [],
          domain: "Docs",
          intents: [],
          nouns: [],
          negatives: [],
          screens: [],
          viewPolicy: {},
        },
      },
    ]);
    expect(withManifest.text).toContain("update-content-page");
    expect(withManifest.text).toContain("append-content-checklist");
    expect(withManifest.deliveredTools).toEqual([]);
  });

  it.each([
    { organization: "Example", lockedSettings: ["localAppEditingEnabled"] },
    { organization: "Example", lockedSettings: [], limits: { maxRuntimeMode: "auto" as const } },
  ])("does not suggest unavailable permission changes under policy %o", (managedPolicy) => {
    const { text } = buildAppGuideContext([{ app: "slides", name: "Decks" }], [], "", {
      runtimeMode: "auto",
      interactionMode: "default",
      localAppEditingEnabled: false,
      managedPolicy,
    });
    expect(text).toContain("Blocked by administrator");
    expect(text).not.toMatch(/model picker|Settings → Labs|custom_app_prepare/);
  });

  it("tells the model the apps grid opens by itself so it answers without a tool call or a false failure", () => {
    const context = buildAppGuideContext(
      [{ app: "slides", name: "Decks" }],
      [{ app: "mail", name: "Mail" }],
    );
    expect(context.text).toContain("Show my apps:grid opens beside chat itself");
    expect(context.text).toContain("never say it cannot open");
    expect(context.deliveredTools).toEqual([]);
  });
});
