import { ALWAYS_ON_WAKE_MARKER } from "@t3tools/shared/alwaysOnPolicy";
import { msg } from "gt-react";

export type AssistantService = "mail" | "calendar";

export interface AssistantSuggestion {
  /** Stable across renders so the row can key and dedupe chips. */
  readonly key: string;
  /** Sent as-is when the chip is clicked; a `msg()` value unless it came from the provider. */
  readonly prompt: string;
  readonly translated: boolean;
}

export interface AssistantSuggestionContext {
  readonly connected: ReadonlySet<AssistantService>;
  /** True until the person sends their first message; the welcome card carries the starters then. */
  readonly firstRun: boolean;
  readonly lastUserText: string | null;
  readonly lastAssistantText: string | null;
  /** The provider's own predicted next prompt, when that Labs setting is on. */
  readonly predicted: string | null;
  readonly workflowDiscoveryAvailable?: boolean;
}

/**
 * One source of chips. Sources run in order and the row keeps the first few distinct prompts, so
 * a later source (for example a matching mod) only needs to be added to `ASSISTANT_SUGGESTION_PROVIDERS`.
 */
export type AssistantSuggestionProvider = (
  context: AssistantSuggestionContext,
) => ReadonlyArray<AssistantSuggestion>;

const curated = (key: string, prompt: string): AssistantSuggestion => ({
  key,
  prompt,
  translated: true,
});

interface StarterSuggestion {
  readonly key: string;
  /** Short enough for a card action; `prompt` is what gets sent. */
  readonly label: string;
  readonly prompt: string;
}

const MORNING_BRIEF: StarterSuggestion = {
  key: "morning-brief",
  label: msg("Morning brief"),
  prompt: msg("Give me a morning brief of today's inbox and calendar"),
};
const TRIAGE_INBOX: StarterSuggestion = {
  key: "triage-inbox",
  label: msg("Triage my inbox"),
  prompt: msg("Triage my inbox and draft replies to anything urgent"),
};
const FOCUS_TIME: StarterSuggestion = {
  key: "focus-time",
  label: msg("Block focus time"),
  prompt: msg("Block off an hour each day this week for focus time"),
};
const DECLINE_TUESDAY: StarterSuggestion = {
  key: "decline-tuesday",
  label: msg("Decline Tuesday meetings"),
  prompt: msg("Decline all meetings on Tuesday"),
};

const WORKFLOW_DISCOVERY: StarterSuggestion = {
  key: "workflow-discovery",
  label: msg("Find workflows to automate"),
  prompt: msg("Find workflows to automate"),
};

const FOLLOW_UPS: Readonly<Record<AssistantService, ReadonlyArray<AssistantSuggestion>>> = {
  mail: [
    curated("draft-replies", msg("Draft replies to the threads that need one")),
    curated("waiting-on", msg("Which threads am I waiting on a reply for?")),
    curated("archive-newsletters", msg("Archive the newsletters in my inbox")),
  ],
  calendar: [
    curated("next-meeting-prep", msg("Prep me for my next meeting")),
    curated("free-tomorrow", msg("Find a free hour tomorrow for focus time")),
    curated("skip-meetings", msg("Which meetings this week could I skip?")),
  ],
};

const TOPIC_PATTERNS: Readonly<Record<AssistantService, RegExp>> = {
  mail: /\b(inbox|e-?mails?|mail|threads?|drafts?|repl(y|ies)|newsletters?|unread)\b/i,
  calendar: /\b(calendar|meetings?|events?|schedul\w*|invites?|agenda|focus time|1:1s?)\b/i,
};

const SERVICES: ReadonlyArray<AssistantService> = ["mail", "calendar"];

/**
 * What to suggest right after Gmail or Calendar connects. These replace the welcome card's own
 * actions, which were written before anything was connected, so the chat shows one set.
 */
