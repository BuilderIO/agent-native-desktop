import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: /home inbox; /search/<encoded query>; /thread/<id>. Missing reply headers? app_open click:"Reply",type:body; follow-ups type replace SAME focused draft, never send.
manage-gmail-draft {operation:"create"|"update",id?,accountEmail,to,cc:[],bcc:[],subject,bodyText,threadId,inReplyToRfc822Id,references}; use only known RFC822 headers.
manage-gmail-thread {accountEmail,clientMutationId:new UUID,operation:{type:"archive",threadIds:[id]}}; undo with new UUID,type:"set-label",threadIds:[id],labelId:"INBOX",change:"add". Check status.`,
    tools: ["manage-gmail-thread", "manage-gmail-draft"],
  },
  calendar: {
    text: `calendar: /day/YYYY/MM/DD. Use cached own calendarId; if missing, open day once. Writes: show:"/day/YYYY/MM/DD".
manage-event {operation:"create",calendarId,title,startAt,endAt,attendees:[],sendUpdates:"none"}; ISO times with offsets. Update {operation:"update",eventId,...changes,sendUpdates:"none"}; time changes need startAt,endAt; SAME id. list-events {from,to} only if pane unavailable or user requests a complete inventory.`,
    tools: ["list-events", "manage-event"],
  },
  tasks: {
    text: `tasks: todo/plate → /my-issues. List follow-ups include the new task. "add a task"/"remind me" defaults to self: create-issue {teamId,title,assigneeId:currentMemberId}, show:"/issue/{id}". Unknown currentMemberId/teamId: list-workspace-data {} once. Never guess or assign others.
update-issue {issueId,title?|description?|priority?|status?}, show:"/issue/<issueId>". High=2; status in_progress|done. "this/it": open /issue/<id>, else last created issue. Descriptions: author the requested content. Manual edits: app_open once, no path.`,
    tools: ["create-issue", "update-issue", "list-workspace-data"],
  },
} as const;

export function appGuideToolReadonly(app: string, tool: string): boolean | undefined {
  const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
  if (!guide?.tools.some((name) => name === tool)) return undefined;
  return tool === "list-events" || tool === "list-workspace-data";
}

export function buildAppGuideContext(
  apps: ReadonlyArray<{ app: string; name: string; context?: WorkspaceAppPaneContext | undefined }>,
) {
  if (apps.length === 0) return { text: "", deliveredTools: [] };
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const sections = [
    `<workspace_apps>\nApps: ${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nagent_native_app_call({app,tool,arguments,show?}) writes and shows the result; {id}=receipt id.`,
  ];
  if (apps.some(({ app }) => !Object.hasOwn(guides, app)))
    sections.push(
      "Other apps: read agent_native_app_open; write agent_native_app_tools({app,query}).",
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
