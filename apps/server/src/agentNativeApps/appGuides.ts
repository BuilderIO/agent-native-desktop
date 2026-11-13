import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: /home; /search/<encoded query>; /thread/<id>. Reply: app_open click:"Reply",type:body; replace SAME draft, never send.
manage-gmail-draft {operation:"create"|"update",id?,accountEmail,to,cc:[],bcc:[],subject,bodyText,threadId,inReplyToRfc822Id,references}; known headers only.
manage-gmail-thread {accountEmail,clientMutationId:new UUID,operation:{type:"archive",threadIds:[id]}}; undo: new UUID,type:"set-label",labelId:"INBOX",change:"add".
Customization: discover get-mail-split-config/update-mail-split-config; preserve settings+revision, add query split, show:"/home". No priority sort or code-edit tool; say unavailable in one line.`,
    tools: ["manage-gmail-thread", "manage-gmail-draft"],
  },
  calendar: {
    text: `calendar: /day/YYYY/MM/DD; cached own calendarId or open day once. manage-event {operation:"create",calendarId,title,startAt,endAt,attendees:[],sendUpdates:"none"}; ISO offsets, show day. Update SAME eventId; time changes need both times. list-events {from,to} only if pane unavailable or complete inventory requested.
Customization: discover update-calendar-view-settings, show day; existing preferences only. No arbitrary saved filter/grouping or code-edit tool; say unavailable in one line.`,
    tools: ["list-events", "manage-event"],
  },
  tasks: {
    text: `tasks: plate → /my-issues. create-issue {teamId,title}, show:"/issue/{id}"; cached teamId or list-workspace-data {}.
Customization: discover manage-saved-view (filters+sort, show:"/view/{id}"), manage-label, manage-custom-field. Own items only. No code-edit tool; unsupported changes get one honest line.`,
    tools: ["create-issue", "list-workspace-data"],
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
    `<workspace_apps>\nApps: ${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nCall: agent_native_app_call({app,tool,arguments,show?}); show in SAME call. {id} uses receipt id. Discover customization schemas via agent_native_app_tools({app,query}).`,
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
