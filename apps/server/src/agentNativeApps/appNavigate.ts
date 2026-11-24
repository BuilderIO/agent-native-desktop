import {
  resolveManifestPath,
  type AppCapabilityManifest,
} from "../../../../agent-native/shell/appCapabilityManifest.ts";

/**
 * Every hosted app is built on the framework contract: `navigate` moves the app's own UI to a
 * view or object client-side, and `view-screen` reports where it is. Both act on the browser tab
 * of that app the caller used last, so the server first makes the desktop pane that tab (see
 * workspaceAppTabClaim in the shell).
 */
export const PANE_TAB_TOOLS: ReadonlySet<string> = new Set(["navigate", "view-screen"]);

/** Apps whose write results map to `navigate` arguments without reading the app's schema. */
export function usesLegacyNavigate(app: string, manifest: AppCapabilityManifest | undefined) {
  return manifest === undefined && (app === "mail" || app === "calendar");
}

export function manifestActionPath(
  manifest: AppCapabilityManifest | undefined,
  action: string,
  args: Args,
) {
  const targets = manifest?.screens.filter((screen) => screen.actions.includes(action)) ?? [];
  return targets.length === 1 ? resolveManifestPath(targets[0]!.path, args) : undefined;
}

export function appViewPolicy(
  manifest: AppCapabilityManifest | undefined,
  app: string,
  tool: string,
  write: boolean,
) {
  if (manifest === undefined) {
    return write && ["mail", "tasks", "calendar"].includes(app) && tool !== "manage-gmail-draft"
      ? "keep"
      : "reveal";
  }
  const category = tool === "navigate" ? "navigate" : write ? "write" : "read";
  return (
    manifest.viewPolicy[tool] ??
    manifest.viewPolicy[category] ??
    manifest.viewPolicy.default ??
    (category === "navigate" ? "open" : "reveal")
  );
}

type Args = Readonly<Record<string, unknown>>;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

/** The object a write returned: `structured.id`, else the "Title (id) is ready." receipt. */
export function writeResultId(structured: unknown, receipt: string): string | undefined {
  let data = structured;
  if (data === undefined) {
    try {
      data = JSON.parse(receipt.split("\n")[0]!);
    } catch {
      /* Receipts may be plain text. */
    }
  }
  if (typeof data === "object" && data !== null) {
    const record = data as Record<string, unknown>;
    const direct = text(record.id);
    if (direct) return direct;
    for (const key of ["draft", "page", "event", "issue", "deck", "document"]) {
      const object = record[key];
      if (typeof object === "object" && object !== null && "id" in object) {
        const id = text(object.id);
        if (id) return id;
      }
    }
  }
  return receipt.match(/^[^\n]* \(([^()\s]+)\) is ready\./)?.[1];
}

/**
 * The app-relative page a write's receipt links to, for apps whose `navigate` is not exposed:
 * the first link inside the app, unwrapping the framework's `/_agent-native/open?to=` hop.
 */
export function writeResultPath(receipt: string, baseUrl: string): string | undefined {
  return resultPaths(receipt, baseUrl)[0];
}

/** Every distinct app-relative page a result links to, in order. */
function resultPaths(receipt: string, baseUrl: string): ReadonlyArray<string> {
  const base = new URL(baseUrl);
  const mount = base.pathname.replace(/\/$/, "");
  const paths: Array<string> = [];
  for (const match of receipt.matchAll(/https?:\/\/[^\s)\]"'<>\\]+/g)) {
    let url: URL;
    try {
      url = new URL(match[0]);
    } catch {
      continue;
    }
    if (url.origin !== base.origin || !url.pathname.startsWith(`${mount}/`)) continue;
    const path = url.pathname.slice(mount.length);
    let found: string | undefined;
    if (path === "/_agent-native/open") {
      const to = url.searchParams.get("to");
      if (to?.startsWith("/") && !to.startsWith("//")) found = to;
    } else if (!path.startsWith("/_agent-native/")) found = `${path}${url.search}`;
    if (found !== undefined && !paths.includes(found)) paths.push(found);
  }
  return paths;
}

