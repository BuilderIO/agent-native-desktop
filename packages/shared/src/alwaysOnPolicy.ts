import { parseSemver } from "./semver.ts";
import {
  ALWAYS_ON_DEFAULT_BOT_ID,
  type AlwaysOnFrequency,
  type AlwaysOnExternalProvider,
  type AlwaysOnSettings,
  deriveAlwaysOnBotHandle,
  type ProactiveCard,
  type ProactiveUrgency,
} from "@t3tools/contracts/alwaysOn";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ServerProvider } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export const ALWAYS_ON_DEDUPE_WINDOW_MS = 12 * 60 * 60 * 1000;

export const ALWAYS_ON_AGENT_DISPLAY_NAME = "Assistant";
export const ALWAYS_ON_DEFAULT_THREAD_ID = `always-on-${ALWAYS_ON_DEFAULT_BOT_ID}`;

/** Every bot's chat is `always-on-<botId>`, so a thread id alone says it belongs to a bot. */
export const isAlwaysOnThreadId = (threadId: string) => threadId.startsWith("always-on-");

/**
 * Agent-Native tools a scheduled Assistant run needs to read connected apps and report back.
 * Nobody is there to answer a prompt, so providers without their own review run these unasked.
 */
export const ALWAYS_ON_UNATTENDED_TOOLS: ReadonlyArray<string> = [
  "tool_search",
  "agent_native_apps",
  "agent_native_app_tools",
  "agent_native_tool_search",
  "agent_native_app_call",
  "html_preview",
  "html_render",
  "t3_share_with_user",
  "t3_share_workflow_suggestions",
  "t3_slack_watch_read",
  "t3_assistant_memory",
  "t3_thread_list",
  "t3_thread_read",
];

/**
 * A mention from an app's editor or discussion opens a chat whose id starts with this. A PostHog
 * chart mention's chat is `assistant-discussion-posthog-<hash>`: the server derives the id, so
 * a page cannot claim it, and the chart tool is listed to that chat alone.
 */
const ASSISTANT_DISCUSSION_THREAD_PREFIX = "assistant-discussion-";
const canvasDiscussionPrefix = `${ASSISTANT_DISCUSSION_THREAD_PREFIX}canvas-`;
export const isCanvasDiscussion = (id: string) => id.startsWith(canvasDiscussionPrefix);
// The installed Excalidraw comment mod only has permission to share text and labels.
export const isCanvasEditor = (app: string) => app === "figcraft" || app === "photocraft";
const textPrefix = canvasDiscussionPrefix + "text-";
export const isCanvasText = (id: string) => id.startsWith(textPrefix);
const readPrefix = canvasDiscussionPrefix + "read-";
export const isCanvasRead = (id: string) => id.startsWith(readPrefix);
export const assistantDiscussionThreadPrefix = (app: string, isolated = false) =>
  app === "figcraft"
    ? isolated
      ? readPrefix
      : textPrefix
    : app === "posthog"
      ? `${ASSISTANT_DISCUSSION_THREAD_PREFIX}posthog-`
      : ASSISTANT_DISCUSSION_THREAD_PREFIX;
/** Editors whose pages may start a chat with a local agent through the desktop bridge. */
export const isEditorMentionApp = (app: string) =>
  app === "excalidraw" ||
  app === "figcraft" ||
  app === "photocraft" ||
  app === "posthog" ||
  app === "univer" ||
  app === "pdfcraft" ||
  app === "openpencil" ||
  app === "openslide" ||
  app === "opendesign" ||
  app === "presenton" ||
  app === "code-server";
export const isPosthogDiscussionThreadId = (threadId: string) =>
  threadId.startsWith(assistantDiscussionThreadPrefix("posthog"));

const ALWAYS_ON_FRIENDLY_NAMES = [
  "Nova",
  "Milo",
  "Sage",
  "Aria",
  "Kai",
  "Luna",
  "Atlas",
  "Cleo",
  "Finn",
  "Wren",
  "Theo",
  "Nora",
] as const;

