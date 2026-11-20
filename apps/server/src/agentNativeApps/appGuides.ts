import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: list-mail-for-chat {folder?,split?,query?,limit?}; read-mail-thread {threadId}.
manage-gmail-draft {operation:"create"|"update"|"delete",id?,accountEmail,to,cc:[],bcc:[],subject,bodyText,threadId?,inReplyToRfc822Id?,references?}; known RFC822 only; never send unless asked.
manage-gmail-thread {accountEmail,clientMutationId:new UUID,operation:{type:"archive"|"trash"|"mark-read"|"set-label",threadIds:[id],labelId?,change?}}; unarchive: set-label INBOX add.
get-mail-split-config / update-mail-split-config (keep settings+revision; supports query or aiPrompt splits). Routes: /home, /search/<encoded>, /thread/<id>.`,
    tools: [
      "list-mail-for-chat",
      "read-mail-thread",
      "get-mail-split-config",
      "manage-gmail-thread",
      "manage-gmail-draft",
    ],
  },
  calendar: {
    text: `calendar: list-events {from,to}. Own calendar: omit calendarId or use "workspace-own-calendar" (never email IDs).
manage-event {operation:"create"|"update"|"delete",calendarId?,eventId?,title?,startAt?,endAt?,attendees?:[],sendUpdates?:"none"|"all"}; ISO offsets; update edits both startAt+endAt on same eventId; default own calendar, no guests, sendUpdates:"none".
update-calendar-view-settings (keep prefs). Routes: /week/YYYY/MM/DD, /day/YYYY/MM/DD.`,
    tools: ["list-events", "manage-event"],
  },
  tasks: {
    text: `tasks: list-workspace-data {} (for teamId/currentMemberId/issues).
create-issue {teamId,title,description?,priority?,assigneeId:currentMemberId}; update-issue {issueId,title?,description?,priority?,status?} (high=2; status: todo|in_progress|done|canceled).
manage-saved-view (filters+sort), manage-label, manage-custom-field. Routes: /my-issues, /issue/<id>, /view/<id>.`,
    tools: ["create-issue", "update-issue", "list-workspace-data"],
  },
} as const;

export function appGuideToolReadonly(app: string, tool: string): boolean | undefined {
  const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
  if (!guide?.tools.some((name) => name === tool)) return undefined;
  return (
    tool === "list-events" ||
    tool === "list-workspace-data" ||
    tool === "list-mail-for-chat" ||
    tool === "read-mail-thread" ||
    tool === "get-mail-split-config"
  );
}

export function buildAppGuideContext(
  apps: ReadonlyArray<{ app: string; name: string; context?: WorkspaceAppPaneContext | undefined }>,
) {
  if (apps.length === 0) return { text: "", deliveredTools: [] };
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const sections = [
    `<workspace_apps>\n${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nagent_native_app_call({app,tool,arguments,show?,suggest?}); {id}=receipt. agent_native_app_tools({app,query}) for unlisted actions. No code edits.`,
  ];
  if (apps.some(({ app }) => !Object.hasOwn(guides, app)))
    sections.push(
      "Others: discover actions with agent_native_app_tools; read current screen with agent_native_app_open({app}).",
    );
  const identities: string[] = [];
  for (const { app, context } of apps) {
    const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
    if (guide !== undefined) {
      sections.push(guide.text);
      deliveredTools.push({ app, tools: guide.tools });
    }
    if (context && Object.keys(context).length) {
      const identity =
        app === "calendar" && context.calendarId
          ? { ...context, calendarId: WORKSPACE_OWN_CALENDAR }
          : context;
      identities.push(`${app} cached pane identity: ${JSON.stringify(identity)}`);
    }
  }
  for (const identity of identities) {
    if (
      new TextEncoder().encode([...sections, identity, "</workspace_apps>"].join("\n"))
        .byteLength <= 2048
    )
      sections.push(identity);
  }
  sections.push("</workspace_apps>");
  return { text: sections.join("\n"), deliveredTools };
}