/** Tools that only discover or inspect the pane; their reads show nothing new. */
const PANE_NEUTRAL_READS: ReadonlySet<string> = new Set([...PANE_TAB_TOOLS, "tool-search"]);

/**
 * The pane follows a read into its app: to the one page the result links to, else to wherever
 * that app's pane already is. Undefined means the read shows nothing worth moving for.
 */
export function readFollowPath(
  tool: string,
  resultText: string,
  baseUrl: string,
): { readonly path: string | undefined } | undefined {
  if (PANE_NEUTRAL_READS.has(tool)) return undefined;
  const paths = resultPaths(resultText, baseUrl);
  return { path: paths.length === 1 ? paths[0] : undefined };
}

const tokens = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((token) => (token.length > 3 ? token.replace(/s$/, "") : token));

/** Pass-through verbs: after these the object is gone or the person is mid-review elsewhere. */
const GONE = /^(delete|remove|archive|trash|destroy|purge|cancel|unshare|revoke)\b/;
const GONE_OPERATION = new Set(["delete", "archive", "trash", "remove"]);

/** Deletes, archives and the like leave nothing to show. */
export function writeRemovesObject(tool: string, args: Args): boolean {
  const operation = text(args.operation);
  return GONE.test(tool) || (operation !== undefined && GONE_OPERATION.has(operation));
}

/**
 * The `navigate` arguments that show what a write just made, or undefined when nothing is worth
 * showing. Mail and Calendar are spelled out because their ids need context; any other app is
 * matched through its own `navigate` schema: the one `<thing>Id` property whose words appear in
 * the tool's name (`create-issue` → `issueId`, `manage-deck` → `deckId`).
 */
export function navigateArgsForWrite(input: {
  readonly app: string;
  readonly tool: string;
  readonly args: Args;
  readonly id: string | undefined;
  readonly navigateProperties?: ReadonlyArray<string> | undefined;
}): Record<string, unknown> | undefined {
  const { app, tool, args, id } = input;
  if (writeRemovesObject(tool, args)) return undefined;
  if (app === "calendar" && (tool === "manage-event" || tool === "create-event")) {
    const eventId = id ?? text(args.eventId);
    if (eventId === undefined) return undefined;
    const day = text(args.startAt)?.match(/^(\d{4}-\d{2}-\d{2})T/)?.[1];
    return { view: "calendar", ...(day === undefined ? {} : { date: day }), eventId };
  }
  if (app === "mail") {
    if (tool === "manage-gmail-draft") {
      const threadId = text(args.threadId);
      const accountEmail = text(args.accountEmail);
      return {
        ...(id ? { draftId: id } : { folder: "drafts" }),
        ...(threadId ? { threadId } : {}),
        ...(accountEmail ? { accountEmail } : {}),
      };
    }
    if (tool === "send-gmail-message") return { view: "sent" };
    return undefined;
  }
  if (app === "slides" && input.navigateProperties?.includes("deckId")) {
    const deckId = text(args.id) ?? id;
    const cards = Array.isArray(args.cards) ? args.cards : undefined;
    const last = cards?.at(-1);
    const cardId =
      text(args.cardId) ??
      (typeof last === "object" && last !== null && "id" in last ? text(last.id) : undefined);
    if (deckId)
      return {
        deckId,
        ...(cardId && input.navigateProperties.includes("cardId") ? { cardId } : {}),
      };
  }
  const subject = id ?? undefined;
  if (subject === undefined || input.navigateProperties === undefined) return undefined;
  const wanted = new Set(tokens(tool));
  let best: { property: string; score: number } | undefined;
  let tied = false;
  for (const property of input.navigateProperties) {
    if (!/Id$/.test(property)) continue;
    const words = tokens(property).filter((word) => word !== "id");
    const score = words.filter((word) => wanted.has(word)).length;
    if (score === 0) continue;
    if (best === undefined || score > best.score) {
      best = { property, score };
      tied = false;
    } else if (score === best.score) tied = true;
  }
  // An app whose navigate selects its one object kind by a bare `id` (Social's drafts).
  if (
    best === undefined &&
    input.navigateProperties.includes("id") &&
    !input.navigateProperties.some((property) => /Id$/.test(property))
  )
    return { id: subject };
  return best === undefined || tied ? undefined : { [best.property]: subject };
}

