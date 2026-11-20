// @effect-diagnostics globalDate:off - Calendar paths use deterministic local civil dates.
export type IntentAppId =
  | "tasks"
  | "calendar"
  | "mail"
  | "analytics"
  | "slides"
  | "meeting-notes"
  | "content"
  | "voice"
  | "clips"
  | "crm"
  | "team-chat"
  | "dispatch";

export interface AppIntent {
  readonly appId: IntentAppId;
  readonly view: string;
  /** App-relative path; resolve against the catalog entry, never a hard-coded host. */
  readonly deepLink: string;
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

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

/** Asks about the workspace's apps themselves, which Dispatch lists; "my apps script" is not that. */
const WORKSPACE_APPS =
  /\b(?:(?:my|the|all|installed|workspace) apps\b(?! scripts?)|(?:what|which) apps (?:do i have|are installed|are available))/;

/**
 * Words that name one app's objects. A message naming objects of two apps is ambiguous, so it opens
 * nothing; apps without a pane here still count, because opening the other app would be wrong.
 */
const APP_MARKERS: ReadonlyArray<readonly [string, RegExp]> = [
  ["slides", /\b(?:decks?|slides|slide deck|presentations?)\b/],
  ["content", /\b(?:docs?|documents?|notion|wiki)\b/],
  ["mail", /\b(?:e-?mails?|inbox|in box|gmail|compose)\b/],
  ["calendar", /\b(?:calendar|calender|agenda|appointments?|am i free|am i busy)\b/],
  ["tasks", /\b(?:todo|to-do|to do list|tasks?|issues?|on my plate)\b/],
  ["meeting-notes", /\b(?:meeting notes?|action items?|standup note|customer calls)\b/],
  [
    "analytics",
    /\b(?:analytics|dashboard|signups?|sign-ups|notebooks?|run a query|browse tables|charts?)\b/,
  ],
  ["voice", /\b(?:dictionary|dictation (?:history|stats)|writing style)\b/],
  ["clips", /\b(?:clips?|recordings?)\b/],
  ["crm", /\b(?:crm|companies|deals?|pipeline)\b/],
  ["team-chat", /\b(?:team chat|channels?|direct messages?|dms?)\b/],
  ["dispatch", WORKSPACE_APPS],
  ["social", /\b(?:tweets?|x thread|x posts?|linkedin posts?|posts)\b/],
  ["design", /\b(?:landing page|mockups?|wireframes?|prototypes?)\b/],
  ["insights", /\binsights?\b/],
];

/** Phrases several apps answer: past meetings, follow-ups and voice notes. */
const AMBIGUOUS =
  /\b(?:follow[- ]?ups?|(?:past|previous|recent) meetings|meetings? did i have|voice notes?)\b/;

/** Points at what is already on screen; the agent, not the router, decides what moves. */
const DEICTIC = /\b(?:this|that|these|those|it|i'm on|im on|the one)\b/;

/** True only when the message explicitly asks to open, show, switch to, or filter a view. */
export function isExplicitPaneNavigationRequest(message: string): boolean {
  const text = message
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
  if (!text) return false;
  if (
    /^(?:please |now |can you |could you )?(?:open|show|pull up|go to|switch to|view|browse|filter (?:for|by|to))\b/.test(
      text,
    )
  ) {
    return true;
  }
  return /\b(?:open my|show me|pull up|go to|switch to)\b/.test(text);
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
    /\b(?:code|typescript|javascript|python|sql|rust|regex|unit tests?|api|component|function|algorithm|task scheduler)\b/.test(
      text,
    )
  )
    return null;
  if (AMBIGUOUS.test(text)) return null;
  // Two requests in one message cross apps more often than not ("find X and draft Y").
  if (/\band (?:then )?(?:draft|write|send|email|make|create|add)\b/.test(text)) return null;
  // "turn X into Y" ends on Y; "make Y from my X" starts on Y. The source app is not the destination.
  const into = text.match(/\b(?:turn|convert|make)\b.+?\binto\b (.+)$/)?.[1];
  const source = text.match(/\bfrom (?:my|the|our|this|that) [^.!?;]*?(?=\band\b|$)/)?.[0];
  const namesApp = (value: string) => APP_MARKERS.some(([, pattern]) => pattern.test(value));
  const scoped = into ?? (source && namesApp(source) ? text.replace(source, "") : text);
  const named = new Set(
    APP_MARKERS.filter(([, pattern]) => pattern.test(scoped)).map(([id]) => id),
  );
  if (named.size > 1) return null;
  const intent = routeText(scoped, now, currentApp);
  if (!intent || (named.size === 1 && !named.has(intent.appId))) return null;
  if (currentApp === intent.appId && DEICTIC.test(text)) return null;
  return intent;
}

function routeText(text: string, now: Date, currentApp?: string | null): AppIntent | null {
  const intent = (appId: IntentAppId, view: string, deepLink: string): AppIntent => ({
    appId,
    view,
    deepLink,
  });

  const mailFilter = currentApp === "mail" ? text.match(/^filter for (.+?)[?.!]*$/)?.[1] : null;
  if (mailFilter) return intent("mail", "search", `/search/${encodeURIComponent(mailFilter)}`);

  if (
    /\b(?:meeting notes?|notes from (?:my |the |our )?(?:last |latest |previous )?meeting|(?:decide|decided|decisions|discuss|discussed)\b.*\b(?:standup|stand-up|meeting)|(?:standup|stand-up) notes|meeting (?:recap|summary|minutes)|summarize (?:my |the |our )?(?:last |latest )?meeting)\b/.test(
      text,
    )
  )
    return intent("meeting-notes", "my-notes", "/my-notes");
  if (/\baction items?\b/.test(text))
    return intent("meeting-notes", "action-items", "/action-items");
  if (/\b(?:standup note|customer calls)\b/.test(text))
    return intent("meeting-notes", "my-notes", "/my-notes");
  if (
    /\b(?:decks?|slides|slide deck|presentations?)\b/.test(text) &&
    !/\b(?:deck of cards|patio|wooden deck|slide tackle)\b/.test(text)
  )
    return intent("slides", "decks", "/");
  if (
    /\b(?:analytics|dashboard|signups?|sign-ups|conversion|retention|churn|pageviews?|revenue trends?|traffic metrics|notebooks?|run a query|browse tables|charts?)\b/.test(
      text,
    )
  )
    return intent("analytics", "dashboard", "/home");
  if (
    (/\b(?:todo|to-do|to do list|tasks?|my issues|on my plate)\b/.test(text) ||
      /\bwhat do i (?:need to do|have to get done)\b/.test(text)) &&
    !/\b(?:task runner|event loop|multitask)\b/.test(text)
  )
    return intent("tasks", "my-list", "/my-issues");
  if (/\b(?:my reviews|reviews? waiting|need to review)\b/.test(text))
    return intent("tasks", "reviews", "/reviews");
  const issueQuery = text.match(
    /\b(?:find|search(?: for)?|look for)\b (?:my |the )?issues? (?:about|for|with|on|mentioning) ([^?.!;]+)/,
  )?.[1];
  if (issueQuery)
    return intent("tasks", "search", `/search?q=${encodeURIComponent(issueQuery.trim())}`);
  if (/\b(?:draft|create|new|file|open)\b (?:a |an |the )?issues?\b/.test(text))
    return intent("tasks", "my-list", "/my-issues");
  if (/\b(?:docs?|documents?|notion|wiki)\b/.test(text) && !/\bdocs? (?:site|folder)\b/.test(text))
    return intent("content", "home", "/home");
  if (/\bdictionary\b/.test(text)) return intent("voice", "dictionary", "/dictionary");
  if (/\b(?:dictation (?:stats|insights)|how much (?:have i|did i) dictate)/.test(text))
    return intent("voice", "insights", "/insights");
  if (/\bdictation history\b/.test(text)) return intent("voice", "history", "/history");
  if (/\bwriting style\b/.test(text)) return intent("voice", "style", "/style");
  if (/\b(?:clips?|recordings?)\b/.test(text) && !/\bscreen recordings? of\b/.test(text))
    return intent("clips", "library", "/library");
  if (/\b(?:crm|companies|deals?|pipeline)\b/.test(text)) return intent("crm", "home", "/");
  if (/\b(?:team chat|channels?|direct messages?|dms?)\b/.test(text))
    return intent("team-chat", "home", "/home");
  if (WORKSPACE_APPS.test(text)) return intent("dispatch", "apps", "/apps");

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
