// First-party guide data lives server-side until each app publishes its own instructions.
const guides = {
  mail: {
    text: `mail: inbox /home?destination=mail; search /search/<encoded Gmail query> (from:github.com); thread /thread/<id>; compose /home?folder=drafts&draftId=<id>.
manage-gmail-thread {accountEmail,clientMutationId:new UUID,operation:{type:"archive",threadIds:[id]}}; undo: new UUID, operation:{type:"set-label",threadIds:[id],labelId:"INBOX",change:"add"}. Check returned status.
manage-gmail-draft {operation:"create",accountEmail,to:[email],cc:[],bcc:[],subject,bodyText}; update: same fields, operation:"update",id. Threaded reply needs threadId plus RFC822 headers inReplyToRfc822Id,references from the selected message; never invent.`,
    tools: ["manage-gmail-thread", "manage-gmail-draft"],
  },
  calendar: {
    text: `calendar: /day/YYYY/MM/DD; /week/YYYY/MM/DD; /event/<id>.
list-events {from,to}: ISO timestamps with explicit UTC offsets; returns own calendar IDs.
manage-event {operation:"create",calendarId:own calendar ID,title,startAt,endAt,attendees:[],sendUpdates:"none"}; ISO times with UTC offsets. Update {operation:"update",eventId,...changed fields,sendUpdates:"none"}; timing changes need both startAt,endAt. Optional fields: timeZone,location,description.`,
    tools: ["list-events", "manage-event"],
  },
} as const;

export function buildAppGuideContext(apps: ReadonlyArray<{ app: string; name: string }>) {
  if (apps.length === 0) return { text: "", deliveredTools: [] };
  const deliveredTools: { app: string; tools: ReadonlyArray<string> }[] = [];
  const sections = [
    `<workspace_apps>\nConnected apps: ${apps.map(({ app, name }) => `${app} (${name})`).join(", ")}.\nTool arguments for agent_native_app_call({app,tool,arguments}).`,
  ];
  for (const { app } of apps) {
    const guide = Object.hasOwn(guides, app) ? guides[app as keyof typeof guides] : undefined;
    if (guide === undefined)
      sections.push(
        `${app}: look: agent_native_app_open; write: agent_native_app_tools({app,query}).`,
      );
    else {
      sections.push(guide.text);
      deliveredTools.push({ app, tools: guide.tools });
    }
  }
  sections.push("</workspace_apps>");
  return { text: sections.join("\n"), deliveredTools };
}
