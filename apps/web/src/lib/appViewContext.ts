import {
  effectiveWorkspaceAppMode,
  peekWorkspaceAppView,
  workspaceRpcAppId,
  type ShellAppEntry,
  type WorkspaceAppView,
} from "@agent-native/shell";
import type {
  ComposerContextId,
  ComposerContextKind,
  UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextHref,
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import { randomUUID } from "./utils";

/** A forward-compatible record kind: clients that do not know it drop it, the agent still reads it. */
export const APP_VIEW_CONTEXT_KIND = "app-view" as ComposerContextKind;

const APP_VIEW_NOTE =
  'What the user has open in the app beside this chat. Use it to resolve words like "this" or "these". Keep current-screen questions in this app and unsent drafts open until the user changes subject. Read or change the app\'s data with the agent_native_app_* tools, not by guessing from this text.';

const APP_VIEW_HREF_PREFIX = formatComposerContextHref(
  APP_VIEW_CONTEXT_KIND,
  "" as ComposerContextId,
);

const deliveredPaneStates = new Map<string, string>();

export interface AppViewContext {
  readonly record: UnknownContextRecord;
  /** The inline link that makes the record part of the message the agent receives. */
  readonly reference: string;
}

/** Null unless an app is showing beside the chat and its last read still belongs to that app. */
export function appViewContextForSend(
  prompt: string,
  openingView?: WorkspaceAppView | null,
  scope = "composer",
): AppViewContext | null {
  if (effectiveWorkspaceAppMode() !== "panel") return null;
  const view = peekWorkspaceAppView() ?? openingView;
  if (!view) return null;
  const state = view.liveState;
  const key = `${scope}:${view.appKey}`;
  const fingerprint = JSON.stringify([view.url, view.selection, state]);
  const changed = state !== undefined && deliveredPaneStates.get(key) !== fingerprint;
  if (state !== undefined) {
    deliveredPaneStates.set(key, fingerprint);
    if (deliveredPaneStates.size > 100)
      deliveredPaneStates.delete(deliveredPaneStates.keys().next().value!);
  }
  const bytes = new TextEncoder().encode(state ?? "");
  const compact =
    bytes.length <= 6000
      ? state
      : new TextDecoder().decode(bytes.slice(0, 5900)) + "\n[pane state truncated]";
  // A restored failed send already carries its reference; a second one would duplicate the app.
  if (prompt.includes(APP_VIEW_HREF_PREFIX)) return null;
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
