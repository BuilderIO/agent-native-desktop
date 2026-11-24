// @effect-diagnostics globalDate:off - Calendar paths use deterministic local civil dates.
import { resolveManifestPath, type AppCapabilityManifest } from "./appCapabilityManifest.ts";

export interface AppIntent {
  readonly appId: string;
  readonly view: string;
  /** App-relative path; resolve against the catalog entry, never a hard-coded host. */
  readonly deepLink: string;
  readonly search?: string;
}

/** "What apps do I have": the chat names the apps and the pane opens Dispatch's app list. */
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

const appNames: ReadonlyArray<readonly [string, string]> = [
  ["mail", "mail|gmail|e-?mail"],
  ["calendar", "calend[ae]r"],
  ["product-analytics", "product analytics"],
  ["analytics", "analytics"],
  ["brain", "brain"],
  ["meeting-notes", "meeting notes"],
  ["social", "social"],
  ["crm", "crm"],
  ["clips", "clips"],
  ["voice", "voice|dictation"],
  ["automations", "automations"],
  ["content", "docs|notion"],
  ["slides", "decks|slides"],
  ["tasks", "tasks"],
  ["team-chat", "team chat"],
];

/** Only a named navigation destination or app scope can preempt the contextual decision. */
function explicitlyNamedApp(message: string): string | "ambiguous" | null {
  const text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (
    text.length > 4000 ||
    /https?:\/\/|```|\b(?:don't|do not|never) (?:open|show|switch|navigate)\b/.test(text)
  )
    return null;
  const scopes = appNames.filter(([, names]) =>
    new RegExp(`\\b(?:in|using) (?:${names})\\b`).test(text),
  );
  if (scopes.length > 1) return "ambiguous";
  if (scopes.length === 1) return scopes[0]![0];
  const matches = appNames.filter(([, names]) =>
    new RegExp(
      `\\b(?:open|show|launch|switch to|go to|navigate to|in|using) (?:me )?(?:(?:my|the|our) )?(?:${names})\\b`,
    ).test(text),
  );
  if (!matches.length) return null;
  const additional = appNames.filter(([, names]) =>
    new RegExp(`\\band (?:open )?(?:${names})\\b`).test(text),
  );
  const destinations = new Set([...matches, ...additional].map(([app]) => app));
  return destinations.size > 1 ? "ambiguous" : matches[0]![0];
}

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
  const destination = explicitlyNamedApp(text);
  if (destination === "ambiguous") return true;
  if (destination !== null) return false;
  if (/^(?:(?:ok(?:ay)?|thanks|thank you|great|sure|yes|no|done)[.!?, ]*)+$/.test(text))
    return true;
  if (
    /\b(?:this|that|these|those|here|there|it)\b|\bwhat(?:'s| is) (?:open|on (?:my |the )?screen)|\b(?:current|visible) (?:screen|view|app)\b/.test(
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
    "team-chat": /\b(?:channels?|direct messages?|dms?|messages?|threads?)\b/,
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

/** Resolve paths only after the person explicitly names the destination app. */
export function classifyAppIntent(
  message: string,
  now: Date,
  _currentApp?: string | null,
): AppIntent | null {
  if (message.trim().startsWith("/") || !Number.isFinite(now.getTime())) return null;
  if (isAppsListRequest(message)) return { appId: "dispatch", view: "apps", deepLink: "/apps" };
  const appId = explicitlyNamedApp(message);
  if (!appId || appId === "ambiguous") return null;
  const text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
  if (
    /\b(?:code|typescript|javascript|python|sql|rust|regex|unit tests?|api|component|function|algorithm|parser|task scheduler)\b/.test(
      text,
    )
  )
    return null;
  const intent = (view: string, deepLink: string): AppIntent => ({ appId, view, deepLink });
  switch (appId) {
    case "tasks":
      return /\binbox\b/.test(text) ? intent("inbox", "/inbox") : intent("my-list", "/my-issues");
    case "crm":
      return /\b(?:tasks?|to-?dos?|task list)\b/.test(text)
        ? intent("tasks", "/tasks")
        : intent("home", "/");
    case "mail": {
      if (/\bdrafts?\b/.test(text)) return intent("drafts", "/home?folder=drafts");
      if (/\bcompose\b/.test(text)) return intent("compose", "/home?compose=1");
      return intent("inbox", "/home");
    }
    case "calendar": {
      const monthName = text.match(
        /\b(?:in |for )(jan(?:uary)?|feb(?:ruary)?|march|apr(?:il)?|june|july|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?! \d)/,
      )?.[1];
      const relativeMonth = text.match(/\b(next|last|this) month\b/)?.[1];
      if (relativeMonth || monthName || /\bmonth(?:ly)? view\b/.test(text)) {
        const month = new Date(now.getFullYear(), now.getMonth(), 1, 12);
        if (relativeMonth === "next") month.setMonth(month.getMonth() + 1);
        else if (relativeMonth === "last") month.setMonth(month.getMonth() - 1);
        else if (monthName) {
          const index = months.indexOf(monthName.slice(0, 3));
          month.setMonth(index < month.getMonth() ? index + 12 : index);
        }
        return intent(
          "month",
          `/month/${month.getFullYear()}/${String(month.getMonth() + 1).padStart(2, "0")}`,
        );
      }
      const date = calendarDate(text, now);
      if (!date) return null;
      const view = /\bweek\b/.test(text) ? "week" : "day";
      if (view === "week") date.setDate(date.getDate() - date.getDay());
      return intent(
        view,
        `/${view}/${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`,
      );
    }
    case "meeting-notes":
      return /\b(?:action items?|to-?dos?)\b/.test(text)
        ? intent("action-items", "/action-items")
        : intent("my-notes", "/my-notes");
    case "voice":
      return /\bdictionary\b/.test(text)
        ? intent("dictionary", "/dictionary")
        : intent("history", "/history");
    case "clips":
      return /\b(?:dictat\w*|voice notes?|audio notes?)\b/.test(text)
        ? intent("dictate", "/dictate")
        : intent("past-meetings", "/meetings?tab=past");
    case "brain":
      return /\bindexing\b/.test(text)
        ? intent("indexing-status", "/admin/indexing-status")
        : intent("home", "/");
    case "automations":
      return intent("overview", "/overview");
    case "product-analytics":
      return /\binsights?\b/.test(text)
        ? intent("insights", "/insights?tab=all")
        : intent("home", "/");
    case "analytics":
      return intent("dashboard", "/home");
    case "content":
      return intent("home", "/home");
    case "slides":
      return intent("decks", "/");
    case "social":
      return intent("drafts", "/");
    case "team-chat":
      return intent("home", "/home");
    default:
      return null;
  }
}

export interface ManifestRouteCandidate {
  readonly app: string;
  readonly name: string;
  readonly workspaceName?: string;
  readonly manifest?: AppCapabilityManifest | undefined;
}

const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const contains = (text: string, phrase: string) =>
  normalized(phrase) !== "" && ` ${text} `.includes(` ${normalized(phrase)} `);

export const APP_ROUTE_CONFIDENCE = 0.85;

export function manifestRoutePath(manifest: AppCapabilityManifest, message: string) {
  const text = normalized(message);
  const screens = manifest.screens.filter((screen) =>
    screen.phrases.some((phrase) => contains(text, phrase)),
  );
  if (screens.length === 1) {
    const screen = screens[0]!;
    const id = /(?:#|\bid[ :=]+)([\w-]+)/i.exec(message)?.[1];
    return resolveManifestPath(screen.path, id ? { id } : {}) ?? manifest.landing;
  }
  return manifest.landing;
}

export function matchManifestIntent(
  message: string,
  candidates: readonly ManifestRouteCandidate[],
  openApp?: string,
  now = new Date(),
) {
  if (
    /^\s*\/|https?:\/\/|```|\b(?:don't|do not|never) (?:open|show|switch|navigate)\b/i.test(message)
  )
    return undefined;
  const text = normalized(message);
  const legacy = classifyAppIntent(message, now, openApp);
  const explicitPrompt = isExplicitPaneNavigationRequest(message);
  const codingPrompt =
    /\b(?:code|typescript|javascript|python|sql|rust|regex|unit tests?|component|function|algorithm|parser|task scheduler)\b/i.test(
      message,
    );
  const matches = candidates
    .flatMap(({ app, name, workspaceName, manifest }) => {
      if (manifest?.negatives.some((phrase) => contains(text, phrase))) return [];
      const namedWorkspace = workspaceName !== undefined && contains(text, workspaceName);
      const qualified = app.includes(":") && contains(text, app);
      const aliases = [name, app.split(":").at(-1)!, ...(manifest?.aliases ?? [])];
      const nameInPrompt = aliases.some((alias) => contains(text, alias));
      const exactAlias = aliases.some((alias) => normalized(alias) === text);
      const named =
        exactAlias ||
        (nameInPrompt &&
          !codingPrompt &&
          (explicitPrompt ||
            manifest !== undefined ||
            (app.includes(":") && /\b(?:what|which|who|list|find|search)\b/i.test(message))));
      const canonical = manifest?.intents.some((phrase) => contains(text, phrase));
      const entity = manifest?.nouns.some((phrase) => contains(text, phrase));
      const fallback = manifest === undefined && legacy?.appId === app;
      const confidence =
        qualified || (named && namedWorkspace)
          ? 1
          : named || fallback
            ? 0.98
            : canonical
              ? 0.94
              : entity && app === openApp
                ? 0.85
                : entity
                  ? 0.7
                  : 0;
      if (confidence < APP_ROUTE_CONFIDENCE) return [];
      return [
        {
          app,
          confidence,
          paneChoice:
            normalized(app) === text ||
            exactAlias ||
            (explicitPrompt && !codingPrompt && (qualified || named || fallback || canonical)),
          path: manifest
            ? manifestRoutePath(manifest, message)
            : fallback
              ? legacy.deepLink
              : undefined,
        },
      ];
    })
    .sort((left, right) => right.confidence - left.confidence);
  return matches[0]?.confidence !== matches[1]?.confidence ? matches[0] : undefined;
}
