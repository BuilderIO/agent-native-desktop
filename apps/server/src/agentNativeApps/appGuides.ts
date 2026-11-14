import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: Read inbox/search in pane: /home; /search/<encoded q>; /thread/<id>. Reply: app_open click:"Reply",type:body;replace SAME draft. Send if asked: send-gmail-message.
manage-gmail-draft {operation:"create"|"update",id?,accountEmail,to,cc:[],bcc:[],subject,bodyText,threadId,inReplyToRfc822Id,references}; known RFC822 only.
manage-gmail-thread {accountEmail,clientMutationId:new UUID,operation:{type:"archive",threadIds:[id]}}; undo:new UUID,type:"set-label",threadIds:[id],labelId:"INBOX",change:"add".
get-mail-split-config/update-mail-split-config; keep settings+revision; query splits, show:"/home". No priority sort.`,
    tools: ["manage-gmail-thread", "manage-gmail-draft", "send-gmail-message"],
  },
  calendar: {
    text: `calendar: today/tomorrow/date → /day/YYYY/MM/DD; week → /week/YYYY/MM/DD. Read pane; truncated → list-events {from,to}. List by day+time. Own calendarId: cache/open day once. manage-event {operation:"create",calendarId,title,startAt,endAt,attendees:[],sendUpdates:"none"}; ISO offsets;show day. {operation:"update",eventId,...changes,sendUpdates:"none"}: SAME id;edit both times. list-events: no pane/full inventory.
update-calendar-view-settings; existing prefs; no saved filters/groups.`,
    tools: ["list-events", "manage-event"],
  },
  tasks: {
    text: `tasks: todo/plate → /my-issues; No sort? Chat priority;relist new. New/remind: create-issue {teamId,title,assigneeId:currentMemberId}, show:"/issue/{id}". Ids? list-workspace-data {} once;no guesses/other assignees.
update-issue {issueId,title?|description?|priority?|status?}, show:"/issue/<issueId>". High=2;status in_progress|done. "this/it": open id else last created. Write descriptions. Manual: app_open once,no path.
manage-saved-view(filters+sort,show:"/view/{id}"),manage-label,manage-custom-field; own only.`,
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
    `<workspace_apps>\n${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nagent_native_app_call({app,tool,arguments,show?,suggest?}): write+show; {id}=receipt. agent_native_app_tools({app,query}). No code edits.`,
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
