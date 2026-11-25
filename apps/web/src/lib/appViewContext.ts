import {
  effectiveWorkspaceAppMode,
  peekWorkspaceAppView,
  workspaceRpcAppId,
  type ShellAppEntry,
  type WorkspaceAppView,
} from "@agent-native/shell";
import {
  resolveWorkspaceAppPath,
  type ComposerContextId,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextHref,
  formatComposerContextReference,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { APP_VIEW_CONTEXT_KIND } from "./composerContextRecords";

import { randomUUID } from "./utils";

const APP_VIEW_NOTE =
  'What the user has open in the app beside this chat. Use it to resolve words like "this" or "these". Keep current-screen questions in this app and unsent drafts open until the user changes subject. Read or change the app\'s data with the agent_native_app_* tools, not by guessing from this text.';

export const DROPPED_APP_VIEW_NOTE =
  'An item the user dragged into this message from the app. Use it to resolve words like "this" or "that one". Read or change the app\'s data with the agent_native_app_* tools, not by guessing from this text.';

const MAX_DROPPED_APP_VIEW_TITLE_LENGTH = 200;

const APP_VIEW_HREF_PREFIX = formatComposerContextHref(
  APP_VIEW_CONTEXT_KIND,
  "" as ComposerContextId,
);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const APP_VIEW_HREF_PATTERN = new RegExp(`${escapeRegExp(APP_VIEW_HREF_PREFIX)}([^)\\s"']+)`, "g");

const deliveredPaneStates = new Map<string, string>();

/** Forgets every delivered pane state, e.g. after a queued message is cancelled unsent. */
export function forgetDeliveredPaneStates(): void {
  deliveredPaneStates.clear();
}

/** True for an item the user dragged in, which names its own app and page. */
export function isDroppedAppView(record: unknown): boolean {
  if (typeof record !== "object" || record === null || !("payload" in record)) return false;
  const payload = (record as { readonly payload: unknown }).payload;
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as Record<string, unknown>).note === DROPPED_APP_VIEW_NOTE
  );
}

/** The message as the user wrote it: the app beside the chat goes to the agent, not into the bubble. */
export function withoutLivePaneAppViews(
  text: string,
  recordsById: ReadonlyMap<string, unknown>,
): string {
  let removed = false;
  const stripped = replaceComposerContextReferences(text, (occurrence) => {
    if (
      occurrence.kind !== APP_VIEW_CONTEXT_KIND ||
      isDroppedAppView(recordsById.get(occurrence.contextId))
    )
      return occurrence.source;
    removed = true;
    return "";
  });
  return removed ? stripped.trimEnd() : text;
}

export interface AppViewContext {
  readonly record: UnknownContextRecord;
  /** The inline link that makes the record part of the message the agent receives. */
  readonly reference: string;
  /** Records the pane state as received once a send is dispatched; the result undoes it if the
   * send then fails. */
  readonly markDelivered: () => () => void;
}

/** A dragged-in item: it names its own page, so it has no pane state to mark delivered. */
export type AppViewDrop = Pick<AppViewContext, "record" | "reference">;

