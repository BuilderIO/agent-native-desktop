// @effect-diagnostics globalDate:off - Calendar paths use deterministic local civil dates.
export type IntentAppId =
  | "tasks"
  | "calendar"
  | "mail"
  | "analytics"
  | "slides"
  | "meeting-notes"
  | "content"
  | "crm"
  | "clips"
  | "automations"
  | "voice"
  | "brain"
  | "product-analytics";

export interface AppIntent {
  readonly appId: IntentAppId;
  readonly view: string;
  /** App-relative path; resolve against the catalog entry, never a hard-coded host. */
  readonly deepLink: string;
  readonly search?: string;
  /** A deterministic match the hosted route must not override (it picks Design for "design review"). */
  readonly firm?: boolean;
}

/** "What apps do I have": answered in chat; no app owns the workspace app list. */
export function isAppsListRequest(message: string): boolean {
  const text = message.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text || text.length > 200) return false;
  return (
    /\b(?:what|which) (?:\w+ )?apps\b.*\b(?:do i have|have i got|are (?:there|installed|available|in)|is there)\b/.test(
      text,
    ) ||
    /\b(?:show|list|see|view|open) (?:me )?(?:all )?(?:of )?(?:my|the|our|all)(?: [\w-]+){0,2} apps\b(?! (?:script|store|router))/.test(
      text,
    ) ||
    /^(?:list|show|my) apps\b/.test(text)
  );
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const voiceAppName =
  /\bvoice\b(?! (?:notes?|memos?|recordings?)\b)|\b(?:open|in|using|switch to) dictation\b/;

const namedApps: ReadonlyArray<readonly [string, RegExp]> = [
  ["mail", /\b(?:mail|gmail|e-?mail)\b/],
  ["calendar", /\bcalend[ae]r\b/],
  ["analytics", /(?<!product )\banalytics\b/],
  ["product-analytics", /\bproduct analytics\b/],
  ["brain", /\bbrain\b/],
  ["meeting-notes", /\bmeeting notes\b/],
  ["social", /\bsocial\b/],
  ["crm", /\bcrm\b/],
  ["clips", /\bclips\b/],
  ["voice", voiceAppName],
  ["automations", /\bautomations\b/],
  ["content", /\b(?:docs|notion)\b/],
  ["slides", /\b(?:decks|slides)\b/],
  ["tasks", /\b(?:in|using|switch to|go to|open) tasks\b/],
];

function calendarDate(text: string, now: Date): Date | null {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const named = text.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?\b/,
  );
  if (iso || named) {
    const year = iso?.[1] ?? named?.[3] ?? now.getFullYear();
    const month = iso?.[2] ?? months.indexOf(named![1]!.slice(0, 3)) + 1;
    const day = iso?.[3] ?? named![2];
    date.setFullYear(Number(year), Number(month) - 1, Number(day));
    return date.getFullYear() === Number(year) &&
      date.getMonth() === Number(month) - 1 &&
      date.getDate() === Number(day)
      ? date
      : null;
  }
  if (/\btomorrow\b/.test(text)) date.setDate(date.getDate() + 1);
  else if (/\byesterday\b/.test(text)) date.setDate(date.getDate() - 1);
  else {
    const weekday = weekdays.findIndex((day) => new RegExp(`\\b${day}\\b`).test(text));
    if (weekday >= 0) {
      const offset = (weekday - date.getDay() + 7) % 7;
      date.setDate(date.getDate() + (offset || (/\bnext\b/.test(text) ? 7 : 0)));
    } else if (/\bnext week\b/.test(text)) date.setDate(date.getDate() + 7);
    else if (/\blast week\b/.test(text)) date.setDate(date.getDate() - 7);
  }
  return date;
}