export function alwaysOnBotDisplayName(
  bot: {
    readonly isDefault: boolean;
    readonly name: string;
  },
  botCount = 1,
  labels = { assistant: "Assistant", mainAssistant: "Main assistant" },
) {
  if (bot.isDefault && (bot.name === "Agent" || bot.name === "Juno" || bot.name === "Assistant")) {
    return botCount > 1 ? labels.mainAssistant : labels.assistant;
  }
  return bot.name;
}

export function alwaysOnFriendlyName(usedNames: ReadonlyArray<string>, index: number): string {
  const used = new Set(usedNames.map((name) => name.trim().toLocaleLowerCase()));
  const available = ALWAYS_ON_FRIENDLY_NAMES.filter((name) => !used.has(name.toLocaleLowerCase()));
  if (available.length > 0) return available[index % available.length]!;
  let suffix = 2;
  while (used.has(`assistant ${suffix}`)) suffix += 1;
  return `Assistant ${suffix}`;
}

/** First line of every wake prompt, so clients can tell a scheduled prompt from something the person wrote. */
export const ALWAYS_ON_WAKE_MARKER = "[always-on wake]";
export const ALWAYS_ON_WELCOME_TITLE = "Welcome";

export function isAlwaysOnWelcomePrompt(text: string): boolean {
  return text.startsWith(
    `${ALWAYS_ON_WAKE_MARKER} ${ALWAYS_ON_WELCOME_TITLE}. The person did not write this message.`,
  );
}

export function alwaysOnConnectionDestination(label: string) {
  switch (label.trim().toLowerCase()) {
    case "mail":
    case "gmail":
      return { appId: "mail", path: "/home?addAccounts=1" };
    case "calendar":
    case "google calendar":
      return { appId: "calendar", path: "/add-calendar-account" };
    default:
      return null;
  }
}

export function alwaysOnInlineAppMatches(appId: string, server: string): boolean {
  return appId === server.trim().toLowerCase();
}
/** What a wake replies with when nothing deserves the person's attention. */
export const ALWAYS_ON_SILENT_REPLY = "[SILENT]";

export interface AlwaysOnPacing {
  readonly perDay: number;
  readonly perWeek: number;
  readonly minGapMs: number;
}

