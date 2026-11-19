import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

import { PANE_TAB_TOOLS } from "./appNavigate.ts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: list-mail-for-chat {folder:"inbox"} newest first;no split. navigate {threadId};search /search/<q>.
Reply:app_open {navigate:{threadId,compose:"reply",body}};unsent;chat one line.
manage-gmail-draft {operation:create|update|delete,id,accountEmail,to,cc,bcc,subject,bodyText,threadId,inReplyToRfc822Id,references}.
Send only if asked+approved;denial keeps draft open.`,
    tools: ["list-mail-for-chat", "manage-gmail-draft", "navigate", "view-screen"],
  },
  calendar: {
    text: `calendar: navigate {view:"calendar",calendarViewMode:day|week|month,date:YYYY-MM-DD,eventId|searchQuery};month=/month/YYYY/MM. truncated → list-events {from,to}. create-event {title,startAt,endAt} own cal. manage-event {operation:"update",eventId,...changes,sendUpdates:"none"}: same id;edit both times.
`,
    tools: ["list-events", "create-event", "manage-event", "navigate", "view-screen"],
  },
  analytics: {
    text: `analytics: search-workspace {text};get-project {projectId}. Queries/charts:edit notebook via app_tools,never html_render/chat.`,
    tools: ["search-workspace", "get-project", "navigate", "view-screen"],
  },
  tasks: {
    text: `tasks: todo:/my-issues;inbox:/inbox;reviews:/reviews. Create:create-issue {teamId,title,assigneeId:currentMemberId}. Draft:app_open {path:"/my-issues",click:"New issue"};click/type "Issue title","Add description…";keep unsaved;never create-issue. Ids:list-workspace-data {};no guesses/other assignees.
update-issue {issueId,title?|description?|priority?|status?}. High=2;status in_progress|done. this/it:last id. Show:navigate else /issue/<id>.
`,
    tools: ["create-issue", "update-issue", "list-workspace-data", "navigate", "view-screen"],
  },
} as const;

export function appGuideToolReadonly(app: string, tool: string): boolean | undefined {
  const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
  if (!guide?.tools.some((name) => name === tool)) return undefined;
  return (
    tool === "list-mail-for-chat" ||
    tool === "list-events" ||
    tool === "list-workspace-data" ||
    (app === "analytics" && (tool === "search-workspace" || tool === "get-project")) ||
    PANE_TAB_TOOLS.has(tool)
  );
}

/** Whether the app's content comes from its data tools, so its pane is only a visual. */
export function appGuideHasDataTools(app: string): boolean {
  const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
  return (
    guide?.tools.some((tool) => !PANE_TAB_TOOLS.has(tool) && appGuideToolReadonly(app, tool)) ??
    false
  );
}

export function buildAppGuideContext(
  apps: ReadonlyArray<{ app: string; name: string; context?: WorkspaceAppPaneContext | undefined }>,
) {
  if (apps.length === 0) return { text: "", deliveredTools: [] };
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const sections = [
    `<workspace_apps>\n${apps.map(({ app, name }) => `${app} (${name})`).join(",")}.\napp_call {app,tool,arguments};app_tools {app,query}. Read via list-*, not the pane (never mention it loading); show with app_open {navigate:{…}}; check with view-screen. Concepts:visible app must own it;named app switches. Keep unsent composers. Add feature:custom_app_prepare;no ask_app.Apps:agent_native_apps;all apps incl disconnected in chat.`,
  ];
  if (apps.some(({ app }) => !Object.hasOwn(guides, app)))
    sections.push(
      `Others: agent_native_app_open reads;create decks/designs/posts in-app. Deck>X:read deck;app_tools {app:"social",query:"create draft"};create/open unsent Social draft;not deck/chat.`,
    );
  if (apps.some(({ app }) => app === "meeting-notes"))
    sections.push(
      "meeting-notes:todos/follow-ups:list-meeting-action-items;/action-items. Named folder (even Customer calls):list-meeting-lists {search:title};match title;get-meeting-list {id};/list/<id>. /view/customer-calls is an overview, not a folder;never guess ids. If redirected,report it.",
    );
  if (apps.some(({ app }) => app === "automations")) sections.push("automations:/overview.");
  if (apps.some(({ app }) => app === "crm"))
    sections.push("crm:my tasks/to-dos:list-tasks;/tasks.");
  if (apps.some(({ app }) => app === "clips"))
    sections.push(
      "clips:voice notes=list-dictations;/dictate;stay in Clips unless Voice is named. Past:list-meetings {view:past};get-meeting {id};/meetings/<id>. Library redirect means Meetings lab disabled;report gate. Player:get-recording-player-data {recordingId};/r/<id>?panel=transcript (never /recording/<id>).",
    );
  if (apps.some(({ app }) => app === "brain"))
    sections.push("brain:indexing=get-indexing-overview;/admin/indexing-status, not /app.");
  if (apps.some(({ app }) => app === "product-analytics"))
    sections.push(
      "product-analytics:saved insights=list-insights;/insights?tab=all (saved list;bare /insights is overview);CRM Reports has no insights.",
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
        .byteLength <= 3072
    )
      sections.push(identity);
  }
  sections.push("</workspace_apps>");
  return { text: sections.join("\n"), deliveredTools };
}