/** Follow-ups whose objects belong to the app already visible beside the chat. */
export function keepsWorkspaceAppContext(message: string, currentApp?: string | null): boolean {
  const text = message.trim().toLowerCase().replace(/\s+/g, " ");
  if (text.length > 4000 || /https?:\/\/|```/.test(text)) return false;
  if (namedApps.some(([app, pattern]) => app !== currentApp && pattern.test(text))) return false;
  if (
    /\b(?:this|that|these|those|here|it)\b|\bwhat(?:'s| is) (?:open|on (?:my |the )?screen)|\b(?:current|visible) (?:screen|view|app)\b/.test(
      text,
    )
  )
    return true;
  const concepts: Readonly<Record<string, RegExp>> = {
    crm: /\b(?:tasks?|to-?dos?|task list|need to do|lists?|contacts?|companies|people)\b/,
    social: /\b(?:schedule[d]?|queue|drafts?|posts?)\b/,
    analytics: /\b(?:projects?|notebooks?|queries|charts?|data|tables?)\b/,
    "meeting-notes": /\b(?:meetings?|action items?|to-?dos?|follow[ -]?ups?|folders?|lists?)\b/,
    tasks: /\b(?:tasks?|issues?|projects?|inbox)\b/,
    clips: /\b(?:meetings?|dictat\w*|voice notes?|audio notes?|insights?)\b/,
    "product-analytics": /\b(?:insights?|dashboards?|funnels?|retention|replay|events?)\b/,
    voice: /\b(?:dictat\w*|voice|audio|history|dictionary)\b/,
  };
  if (currentApp && concepts[currentApp]?.test(text)) return true;
  if (
    currentApp === "mail" &&
    /\b(?:draft|e-?mail|reply|send|follow[ -]?up|followup)\b/.test(text) &&
    !/\b(?:open|show|list|find|search|switch|go)\b.*\b(?:inbox|drafts|sent|trash)\b/.test(text)
  )
    return true;
  if (currentApp === "tasks")
    return /\b(?:task|issue)\b.*\b(?:called|named|title)\b|\b(?:rename|retitle) (?:it|this|that)\b/.test(
      text,
    );
  if (currentApp === "mail")
    return (
      /\breply\b|\bwrite back\b/.test(text) &&
      !/\b(?:social|post|comment|question|prompt)\b/.test(text)
    );
  if (currentApp === "content")
    return (
      /\b(?:write up|create|new|draft)\b/.test(text) &&
      /\b(?:doc|document|page|launch plan)\b/.test(text) &&
      !/\b(?:email|mail|calendar|deck|slide)\b/.test(text)
    );
  if (currentApp === "meeting-notes")
    return (
      /\b(?:last|latest|recent|previous)(?: few)? meetings?\b/.test(text) &&
      !/\b(?:calendar|schedule|agenda)\b/.test(text)
    );
  if (currentApp === "crm")
    return (
      /\b(?:show|open|find|list|my)\b.*\blists\b/.test(text) &&
      !/\b(?:task|todo|to-do|mail)\b/.test(text)
    );
  if (currentApp === "social")
    return (
      /\bdrafts?\b/.test(text) && !/\b(?:email|mail|gmail|reply|inbox|doc|document)\b/.test(text)
    );
  return false;
}

/** Bounded local routing; context is used only for explicit, short navigation follow-ups. */
export function classifyAppIntent(
  message: string,
  now: Date,
  currentApp?: string | null,
): AppIntent | null {
  if (message.length > 4000 || !Number.isFinite(now.getTime())) return null;
  const text = message
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
  if (!text || text.startsWith("/") || /```|https?:\/\//.test(text)) return null;
  if (/\b(?:don't|do not|never) (?:open|show|switch|navigate)\b/.test(text)) return null;
  if (
    /\b(?:code|typescript|javascript|python|sql|rust|regex|unit tests?|api|component|function|algorithm|parser|task scheduler)\b/.test(
      text,
    )
  )
    return null;
  const intent = (appId: IntentAppId, view: string, deepLink: string, firm?: true): AppIntent => ({
    appId,
    view,
    deepLink,
    ...(firm ? { firm } : {}),
  });

  const keepsContext = keepsWorkspaceAppContext(text, currentApp);
  const opensView =
    !/\b(?:add|create|delete|rename|mark|complete|edit|update|turn|make|write|draft)\b/.test(text);
  const taskList =
    /\b(?:my tasks|task list|to-?dos?|to do list|need to do|have to get done)\b/.test(text);
  if (opensView && taskList && ((currentApp === "crm" && keepsContext) || /\bcrm\b/.test(text)))
    return intent("crm", "tasks", "/tasks", true);
  const dictations =
    /\b(?:voice|audio) (?:notes?|memos?|recordings?)\b|\bdictations?\b|\bwhat i dictated\b/.test(
      text,
    );
  if (
    opensView &&
    (dictations || /\b(?:open|show) voice(?: history)?\b/.test(text)) &&
    (!keepsContext || currentApp === "clips" || currentApp === "voice")
  ) {
    const voice = voiceAppName.test(text) || (currentApp === "voice" && keepsContext);
    return voice
      ? intent("voice", "history", "/history", true)
      : intent("clips", "dictate", "/dictate", true);
  }
  if (
    opensView &&
    /\b(?:past meetings?|what meetings did i have)\b/.test(text) &&
    !/\b(?:calendar|calender|meeting notes)\b/.test(text) &&
    (!keepsContext || currentApp === "clips")
  )
    return intent("clips", "past-meetings", "/meetings?tab=past", true);
  if (
    opensView &&
    /\b(?:action items?|to-?dos?|follow[ -]?ups? i owe)\b/.test(text) &&
    ((currentApp === "meeting-notes" && keepsContext) ||
      /\b(?:meeting notes|from meetings)\b/.test(text))
  )
    return intent("meeting-notes", "action-items", "/action-items", true);
  if (/^(?:(?:open|show|list)(?: me)? )?(?:(?:my|the|our) )?automations[?.!]*$/.test(text))
    return intent("automations", "overview", "/overview", true);
  if (
    opensView &&
    /\b(?:how(?:'s| is) indexing going|(?:open|show|check|view)(?: me)?(?: the| my| brain)? indexing (?:status|progress))\b/.test(
      text,
    ) &&
    !keepsContext
  )
    return intent("brain", "indexing-status", "/admin/indexing-status", true);
  if (
    opensView &&
    /\bsaved insights?\b/.test(text) &&
    !keepsContext &&
    !namedApps.some(([app, pattern]) => app !== "product-analytics" && pattern.test(text))
  )
    return intent("product-analytics", "insights", "/insights?tab=all", true);
  if (keepsContext) return null;
  if (
    /^dictionary\b/.test(text) ||
    /\b(?:add|remove|new|my|custom|personal|private|open|show)\b[\w\s-]{0,30}\bdictionary\b/.test(
      text,
    )
  )
    return intent("voice", "dictionary", "/dictionary", true);

  const noteQuery =
    text.match(/\bsearch (?:my |the |our )?notes for (.+?)[?.!]*$/)?.[1] ??
    text.match(/\bfind (.+?) in (?:my |the |our )?notes[?.!]*$/)?.[1] ??
    text.match(/\bnotes mentioning (.+?)[?.!]*$/)?.[1];
  if (noteQuery)
    return intent("meeting-notes", "search", `/search?q=${encodeURIComponent(noteQuery)}`, true);

  const mailFilter = currentApp === "mail" ? text.match(/^filter for (.+?)[?.!]*$/)?.[1] : null;
  if (mailFilter) return intent("mail", "search", `/search/${encodeURIComponent(mailFilter)}`);

  if (
    /\b(?:meeting notes?|notes from (?:my |the |our )?(?:last |latest |previous )?meeting|(?:decide|decided|decisions|discuss|discussed)\b.*\b(?:standup|stand-up|meeting)|(?:standup|stand-up) notes|meeting (?:recap|summary|minutes)|summarize (?:my |the |our )?(?:last |latest )?meeting)\b/.test(
      text,
    )
  )
    return intent("meeting-notes", "my-notes", "/my-notes");
  if (
    /\b(?:decks?|slides|slide deck|presentations?)\b/.test(text) &&
    !/\b(?:deck of cards|patio|wooden deck|slide tackle)\b/.test(text)
  )
    return intent("slides", "decks", "/");
  // Notebooks are Analytics projects; the hosted pick reads "notes" into them.
  if (/\bnotebooks?\b/.test(text)) return intent("analytics", "dashboard", "/home", true);
  if (
    /\b(?:analytics|dashboard|signups?|sign-ups|conversion|retention|churn|pageviews?|revenue trends?|traffic metrics)\b/.test(
      text,
    )
  )
    return intent("analytics", "dashboard", "/home");
  if (
    /\b(?:tasks?|issues?) inbox\b|\binbox\b.*\b(?:tasks?|issues?)\b/.test(text) ||
    (currentApp === "tasks" && /\bnotifications\b/.test(text))
  )
    return intent("tasks", "inbox", "/inbox");
  if (
    (/\b(?:todo|to-do|to do list|tasks?|my issues|on my plate)\b/.test(text) ||
      /\bwhat do i (?:need to do|have to get done)\b/.test(text)) &&
    !/\b(?:task runner|event loop|multitask)\b/.test(text)
  )
    return intent("tasks", "my-list", "/my-issues");

  const doc = String.raw`(?:docs?|documents?|pages?)`;
  if (
    !/\b(?:readme|docstrings?|jsdoc|changelog|doc ?comments?|landing pages?|web ?pages?)\b/.test(
      text,
    ) &&
    (new RegExp(String.raw`\b(?:my|recent|latest) (?:[\w-]+ ){0,3}${doc}\b`).test(text) ||
      /\b(?:open|pull up|find|search|draft|write up|new|create)\b(?: (?:me|a|an|the|for))* (?:[\w-]+ ){0,3}docs?\b/.test(
        text,
      ) ||
      /\bpages? about\b|\bnotion (?:pages?|specs?|docs?)\b|\b(?:from|in) notion\b/.test(text))
  ) {
    const search =
      text.match(/\bsearch (?:my |the |our )?(?:docs?|documents?|pages?) for (.+?)[?.!]*$/)?.[1] ??
      text.match(/\bfind (.+?) docs?[?.!]*$/)?.[1] ??
      text.match(/\bpages? about (.+?)[?.!]*$/)?.[1];
    return {
      ...intent("content", search ? "search" : "home", "/home"),
      ...(search ? { search } : {}),
    };
  }

  const mail =
    /\b(?:e-?mails?|inbox|in box|mail|gmail|compose|reply)\b/.test(text) ||
    /\b(?:open|show|my) (?:me )?(?:the |my )?drafts?\b/.test(text);
  if (
    mail &&
    !/\b(?:essay|poem|novel|blog|contract|proposal|reply to (?:this |the )?(?:question|prompt))\b/.test(
      text,
    )
  ) {
    const viewText = text.replace(/\b(?:don't|do not|never)\b[^.!?;—]*/g, "");
    // "this email" is the one the open Mail pane shows; moving the pane would lose it.
    if (
      currentApp === "mail" &&
      /\b(?:this|that) (?:e-?mail|message|thread|mail|conversation|one)\b|\breply to (?:it|this|that)\b/.test(
        viewText,
      )
    )
      return null;
    if (/\b(?:draft|drafts|reply)\b/.test(viewText))
      return intent("mail", "drafts", "/home?folder=drafts");
    if (/\b(?:compose|write|new|send)\b/.test(viewText))
      return intent("mail", "compose", "/home?compose=1");
    const sender = viewText
      .match(/\bfrom\s+([\p{L}\p{N}@._+'-]+(?: [\p{L}'-]+){0,2})/u)?.[1]
      ?.split(/\s+(?:about|regarding|in|this|last|today|yesterday|please)\b/)[0];
    if (sender) {
      const query = `from:${sender.includes(" ") ? JSON.stringify(sender) : sender}`;
      return intent("mail", "search", `/search/${encodeURIComponent(query)}`);
    }
    return intent("mail", "inbox", "/home");
  }

  // Bare "notes" is a meeting note unless another app or sense of the word owns it.
  if (
    (/\b(?:design|sprint|product|planning|weekly|quarterly|project|team) (?:review|retro|sync)s?\b/.test(
      text,
    ) ||
      /\bnotes?\b/.test(text)) &&
    !/\b(?:release|patch|sticky|speaker|cover|liner|foot|end|side|study|lecture|apple|keep|notion) ?notes?\b|\bnotes? (?:app|taking)\b|\btake (?:a )?notes?\b|\bnote to self\b|\b(?:calendar|schedule|agenda|events?|invites?)\b/.test(
      text,
    )
  )
    return intent("meeting-notes", "my-notes", "/my-notes", true);

  // Calendar's month route has no day segment: /month/YYYY/MM.
  const monthName = text.match(
    /\b(?:in |for )(jan(?:uary)?|feb(?:ruary)?|march|apr(?:il)?|june|july|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?! \d)/,
  )?.[1];
  const relativeMonth = text.match(/\b(next|last|this) month\b/)?.[1];
  if (
    (/\b(?:calendar|calender|schedule|agenda|meetings?)\b/.test(text) ||
      currentApp === "calendar") &&
    (relativeMonth || monthName || /\bmonth(?:ly)? view\b/.test(text))
  ) {
    const month = new Date(now.getFullYear(), now.getMonth(), 1, 12);
    if (relativeMonth === "next") month.setMonth(month.getMonth() + 1);
    else if (relativeMonth === "last") month.setMonth(month.getMonth() - 1);
    else if (monthName) {
      const index = months.indexOf(monthName.slice(0, 3));
      month.setMonth(index < month.getMonth() ? index + 12 : index);
    }
    const path = `${month.getFullYear()}/${String(month.getMonth() + 1).padStart(2, "0")}`;
    return intent("calendar", "month", `/month/${path}`);
  }

  const calendar =
    /\bwhat (?:does|will) my day look like\b/.test(text) ||
    /\b(?:calendar|calender|schedule|agenda|appointments?|meetings?|am i free|am i busy)\b/.test(
      text,
    ) ||
    /\b(?:what(?:'s| is| do i have)|anything)\b.*\b(?:going on|on today|on tomorrow|happening today|happening tomorrow)\b/.test(
      text,
    ) ||
    (currentApp === "calendar" &&
      /^(?:and |now |please )?(?:(?:show|open) (?:me )?)?(?:(?:my |the )?(?:day|week)(?: view)?(?: for )?)?(?:today|tomorrow|yesterday|this week|next week|last week|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d{4}-\d{2}-\d{2})[?.!]*$/.test(
        text,
      ));
  if (calendar) {
    const date = calendarDate(text, now);
    if (!date) return null;
    const view = /\bweek\b/.test(text) ? "week" : "day";
    if (view === "week") date.setDate(date.getDate() - date.getDay());
    const path = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("/");
    return intent("calendar", view, `/${view}/${path}`);
  }
  return null;
}
