import type { WorkspaceAppPaneContext } from "@t3tools/contracts";

import { PANE_TAB_TOOLS } from "./appNavigate.ts";

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail: list-mail-for-chat {folder:"inbox"} newest first;no split. navigate {threadId};search /search/<q>.
Reply: app_open {navigate:{threadId},click:"Reply",type:body}; draft in pane, unsent; chat one line.
manage-gmail-draft {operation:create|update|delete,id,accountEmail,to,cc,bcc,subject,bodyText,threadId,inReplyToRfc822Id,references}.
send-gmail-message(if asked) {accountEmail,clientMutationId:UUID,message:{to,cc,bcc,subject,bodyText,expectedDraft:{id,messageId}}}.
manage-gmail-thread {accountEmail,clientMutationId:UUID,operation:{type:"archive",threadIds}};undo {type:"set-label",threadIds,labelId:"INBOX",change:"add"}.
get/update-mail-split-config;keep revision.`,
    tools: [
      "list-mail-for-chat",
      "manage-gmail-thread",
      "manage-gmail-draft",
      "send-gmail-message",
      "navigate",
      "view-screen",
    ],
  },
  calendar: {
    text: `calendar: navigate {view:"calendar",calendarViewMode:day|week|month,date:YYYY-MM-DD,eventId|searchQuery}; month=/month/YYYY/MM. truncated → list-events {from,to}. New: create-event {title,startAt,endAt} own cal. manage-event {operation:"update",eventId,...changes,sendUpdates:"none"}: SAME id;edit both times.
update-calendar-view-settings;keep prefs;no saved filters.`,
    tools: ["list-events", "create-event", "manage-event", "navigate", "view-screen"],
  },
  tasks: {
    text: `tasks: todo/plate:/my-issues;inbox:/inbox;reviews:/reviews. No sort? Chat priority;relist new. New/remind: create-issue {teamId,title,assigneeId:currentMemberId}. Ids? list-workspace-data {} once;no guesses/other assignees.
update-issue {issueId,title?|description?|priority?|status?}. High=2;status in_progress|done. this/it: last id. Show: navigate else /issue/<id>.
manage-saved-view(filters+sort),manage-label,manage-custom-field;own only.`,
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
    `<workspace_apps>\n${apps.map(({ app, name }) => `${app} (${name})`).join(",")}.\nagent_native_app_call({app,tool,arguments,suggest?}). agent_native_app_tools({app,query}). Read via list-*, not the pane (never mention it loading); show with app_open {navigate:{…}}; check with view-screen. Writes show their result. No code edits.`,
  ];
  if (apps.some(({ app }) => !Object.hasOwn(guides, app)))
    sections.push(
      "Others: agent_native_app_open reads; create decks/designs/posts in-app (app_tools), not chat.",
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