export function starterSuggestions(
  connected: ReadonlySet<AssistantService>,
  workflowDiscoveryAvailable = true,
): ReadonlyArray<StarterSuggestion> {
  const mail = connected.has("mail");
  const calendar = connected.has("calendar");
  return [
    ...(workflowDiscoveryAvailable ? [WORKFLOW_DISCOVERY] : []),
    ...(mail && calendar ? [MORNING_BRIEF] : []),
    ...(mail ? [TRIAGE_INBOX] : []),
    ...(calendar ? [FOCUS_TIME, DECLINE_TUESDAY] : []),
  ].slice(0, 3);
}

const predictedSuggestion: AssistantSuggestionProvider = ({ predicted, firstRun }) =>
  firstRun || predicted === null || predicted.trim().length === 0
    ? []
    : [{ key: "predicted", prompt: predicted.trim(), translated: false }];

/**
 * Follow-ups for the services the last exchange was about, falling back to every connected
 * service. Only services that are connected are offered, so every chip is something the agent can do.
 */
const conversationFollowUps: AssistantSuggestionProvider = ({
  connected,
  firstRun,
  lastUserText,
  lastAssistantText,
}) => {
  if (firstRun) return [];
  const exchange = `${lastUserText ?? ""}\n${lastAssistantText ?? ""}`;
  const available = SERVICES.filter((service) => connected.has(service));
  const discussed = available.filter((service) => TOPIC_PATTERNS[service].test(exchange));
  const services = discussed.length > 0 ? discussed : available;
  const interleaved: Array<AssistantSuggestion> = [];
  const longest = Math.max(0, ...services.map((service) => FOLLOW_UPS[service].length));
  for (let index = 0; index < longest; index += 1) {
    for (const service of services) {
      const suggestion = FOLLOW_UPS[service][index];
      if (suggestion !== undefined) interleaved.push(suggestion);
    }
  }
  return discussed.length === 0 && available.length === 2
    ? [curated(MORNING_BRIEF.key, MORNING_BRIEF.prompt), ...interleaved]
    : interleaved;
};

const ASSISTANT_SUGGESTION_PROVIDERS: ReadonlyArray<AssistantSuggestionProvider> = [
  predictedSuggestion,
  ({ firstRun, workflowDiscoveryAvailable = true }) =>
    firstRun || !workflowDiscoveryAvailable
      ? []
      : [curated(WORKFLOW_DISCOVERY.key, WORKFLOW_DISCOVERY.prompt)],
  conversationFollowUps,
];

const normalize = (text: string) => text.trim().toLocaleLowerCase();

/**
 * The chips to show, first provider first. A prompt the person just sent is never offered back,
 * and resolve translates curated prompts so dedupe compares what the person would actually send.
 */
export function assistantSuggestions(
  context: AssistantSuggestionContext,
  resolve: (suggestion: AssistantSuggestion) => string,
  providers: ReadonlyArray<AssistantSuggestionProvider> = ASSISTANT_SUGGESTION_PROVIDERS,
): ReadonlyArray<{ readonly key: string; readonly prompt: string }> {
  const limit = 3;
  const seen = new Set<string>(
    context.lastUserText === null ? [] : [normalize(context.lastUserText)],
  );
  const chips: Array<{ readonly key: string; readonly prompt: string }> = [];
  for (const provider of providers) {
    for (const suggestion of provider(context)) {
      const prompt = resolve(suggestion);
      const key = normalize(prompt);
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push({ key: suggestion.key, prompt });
      if (chips.length === limit) return chips;
    }
  }
  return chips;
}

/** The last message the person wrote and the last reply, skipping scheduled wake prompts. */
export function lastExchange(
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): {
  readonly lastUserText: string | null;
  readonly lastAssistantText: string | null;
  readonly firstRun: boolean;
} {
  let lastUserText: string | null = null;
  let lastAssistantText: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant" && lastAssistantText === null && lastUserText === null) {
      lastAssistantText = message.text;
    }
    if (message.role === "user" && !message.text.startsWith(ALWAYS_ON_WAKE_MARKER)) {
      lastUserText = message.text;
      break;
    }
  }
  return { lastUserText, lastAssistantText, firstRun: lastUserText === null };
}