/** Null unless an app is showing beside the chat and its last read still belongs to that app. */
export function appViewContextForSend(
  prompt: string,
  openingView?: WorkspaceAppView | null,
  scope = "composer",
  livePaneContextIds: ReadonlySet<string> = new Set(),
  // A queued edit replaces a snapshot that carried the state, so it always carries it too.
  options: { readonly replacesSnapshot?: boolean } = {},
): AppViewContext | null {
  if (effectiveWorkspaceAppMode() !== "panel") return null;
  const view = peekWorkspaceAppView() ?? openingView;
  if (!view) return null;
  // A restored failed send already holds the live pane's record; a second one would duplicate the
  // app. Dragged-in items, or a pasted reference with no record behind it, never stand in for it.
  // Checked first, so a retry never marks a newer pane state as delivered.
  const restored = Array.from(prompt.matchAll(APP_VIEW_HREF_PATTERN)).some((match) =>
    livePaneContextIds.has(match[1]!),
  );
  if (restored) return null;
  const state = view.liveState;
  const key = `${scope}:${view.appKey}`;
  const fingerprint = JSON.stringify([view.url, view.selection, state]);
  const changed =
    state !== undefined &&
    (options.replacesSnapshot === true || deliveredPaneStates.get(key) !== fingerprint);
  const markDelivered = () => {
    // Only a message that carried the state can mark it; one that relied on an earlier mark
    // still in flight must not vouch for it.
    if (state === undefined || !changed) return () => {};
    deliveredPaneStates.delete(key);
    deliveredPaneStates.set(key, fingerprint);
    if (deliveredPaneStates.size > 100)
      deliveredPaneStates.delete(deliveredPaneStates.keys().next().value!);
    // Undo forgets rather than restores: an older mark may belong to a send that failed too.
    return () => {
      // A newer send may have recorded its own state since; that one stands.
      if (deliveredPaneStates.get(key) === fingerprint) deliveredPaneStates.delete(key);
    };
  };
  const bytes = new TextEncoder().encode(state ?? "");
  const compact =
    bytes.length <= 6000
      ? state
      : new TextDecoder().decode(bytes.slice(0, 5900)) + "\n[pane state truncated]";
  const contextId = toKindScopedComposerContextId(APP_VIEW_CONTEXT_KIND, randomUUID());
  return {
    record: {
      version: 1,
      contextId,
      kind: APP_VIEW_CONTEXT_KIND,
      label: view.displayName,
      payload: {
        app: view.displayName,
        appId: view.appId,
        url: view.url,
        title: view.title,
        selection: view.selection,
        ...(view.tabId ? { tabId: view.tabId } : {}),
        note: APP_VIEW_NOTE,
        ...(changed
          ? {
              livePaneState: `Live pane state at the time of this message (${new Date().toISOString()}):\n${compact}`,
            }
          : {}),
      },
    },
    reference: formatComposerContextReference({
      kind: APP_VIEW_CONTEXT_KIND,
      contextId,
      label: view.displayName,
    }),
    markDelivered,
  };
}

/** The app a sent app-view chip names, and the page it showed when it carries one. */
export function resolveAppViewChipTarget(
  record: unknown,
  label: string,
  entries: readonly ShellAppEntry[],
): { readonly entry: ShellAppEntry; readonly url: string | undefined } | null {
  const rawPayload =
    typeof record === "object" && record !== null && "payload" in record ? record.payload : null;
  const payload =
    typeof rawPayload === "object" && rawPayload !== null
      ? (rawPayload as Record<string, unknown>)
      : {};
  const appId = typeof payload.appId === "string" ? payload.appId : undefined;
  const entry =
    (appId === undefined
      ? undefined
      : entries.find((candidate) => workspaceRpcAppId(candidate) === appId)) ??
    entries.find((candidate) => candidate.displayName === label);
  if (!entry) return null;
  return { entry, url: typeof payload.url === "string" ? payload.url : undefined };
}

function firstUriFromList(uriList: string): string | null {
  for (const rawLine of uriList.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    return line;
  }
  return null;
}

function normalizedBasePathLength(url: string): number {
  try {
    return new URL(url).pathname.replace(/\/$/, "").length;
  } catch {
    return -1;
  }
}

/** Matches a dropped `text/uri-list` URL against known workspace apps and builds an app-view chip. */
export function appViewContextFromDrop(
  uriList: string,
  plainText: string,
  entries: readonly ShellAppEntry[],
): AppViewDrop | null {
  const candidate = firstUriFromList(uriList);
  if (!candidate || !/^[a-z][a-z\d+.-]*:/i.test(candidate)) return null;

  let best: { readonly entry: ShellAppEntry; readonly url: string; readonly depth: number } | null =
    null;
  for (const entry of entries) {
    try {
      const resolved = resolveWorkspaceAppPath(entry.url, candidate);
      const depth = normalizedBasePathLength(entry.url);
      if (!best || depth > best.depth) {
        best = { entry, url: resolved, depth };
      }
    } catch {
      continue;
    }
  }
  if (!best) return null;

  const trimmedTitle = plainText
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DROPPED_APP_VIEW_TITLE_LENGTH);
  const title =
    trimmedTitle.length > 0 && trimmedTitle !== candidate && trimmedTitle !== best.url
      ? trimmedTitle
      : best.entry.displayName;
  const label = sanitizeComposerContextLabel(title, best.entry.displayName);
  const contextId = toKindScopedComposerContextId(APP_VIEW_CONTEXT_KIND, randomUUID());
  return {
    record: {
      version: 1,
      contextId,
      kind: APP_VIEW_CONTEXT_KIND,
      label,
      payload: {
        app: best.entry.displayName,
        appId: workspaceRpcAppId(best.entry),
        url: best.url,
        title,
        note: DROPPED_APP_VIEW_NOTE,
      },
    },
    reference: formatComposerContextReference({
      kind: APP_VIEW_CONTEXT_KIND,
      contextId,
      label,
    }),
  };
}
