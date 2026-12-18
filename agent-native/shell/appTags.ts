import { workspaceRpcAppId, type ShellAppEntry } from "./appProfile.ts";

export type AppTagEntry =
  | ShellAppEntry
  | (Pick<ShellAppEntry, "workspaceId" | "workspaceName" | "appId" | "displayName"> & {
      readonly artwork: string | undefined;
      readonly available: boolean;
    });

/** The `@` menu shows at most this many apps. */
export const APP_TAG_MENU_LIMIT = 7;

export interface AppTagMatch {
  readonly entry: AppTagEntry;
  /** Indexes into `entry.displayName` the query matched, for highlighting. */
  readonly matched: ReadonlyArray<number>;
  /** The group header shown above this row: a workspace name, `appsLabel`, or none. */
  readonly header: string | null;
}

function matchName(name: string, query: string): { prefix: boolean; matched: number[] } | null {
  if (!query) return { prefix: false, matched: [] };
  const lower = name.toLowerCase();
  if (lower.startsWith(query)) {
    return { prefix: true, matched: Array.from({ length: query.length }, (_, index) => index) };
  }
  const matched: number[] = [];
  for (let index = 0; index < name.length && matched.length < query.length; index += 1) {
    if (lower[index] === query[matched.length]) matched.push(index);
  }
  return matched.length === query.length ? { prefix: false, matched } : null;
}

/**
 * Apps for an `@` query: exact names, prefixes, then subsequence matches, each in workspace order
 * and then catalogue order. Pass entries in catalogue order; pins do not pull an app forward.
 * One workspace gets a single `appsLabel` header; several get one header per workspace run.
 */
export function matchAppTags(
  entries: ReadonlyArray<AppTagEntry>,
  rawQuery: string,
  appsLabel: string,
  limit = APP_TAG_MENU_LIMIT,
): AppTagMatch[] {
  const query = rawQuery.trim().toLowerCase();
  const workspaces: string[] = [];
  for (const entry of entries) {
    if (!workspaces.includes(entry.workspaceId)) workspaces.push(entry.workspaceId);
  }
  const ranked = entries
    .flatMap((entry, order) => {
      const match = matchName(entry.displayName, query);
      return match ? [{ entry, order, ...match }] : [];
    })
    .toSorted(
      (left, right) =>
        Number(right.entry.displayName.toLowerCase() === query) -
          Number(left.entry.displayName.toLowerCase() === query) ||
        Number(right.prefix) - Number(left.prefix) ||
        workspaces.indexOf(left.entry.workspaceId) - workspaces.indexOf(right.entry.workspaceId) ||
        left.order - right.order,
    )
    .slice(0, limit);
  const multiple = workspaces.length > 1;
  return ranked.map(({ entry, matched }, index) => {
    const previous = ranked[index - 1]?.entry.workspaceId;
    const header = multiple
      ? previous === entry.workspaceId
        ? null
        : entry.workspaceName || appsLabel
      : index === 0
        ? appsLabel
        : null;
    return { entry, matched, header };
  });
}

// `[@Calendar](app:calendar)`: Markdown-link shaped like other chips' source, so it reads as the
// app's name wherever it is shown raw. The target is the app id the agent_native_app_* tools take.
const APP_TAG_PATTERN = /\[@([^[\]\n]{1,80})\]\(app:([\w.:-]{1,120})\)/gu;