/** `none` is a pause, not a zero limit, so the agent is told it is paused rather than rate-limited. */
const ALWAYS_ON_PACING: Readonly<Record<AlwaysOnFrequency, AlwaysOnPacing | null>> = {
  more: { perDay: 4, perWeek: 14, minGapMs: 30 * 60_000 },
  balanced: { perDay: 2, perWeek: 6, minGapMs: 30 * 60_000 },
  fewer: { perDay: 1, perWeek: 3, minGapMs: 60 * 60_000 },
  none: null,
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const MINUTES_PER_DAY = 24 * 60;

export interface AlwaysOnRecentCard {
  readonly createdAtMs: number;
  readonly dedupeKey: string | null;
}

export interface AlwaysOnDeliveryInput {
  readonly nowMs: number;
  readonly timeZone: string;
  readonly settings: Pick<AlwaysOnSettings, "quietHours" | "frequency" | "breakThrough">;
  readonly urgency: ProactiveUrgency;
  readonly dedupeKey: string | null;
  /** Cards already accepted in the last week, whether delivered or held. */
  readonly recent: ReadonlyArray<AlwaysOnRecentCard>;
}

export type AlwaysOnDropReason =
  | "duplicate"
  | "paused"
  | "too_soon"
  | "daily_limit"
  | "weekly_limit";

export type AlwaysOnDeliveryDecision =
  | { readonly action: "deliver" }
  /** Shown in the feed now; the phone is not alerted until `releaseAtMs`. */
  | { readonly action: "hold"; readonly releaseAtMs: number }
  /** `retryAtMs` is null for a pause: nothing is coming back until the person changes it. */
  | {
      readonly action: "drop";
      readonly reason: AlwaysOnDropReason;
      readonly retryAtMs: number | null;
    };

export function parseTimeOfDayMinutes(value: string): number {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new RangeError(`Not a HH:MM time of day: ${value}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

const formatterByZone = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterByZone.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterByZone.set(timeZone, formatter);
  }
  return formatter;
}

function localClock(
  nowMs: number,
  timeZone: string,
): { readonly minuteOfDay: number; readonly second: number } {
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of zoneFormatter(timeZone).formatToParts(nowMs)) {
    if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  return { minuteOfDay: hour * 60 + minute, second };
}

/** Quiet hours may wrap midnight. Equal start and end is an empty window, never a full-day mute. */
export function isInQuietHours(
  nowMs: number,
  quietHours: AlwaysOnSettings["quietHours"],
  timeZone: string,
): boolean {
  if (!quietHours.enabled) return false;
  const start = parseTimeOfDayMinutes(quietHours.start);
  const end = parseTimeOfDayMinutes(quietHours.end);
  if (start === end) return false;
  const { minuteOfDay } = localClock(nowMs, timeZone);
  return start < end
    ? minuteOfDay >= start && minuteOfDay < end
    : minuteOfDay >= start || minuteOfDay < end;
}

/** The next moment the local clock reads the window's end. */
export function nextQuietHoursEndMs(
  nowMs: number,
  quietHours: AlwaysOnSettings["quietHours"],
  timeZone: string,
): number {
  const end = parseTimeOfDayMinutes(quietHours.end);
  const wallMinute = (ms: number) => localClock(ms, timeZone).minuteOfDay;
  const { minuteOfDay, second } = localClock(nowMs, timeZone);
  const delta = (end - minuteOfDay + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY;
  const candidate = nowMs - second * 1000 + delta * MINUTE_MS;
  // A clock change between now and then shifts the wall time; one correction lands on `end`.
  const half = MINUTES_PER_DAY / 2;
  const diff = end - wallMinute(candidate);
  const drift = ((((diff + half) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) - half;
  return candidate + drift * MINUTE_MS;
}

function oldestWithin(
  recent: ReadonlyArray<AlwaysOnRecentCard>,
  nowMs: number,
  windowMs: number,
): { readonly count: number; readonly oldestMs: number; readonly newestMs: number } {
  let count = 0;
  let oldestMs = nowMs;
  let newestMs = 0;
  for (const card of recent) {
    if (card.createdAtMs > nowMs - windowMs) {
      count += 1;
      if (card.createdAtMs < oldestMs) oldestMs = card.createdAtMs;
      if (card.createdAtMs > newestMs) newestMs = card.createdAtMs;
    }
  }
  return { count, oldestMs, newestMs };
}

/**
 * Order matters: duplicates, pauses and limits drop a card before quiet hours can hold it, so a
 * held card is always one that will alert later.
 */
export function decideAlwaysOnDelivery(input: AlwaysOnDeliveryInput): AlwaysOnDeliveryDecision {
  const { nowMs, recent, settings } = input;

  if (input.dedupeKey !== null) {
    const earlier = recent.find(
      (card) =>
        card.dedupeKey === input.dedupeKey && card.createdAtMs > nowMs - ALWAYS_ON_DEDUPE_WINDOW_MS,
    );
    if (earlier) {
      return {
        action: "drop",
        reason: "duplicate",
        retryAtMs: earlier.createdAtMs + ALWAYS_ON_DEDUPE_WINDOW_MS,
      };
    }
  }

  const pacing = ALWAYS_ON_PACING[settings.frequency];
  if (pacing === null) return { action: "drop", reason: "paused", retryAtMs: null };

  const gap = oldestWithin(recent, nowMs, pacing.minGapMs);
  if (gap.count > 0) {
    return { action: "drop", reason: "too_soon", retryAtMs: gap.newestMs + pacing.minGapMs };
  }
  const day = oldestWithin(recent, nowMs, DAY_MS);
  if (day.count >= pacing.perDay) {
    return { action: "drop", reason: "daily_limit", retryAtMs: day.oldestMs + DAY_MS };
  }
  const week = oldestWithin(recent, nowMs, WEEK_MS);
  if (week.count >= pacing.perWeek) {
    return { action: "drop", reason: "weekly_limit", retryAtMs: week.oldestMs + WEEK_MS };
  }

  if (isInQuietHours(nowMs, settings.quietHours, input.timeZone)) {
    if (input.urgency === "time_sensitive" && settings.breakThrough) return { action: "deliver" };
    return {
      action: "hold",
      releaseAtMs: nextQuietHoursEndMs(nowMs, settings.quietHours, input.timeZone),
    };
  }
  return { action: "deliver" };
}

export interface AlwaysOnAlertCard {
  readonly createdAtMs: number;
  readonly held: boolean;
  readonly releaseAtMs: number | null;
  readonly title: string;
  readonly summary: string;
}

export interface AlwaysOnAlertState {
  readonly phase: string;
  readonly headline: string;
  readonly detail?: string | undefined;
}

/**
 * A bot's runs alert the phone only for a card it shared, or when the person has to act. Without
 * this, every scheduled wake would buzz "Assistant is working" and "Assistant finished".
 */
export function gateAlwaysOnAlert<State extends AlwaysOnAlertState>(input: {
  readonly state: State | null;
  readonly runStartedAtMs: number | null;
  readonly nowMs: number;
  readonly cards: ReadonlyArray<AlwaysOnAlertCard>;
}): State | null {
  const { state } = input;
  if (state === null) return null;
  if (state.phase !== "completed") {
    return state.phase === "starting" || state.phase === "running" || state.phase === "stale"
      ? null
      : state;
  }
  let chosen: AlwaysOnAlertCard | null = null;
  for (const card of input.cards) {
    if (input.runStartedAtMs !== null && card.createdAtMs < input.runStartedAtMs) continue;
    if (card.held && (card.releaseAtMs === null || card.releaseAtMs > input.nowMs)) continue;
    if (chosen === null || card.createdAtMs > chosen.createdAtMs) chosen = card;
  }
  if (chosen === null) return null;
  return {
    ...state,
    headline: chosen.title,
    ...(chosen.summary === "" ? {} : { detail: chosen.summary }),
  };
}

/**
 * A card names a path inside one app, never a URL. A leading `//` or `/\` reads as a host to a
 * browser, so both are refused along with anything that is not plain printable path text.
 */
export function isSafeAlwaysOnAppPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 512 &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    !/[\u0000- \u007f]/.test(path)
  );
}

export function isContentPagePath(path: string): boolean {
  if (!isSafeAlwaysOnAppPath(path)) return false;
  return /^\/page\/[^/]+\/?$/.test(new URL(path, "https://app.invalid").pathname);
}

export function isSlackThreadPath(path: string): boolean {
  if (!isSafeAlwaysOnAppPath(path)) return false;
  const target = new URL(path, "https://app.invalid");
  return Boolean(target.searchParams.get("channel") && target.searchParams.get("thread"));
}

/** Cards whose app page has an inline card layout; other cards only offer to open the app. */
export function previewsAppInline(card: Pick<ProactiveCard, "kind" | "app">): boolean {
  if (card.app === undefined || !isSafeAlwaysOnAppPath(card.app.path)) return false;
  if (card.kind === "slack_watch") return isSlackThreadPath(card.app.path);
  if (card.kind === "app_view") {
    return card.app.appId === "content" && isContentPagePath(card.app.path);
  }
  return card.kind === "calendar_glance" || card.kind === "mail_digest";
}

/**
 * The URL an inline card loads: the app's own page at the card's path, marked as a card.
 * `embedded=1` and `inline=1` drop the app's chrome and `inlineCard=1` asks for its card layout. `agentSidebar=closed` keeps the app's own agent chat shut:
 * the host owns chat, and an open app chat also reads a card's `?thread=` as its own deep link.
 */
export function inlineCardPreviewUrl(
  url: string,
  options?: { readonly colorScheme?: "light" | "dark" | undefined },
): string {
  const target = new URL(url);
  if (target.protocol !== "http:" && target.protocol !== "https:") return url;
  target.searchParams.set("embedded", "1");
  target.searchParams.set("inline", "1");
  target.searchParams.set("inlineCard", "1");
  target.searchParams.set("agentSidebar", "closed");
  if (options?.colorScheme === "light" || options?.colorScheme === "dark") {
    target.searchParams.set("colorScheme", options.colorScheme);
  }
  return target.href;
}

/** Stable target identity only. Message IDs, drafts, and card titles vary between repeats. */
export function alwaysOnCardPattern(botId: string, card: ProactiveCard) {
  const appId = card.app?.appId ?? card.kind;
  const path = card.app?.path;
  const params =
    path !== undefined && isSafeAlwaysOnAppPath(path)
      ? new URL(path, "https://app.invalid").searchParams
      : new URLSearchParams();
  const mailDomain =
    appId === "mail" ? /^[^@,;\s]+@([a-z\d.-]+)$/i.exec(params.get("to") ?? "")?.[1] : undefined;
  const scopes = [
    ["channelId", params.get("channelId") ?? params.get("channel")],
    ["senderDomain", (params.get("senderDomain") ?? mailDomain)?.toLowerCase()],
    ["calendarId", params.get("calendarId")],
    ["ruleId", params.get("ruleId")],
  ].flatMap(([name, value]) =>
    name && value && /^[A-Za-z0-9@.#_+-]{1,160}$/.test(value) ? [[name, value]] : [],
  );
  return {
    key: [botId, card.kind, appId, ...scopes.flat()].map(encodeURIComponent).join(":"),
    label: [appId, ...scopes.map(([, value]) => value)].join(" · "),
  };
}

export function canGraduateAlwaysOnPattern(acceptCount: number, graduated: boolean): boolean {
  return acceptCount >= 3 && !graduated;
}

/** Slack watch is a read-only subscription. Ambiguous labels cannot name a repeatable action. */
export function alwaysOnRepeatableAction(card: ProactiveCard, label: string): number | undefined {
  if (card.kind === "slack_watch" || card.app?.appId === "slack") return undefined;
  const index = card.actions?.findIndex((action) => action.label === label) ?? -1;
  return index >= 0 && card.actions?.findLastIndex((action) => action.label === label) === index
    ? index
    : undefined;
}

const EXTERNAL_PROVIDER_DRIVERS: Partial<Record<AlwaysOnExternalProvider, string>> = {
  "claude-code": "claudeAgent",
  codex: "codex",
  "grok-bot": "grok",
  muse: "muse",
};

export const selectExternalAssistantModel = <
  P extends {
    readonly instanceId: string;
    readonly driver?: string | undefined;
    readonly enabled: boolean;
    readonly status: string;
    readonly models: ReadonlyArray<{
      readonly slug: string;
      readonly isDefault?: boolean | undefined;
    }>;
  },
>(
  externalProvider: AlwaysOnExternalProvider | undefined,
  providers: ReadonlyArray<P>,
): ModelSelection | undefined => {
  if (externalProvider === undefined) return undefined;
  const driver = EXTERNAL_PROVIDER_DRIVERS[externalProvider];
  if (driver === undefined) return undefined;
  for (const provider of providers) {
    if (!provider.enabled || provider.status !== "ready") continue;
    if (provider.driver !== driver && provider.instanceId !== driver) continue;
    const model = provider.models.find((entry) => entry.isDefault) ?? provider.models[0];
    if (model !== undefined) {
      return { instanceId: ProviderInstanceId.make(provider.instanceId), model: model.slug };
    }
  }
  return undefined;
};

export function supportsCanvas(provider: ServerProvider | undefined) {
  const version = provider?.version && parseSemver(provider.version);
  return (
    !!provider &&
    provider.driver === "codex" &&
    !!version &&
    (version.major > 0 || version.minor >= 180) &&
    editorRecipients([provider], []).length === 1
  );
}

export const selectNativeAssistantModel = <
  P extends {
    readonly instanceId: string;
    readonly enabled: boolean;
    readonly status: string;
    readonly models: ReadonlyArray<{
      readonly slug: string;
      readonly isDefault?: boolean | undefined;
    }>;
  },
>(
  configured: ModelSelection | null,
  providers: ReadonlyArray<P>,
): ModelSelection | undefined => {
  if (configured !== null && configured.instanceId !== "hermes") return configured;
  for (const provider of providers) {
    if (!provider.enabled || provider.status !== "ready" || provider.instanceId === "hermes")
      continue;
    const model = provider.models.find((entry) => entry.isDefault) ?? provider.models[0];
    if (model !== undefined) {
      return { instanceId: ProviderInstanceId.make(provider.instanceId), model: model.slug };
    }
  }
  return undefined;
};

// A foreground editor discussion can use a connected provider without enabling scheduled work.
// Resolve again at delivery so a disconnected or ambiguous recipient never falls back to another.
export function editorRecipients(
  providers: readonly ServerProvider[],
  named: readonly { name: string; handle?: string | undefined }[],
) {
  const candidates = providers.flatMap((provider) => {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.status !== "ready" ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      provider.modelsRetained ||
      !provider.models.length ||
      provider.instanceId === "hermes" ||
      (provider.supportedRuntimeModes &&
        !provider.supportedRuntimeModes.includes("approval-required"))
    )
      return [];
    const name = (provider.displayName || provider.driver).trim();
    const handle = "editor-" + deriveAlwaysOnBotHandle(provider.instanceId);
    if (
      !name ||
      name.length > 48 ||
      /[@\r\n]/.test(name) ||
      named.some((a) => a.name.toLowerCase() === name.toLowerCase() || a.handle === handle)
    )
      return [];
    return [{ name, handle, editorProvider: provider.instanceId }];
  });
  return candidates.filter(
    (a) =>
      !candidates.some(
        (b) => a !== b && (a.handle === b.handle || a.name.toLowerCase() === b.name.toLowerCase()),
      ),
  );
}

/** First line of a mention prompt: the person wrote only the comment inside it, not the instructions around it. */
const ALWAYS_ON_MENTION_MARKER = "[always-on mention]";

/** The agent gets every paragraph; the JSON message content is always last. */
export function buildAlwaysOnMentionPrompt(paragraphs: ReadonlyArray<string>, content: string) {
  return [ALWAYS_ON_MENTION_MARKER, ...paragraphs.filter(Boolean), content].join("\n\n");
}

/** Editors append context lines like `PhotoCraft layer (data only): {...}` for the agent; the person never typed them. */
const EDITOR_DATA_LINE = /\n[^\n]*\(data only\): [{[][^\n]*$/;

/** The editor item a mention was written about, read back from its context line. */
export interface MentionSelection {
  readonly kind: string;
  readonly title: string;
}

function readSelectionLine(line: string): MentionSelection | null {
  const match = /^(Selection|PhotoCraft layer) \(data only\): ([{[].*)$/.exec(line);
  if (!match) return null;
  try {
    const data = JSON.parse(match[2]!) as { kind?: unknown; title?: unknown };
    if (typeof data.title !== "string" || data.title === "") return null;
    return {
      kind:
        match[1] === "PhotoCraft layer" ? "layer" : typeof data.kind === "string" ? data.kind : "",
      title: data.title,
    };
  } catch {
    return null;
  }
}

function stripEditorDataLines(comment: string): { text: string; selection?: MentionSelection } {
  let text = comment;
  let selection: MentionSelection | undefined;
  for (
    let match = EDITOR_DATA_LINE.exec(text);
    match !== null;
    match = EDITOR_DATA_LINE.exec(text)
  ) {
    // The line nearest the comment text wins, so the last one stripped is kept.
    selection = readSelectionLine(match[0].slice(1)) ?? selection;
    text = text.slice(0, match.index);
  }
  return selection ? { text, selection } : { text };
}

/** What the person wrote in a mention prompt, or null when the text is not one. */
export function readAlwaysOnMentionPrompt(text: string): {
  readonly sender: string;
  readonly text: string;
  readonly selection?: MentionSelection;
} | null {
  if (!text.startsWith(ALWAYS_ON_MENTION_MARKER)) return null;
  const content = text.slice(text.lastIndexOf("\n\n") + 2);
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { sender, text: comment } = parsed as { sender?: unknown; text?: unknown };
    return typeof sender === "string" && typeof comment === "string"
      ? { sender, ...stripEditorDataLines(comment) }
      : null;
  } catch {
    return null;
  }
}