/** Property names of a tool's JSON-schema input, for matching a write's object to a `navigate` field. */
export function schemaPropertyNames(inputSchema: unknown): ReadonlyArray<string> | undefined {
  if (typeof inputSchema !== "object" || inputSchema === null) return undefined;
  const properties = (inputSchema as { properties?: unknown }).properties;
  return typeof properties === "object" && properties !== null
    ? Object.keys(properties)
    : undefined;
}

/** Search reads show the app's results, including its empty-results state. */
export function searchResultView(
  app: string,
  tool: string,
  args: Args,
): { path?: string; search?: string } | undefined {
  if (app === "analytics") {
    if (tool === "search-workspace" && text(args.text))
      return { path: "/home", search: String(args.text).slice(0, 1000) };
    if (tool === "get-project" && text(args.projectId))
      return { path: `/project/${encodeURIComponent(String(args.projectId))}` };
    if (tool === "list-data-connections") return { path: "/home/data" };
    if (
      ["list-connection-datasets", "get-data-table-details"].includes(tool) &&
      text(args.connectionId)
    ) {
      const resource = text(args.tableId) ?? text(args.parentId);
      const kind = resource?.split(":")[0];
      if (resource && (kind === "schema" || kind === "table" || kind === "database")) {
        const scoped = `dsr1:${encodeURIComponent(JSON.stringify([args.connectionId, kind, resource]))}`;
        return { path: `/home/data/all/${kind}/${encodeURIComponent(scoped)}` };
      }
      return {
        path: `/home/data/all/data-connection/${encodeURIComponent(String(args.connectionId))}`,
      };
    }
  }
  if (app === "meeting-notes" && tool === "list-meeting-action-items")
    return { path: "/action-items" };
  if (app === "meeting-notes" && tool === "get-meeting-list" && text(args.id))
    return { path: `/list/${encodeURIComponent(String(args.id))}` };
  if (app === "clips" && tool === "list-meetings" && args.view === "past")
    return { path: "/meetings?tab=past" };
  if (app === "clips" && tool === "get-meeting" && text(args.id))
    return { path: `/meetings/${encodeURIComponent(String(args.id))}` };
  if (app === "clips" && tool === "get-recording-player-data" && text(args.recordingId))
    return { path: `/r/${encodeURIComponent(String(args.recordingId))}` };
  if (app === "clips" && tool === "list-dictations") return { path: "/dictate" };
  if (app === "product-analytics" && tool === "list-insights")
    return {
      path:
        typeof args.projectId === "number" &&
        Number.isSafeInteger(args.projectId) &&
        args.projectId > 0
          ? `/project/${args.projectId}/insights?tab=all`
          : "/insights?tab=all",
    };
  if (app === "crm" && tool === "list-tasks") return { path: "/tasks" };
  if (
    app === "brain" &&
    ["get-indexing-overview", "get-indexing-status", "list-indexing-connector-details"].includes(
      tool,
    )
  )
    return { path: "/admin/indexing-status" };
  if (app === "social" && tool === "list-drafts" && text(args.search))
    return { path: "/", search: String(args.search).slice(0, 200) };
  if (app === "slides" && ["list-decks", "search-decks"].includes(tool)) {
    const query = text(args.search) ?? text(args.query);
    return { path: "/", ...(query ? { search: query.slice(0, 1000) } : {}) };
  }
  if (app === "meeting-notes" && tool === "list-meeting-notes" && text(args.search))
    return { path: `/search?q=${encodeURIComponent(String(args.search))}` };
  if (
    app === "content" &&
    (tool === "search-content-pages" || tool === "search-documents") &&
    text(args.query)
  )
    return { search: String(args.query).slice(0, 1000) };
  return undefined;
}