export interface AppTagOccurrence {
  readonly name: string;
  /** `workspaceRpcAppId` of the tagged app. */
  readonly app: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

export function formatAppTag(entry: Pick<ShellAppEntry, "workspaceId" | "appId" | "displayName">) {
  const name = entry.displayName.replace(/[[\]\n]+/gu, " ").trim() || entry.appId;
  return `[@${name}](app:${workspaceRpcAppId(entry)})`;
}

export function collectAppTags(text: string): AppTagOccurrence[] {
  if (!text.includes("](app:")) return [];
  return Array.from(text.matchAll(APP_TAG_PATTERN), (match) => ({
    name: match[1]!,
    app: match[2]!,
    source: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));
}

export function appTagsToPlainText(text: string) {
  return text.replace(APP_TAG_PATTERN, "@$1");
}

/** The text as the user reads it: tags and the space each leaves behind are removed. */
export function stripAppTags(text: string): string {
  const tags = collectAppTags(text);
  if (tags.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const tag of tags) {
    let before = text.slice(cursor, tag.start);
    const previous = (result + before).at(-1);
    const next = text[tag.end];
    cursor = tag.end;
    if (next === " " && (previous === undefined || previous === " " || previous === "\n")) {
      cursor += 1;
    } else if (previous === " " && !/[\p{L}\p{N}([]/u.test(next ?? "")) {
      before = before.slice(0, -1);
    }
    result += before;
  }
  return (result + text.slice(cursor)).trimEnd();
}

/** The app an id from a tag or a tool call names, if this build knows it. */
export function appEntryForTag(
  entries: ReadonlyArray<AppTagEntry>,
  app: string,
): AppTagEntry | undefined {
  return entries.find((entry) => workspaceRpcAppId(entry) === app);
}

/** Tagged apps in first-tag order, each once; tags for apps this build lacks are skipped. */
export function taggedAppEntries(text: string, entries: ReadonlyArray<AppTagEntry>): AppTagEntry[] {
  const found: AppTagEntry[] = [];
  for (const tag of collectAppTags(text)) {
    const entry = appEntryForTag(entries, tag.app);
    if (entry && !found.includes(entry)) found.push(entry);
  }
  return found;
}

/** The fields of a `dynamic_tool` turn item that say which app a tool call used. */
export interface AppToolItem {
  readonly type?: string | undefined;
  readonly runId?: string | null | undefined;
  readonly status?: string | undefined;
  readonly toolName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly input?: unknown;
}

const APP_TOOL_NAME = /(?:^|[.\s_])agent_native_app_(?:open|call|read|tools)$/u;

/** App ids each run's app tool calls named, in call order; failed calls do not count. */
export function appsUsedByRun(items: Iterable<AppToolItem>): ReadonlyMap<string, string[]> {
  const apps = new Map<string, string[]>();
  for (const item of items) {
    const input = item.input;
    if (
      item.type !== "dynamic_tool" ||
      !item.runId ||
      item.status === "failed" ||
      item.status === "declined" ||
      !APP_TOOL_NAME.test(item.toolName ?? item.title ?? "") ||
      typeof input !== "object" ||
      input === null ||
      !("app" in input) ||
      typeof input.app !== "string"
    )
      continue;
    const list = apps.get(item.runId) ?? [];
    if (!list.includes(input.app)) list.push(input.app);
    apps.set(item.runId, list);
  }
  return apps;
}

/** A sent message's chips: its tags, then apps the agent used for it, each once. */
export function messageAppChipEntries(
  text: string,
  usedApps: ReadonlyArray<string>,
  entries: ReadonlyArray<AppTagEntry>,
): AppTagEntry[] {
  const chips = taggedAppEntries(text, entries);
  for (const app of usedApps) {
    const entry =
      appEntryForTag(entries, app) ??
      entries.find((candidate) => "profileId" in candidate && candidate.appId === app);
    if (entry && !chips.includes(entry)) chips.push(entry);
  }
  return chips;
}

/** `@` menu items for the composer, in the shape its command menu takes. */
export function appTagMenuItems(
  entries: ReadonlyArray<AppTagEntry>,
  query: string,
  appsLabel: string,
) {
  return matchAppTags(entries, query, appsLabel).map((match) => ({
    id: `app:${match.entry.workspaceId}:${match.entry.appId}`,
    type: "app" as const,
    match,
    label: match.entry.displayName,
    description: match.entry.workspaceName,
  }));
}
