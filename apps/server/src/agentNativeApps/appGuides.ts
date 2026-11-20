import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: Read pane (no path) or list-mail-for-chat {folder?,split?,query?,limit?}, read-mail-thread {threadId}; never flip /thread/<id> to read. Show /home or /search/<encoded> if asked; /thread/<id> only if asked. Reply: app_open click:"Reply",type:body;replace draft;never send.
manage-gmail-draft {operation:"create"|"update",id?,accountEmail,to,cc:[],bcc:[],subject,bodyText,threadId,inReplyToRfc822Id,references}; known RFC822; opens compose.
manage-gmail-thread {accountEmail,clientMutationId:UUID,operation:{type:"archive",threadIds:[id]}}; undo:type:"set-label",labelId:"INBOX",change:"add". Keep view.
get/update-mail-split-config (keep settings+revision; query splits, show:"/home").`,
    tools: ["list-mail-for-chat", "read-mail-thread", "manage-gmail-thread", "manage-gmail-draft"],
  },
  calendar: {
    text: `calendar: Read pane (no path) or list-events {from,to}. Writes keep view mode (omit show if visible; off-screen keeps /week/YYYY/MM/DD or /day/YYYY/MM/DD). Own: omit calendarId or "workspace-own-calendar"; no email IDs. manage-event {operation:"create",calendarId?,title,startAt,endAt,attendees:[],sendUpdates:"none"}; ISO offsets. {operation:"update",eventId,...changes,sendUpdates:"none"}: SAME id;edit both times.
update-calendar-view-settings (keep prefs).`,
    tools: ["list-events", "manage-event"],
  },
  tasks: {
    text: `tasks: todo/plate → /my-issues; No sort? Chat priority;relist new. create-issue {teamId,title,assigneeId:currentMemberId} (keep list; /issue/{id} only if asked). Ids? list-workspace-data {}.
update-issue {issueId,title?|description?|priority?|status?}; keep list (no show). High=2;status in_progress|done. "this/it": open id else last created. Manual: app_open,no path.
manage-saved-view(filters+sort,show:"/view/{id}"),manage-label,manage-custom-field.`,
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
    tool === "read-mail-thread"
  );
}

export function buildAppGuideContext(
  apps: ReadonlyArray<{ app: string; name: string; context?: WorkspaceAppPaneContext | undefined }>,
) {
  if (apps.length === 0) return { text: "", deliveredTools: [] };
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const sections = [
    `<workspace_apps>\n${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nagent_native_app_call({app,tool,arguments,show?,suggest?}): omit show to keep view; {id}=receipt. agent_native_app_tools({app,query}). No code edits.`,
  ];
  if (apps.some(({ app }) => !Object.hasOwn(guides, app)))
    sections.push("Others: agent_native_app_open reads; discover writes.");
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
