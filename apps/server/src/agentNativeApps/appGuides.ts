import type { AppCapabilityManifest } from "../../../../agent-native/shell/appCapabilityManifest.ts";
import type { AgentNativeAppTool } from "./AgentNativeAppClient.ts";
import {
  isManagedSettingPath,
  managedRuntimeModeDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type WorkspaceAppPaneContext } from "@t3tools/contracts/agentNativeApps";

import { PANE_TAB_TOOLS } from "./appNavigate.ts";

const MAX_GUIDE_BYTES = 3564;
const MAX_GUIDE_BYTES_WITH_DOCS = 4096;

export const WORKSPACE_OWN_CALENDAR = "workspace-own-calendar";

const guides = {
  mail: {
    text: `mail:list-mail-for-chat {folder?,split?,query?,limit?};read-mail-thread {threadId};navigate {threadId};/home,/search/<q>,/thread/<id>. Reply:app_open {navigate:{threadId,compose:"reply",body}}.
manage-gmail-draft {operation:create|update|delete,id?,accountEmail,to,cc,bcc,subject,bodyText,threadId?,inReplyToRfc822Id?,references?};send:asked+approved.
manage-gmail-thread {accountEmail,clientMutationId:UUID,operation:{type:archive|trash|mark-read|set-label,threadIds,labelId?,change?}}(unarchive:INBOX add). get/update-mail-split-config(settings+rev;query/aiPrompt).`,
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
  calendar: {
    text: `calendar:list-events {from,to};create-event {title,startAt,endAt};manage-event {operation:create|update|delete,eventId?,...}(ISO;own cal:omit/"workspace-own-calendar";no guests,sendUpdates:"none";update both times,same id);update-calendar-view-settings. navigate {view:"calendar",calendarViewMode:day|week|month,date:YYYY-MM-DD,eventId|searchQuery};/week/YYYY/MM/DD,/day/YYYY/MM/DD,month=/month/YYYY/MM.
Several events=ONE manage-event {operation:"update",updates:[{eventId,startAt,endAt}]} with every event the request changes;after approval change nothing else. Clear a day/move meetings=only those the user organizes with guests,to free times;leave solo blocks(focus,notes) unless they say everything or name them;never move meetings others organize. Request clear:call it,don't ask first;else one short question. Say what you left. Never guess he/she:"Ines organizes it, so it's up to them".`,
    tools: ["list-events", "create-event", "manage-event", "navigate", "view-screen"],
  },
  analytics: {
    text: `analytics:search-workspace {text};get-project {projectId}. Charts/queries:edit notebook via app_tools,not html_render/chat.`,
    tools: ["search-workspace", "get-project", "navigate", "view-screen"],
  },
  content: {
    text: (prefix: string) => {
      const call = prefix + "agent_native_app_call";
      const screen = prefix
        ? call + ' {"app":"content","tool":"view-screen","arguments":{}}'
        : "view-screen";
      const read = prefix
        ? "call " +
          call +
          ' {"app":"content","tool":"get-content-page","arguments":{"pageId":"<currentPage.id>"}}'
        : "get-content-page {pageId}";
      return `content (Docs). Use ${call} with app "content" for Docs pages. To turn open notes into tasks, to-dos, action items, next steps or a checklist, call ${screen} for currentPage.id, then ${read}. Use append-content-checklist {pageId,expectedTitle:title,expectedBodyRevision:bodyRevision,tasks:string[]} from that read. One plain text line per unchecked item with stated owners and dates. Preserve notes. Use Tasks only when named as the destination and available. Other edits: update-content-page {pageId,contentJson:string,expectedBodyRevision:bodyRevision}. create-content-page for requested new pages. navigate to show.`;
    },
    tools: [
      "view-screen",
      "get-content-page",
      "append-content-checklist",
      "update-content-page",
      "create-content-page",
      "navigate",
    ],
  },
  tasks: {
    text: `tasks:list-workspace-data {}(ids;no guesses). create-issue {teamId,title,assigneeId:currentMemberId};update-issue {issueId,title?,description?,priority?,status?}(high=2;todo|in_progress|done|canceled). Draft:app_open {path:"/my-issues",click:"New issue"}(keep unsaved;never create-issue). manage-saved-view,manage-label,manage-custom-field. /my-issues,/inbox,/reviews,/issue/<id>,/view/<id>.`,
    tools: ["create-issue", "update-issue", "list-workspace-data", "navigate", "view-screen"],
  },
} as const;

export function appGuideToolReadonly(app: string, tool: string): boolean | undefined {
  const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
  if (!guide?.tools.some((name) => name === tool)) return undefined;
  return (
    tool === "list-mail-for-chat" ||
    tool === "read-mail-thread" ||
    tool === "get-mail-split-config" ||
    tool === "get-content-page" ||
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

type AppEditing = {
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  localAppEditingEnabled: boolean;
  managedPolicy?: ManagedPolicySummary | undefined;
};

function editingGuide(access: AppEditing | undefined, prefix: string) {
  const unavailable = "No Labs app code edits or ask_app.";
  if (!access) return unavailable;
  const { runtimeMode, interactionMode, localAppEditingEnabled, managedPolicy } = access;
  if (
    managedRuntimeModeDenial(managedPolicy, "full-access") ||
    (!localAppEditingEnabled && isManagedSettingPath(managedPolicy, "localAppEditingEnabled"))
  )
    return unavailable + " Blocked by administrator.";
  const steps = [
    interactionMode === "plan" && "leave Plan mode",
    runtimeMode !== "full-access" &&
      "[Permissions](#an-permissions) (model picker, bottom right) → Full access if offered (commands/edits without prompts)",
    !localAppEditingEnabled && "Settings → Labs → [Local app editing](#an-local-app-editing)",
  ].filter(Boolean);
  return steps.length
    ? unavailable + " Desktop links + steps: " + steps.join(", ") + "."
    : `Labs features: ${prefix}custom_app_prepare (no ask_app).`;
}

export function buildAppGuideContext(
  apps: ReadonlyArray<{
    app: string;
    name: string;
    context?: WorkspaceAppPaneContext | undefined;
    manifest?: AppCapabilityManifest | undefined;
    tools?: readonly AgentNativeAppTool[] | undefined;
  }>,
  disconnected: ReadonlyArray<{ app: string; name: string }> = [],
  toolPrefix = "",
  localEditing?: AppEditing,
) {
  const hasDocs =
    apps.some(({ app }) => app === "content") || disconnected.some(({ app }) => app === "content");
  if (apps.length === 0 && !hasDocs) return { text: "", deliveredTools: [] };
  const maxGuideBytes = hasDocs ? MAX_GUIDE_BYTES_WITH_DOCS : MAX_GUIDE_BYTES;
  const inventory = apps.map(({ app, name }) => `${app} (${name})`).join(",");
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const editing = editingGuide(localEditing, toolPrefix);
  const sections = [
    `<workspace_apps>\n${inventory ? inventory + ".\n" : ""}Read:list-*(no loading note);show:app_open {navigate:{…}};check:view-screen. Visible app owns concepts;named switches. Keep unsent drafts. ${editing} Apps:listed above;${toolPrefix}agent_native_apps;${toolPrefix}agent_native_app_open;app_tools {app,query}.\nTag [@Name](app:<id>) in a user message=the user means app <id>;still choose tools yourself.`,
  ];
  // The open-page workflow applies before the app connects or returns its manifest.
  if (hasDocs) sections.push(guides.content.text(toolPrefix));
  if (apps.some(({ app, manifest }) => !manifest && app === "meeting-notes"))
    sections.push(
      "meeting-notes:todos:list-meeting-action-items;/action-items. Folder(incl Customer calls):list-meeting-lists {search};get-meeting-list {id};/list/<id>;never guess ids(/view/customer-calls=overview);report redirects.",
    );
  if (apps.some(({ app, manifest }) => !manifest && app === "automations"))
    sections.push("automations:/overview.");
  if (apps.some(({ app, manifest }) => !manifest && app === "crm"))
    sections.push("crm:tasks:list-tasks;/tasks.");
  if (apps.some(({ app, manifest }) => !manifest && app === "clips"))
    sections.push(
      "clips:voice=list-dictations;/dictate(stay unless Voice named). Past:list-meetings {view:past};get-meeting {id};/meetings/<id>(Library redirect=Meetings lab off). Player:get-recording-player-data {recordingId};/r/<id>?panel=transcript(never /recording/<id>).",
    );
  if (apps.some(({ app, manifest }) => !manifest && app === "brain"))
    sections.push("brain:indexing=get-indexing-overview;/admin/indexing-status,not /app.");
  if (apps.some(({ app, manifest }) => !manifest && app === "product-analytics"))
    sections.push(
      "product-analytics:insights=list-insights;/insights?tab=all(bare /insights=overview);CRM Reports has no insights.",
    );
  const identities: string[] = [];
  const withinBudget = (line: string) =>
    new TextEncoder().encode([...sections, line, "</workspace_apps>"].join("\n")).byteLength <=
    maxGuideBytes;

  for (const { app, name, context, manifest, tools } of apps) {
    const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
    if (manifest !== undefined || guide === undefined) {
      const text =
        manifest?.guide ??
        [
          manifest?.domain || name,
          manifest?.nouns.length ? `Entities: ${manifest.nouns.join(", ")}.` : "",
          manifest?.screens.length
            ? `Screens: ${manifest.screens.map((screen) => screen.path).join(", ")}.`
            : "",
          tools?.length
            ? `Tools: ${tools
                .slice(0, 8)
                .map((tool) => tool.name)
                .join(", ")}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ");
      const bytes = new TextEncoder().encode(text);
      const line = `${app}: ${new TextDecoder().decode(bytes.slice(0, 400), { stream: true })}`;
      if ((manifest || tools?.length) && withinBudget(line)) sections.push(line);
    } else {
      if (typeof guide.text === "string") sections.push(guide.text);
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
  if (disconnected.length > 0) {
    const disconnectedLine = `Not connected:${disconnected.map(({ name }) => name).join(",")}. Show my apps:grid opens beside chat itself;answer from the lists in one line,no tool,never say it cannot open.`;
    if (withinBudget(disconnectedLine)) sections.push(disconnectedLine);
  }
  for (const identity of identities) {
    if (withinBudget(identity)) sections.push(identity);
  }
  const linkLine =
    "Link emails,events,messages,docs you name to their exact URL;clicks open beside chat.";
  if (withinBudget(linkLine)) sections.push(linkLine);
  sections.push("</workspace_apps>");
  return { text: sections.join("\n"), deliveredTools };
}
