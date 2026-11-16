import {
  effectiveWorkspaceAppMode,
  peekWorkspaceAppView,
  readWorkspaceAppView,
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
  'What the user has open in the app beside this chat. Use it to resolve words like "this" or "these". Read or change the app\'s data with the agent_native_app_* tools, not by guessing from this text.';

const APP_VIEW_HREF_PREFIX = formatComposerContextHref(
  APP_VIEW_CONTEXT_KIND,
  "" as ComposerContextId,
);

let latest: WorkspaceAppView | null = null;

/** Re-read what the open app shows. The page keeps the person's selection after they turn to the chat. */
export function refreshAppView(): void {
  void readWorkspaceAppView().then((view) => {
    latest = view;
  });
}

// Reading the page is asynchronous and a send must not wait on it, so the read happens when the
// person moves into the composer and the send uses what that read found.
if (typeof window !== "undefined") {
  window.addEventListener("focusin", (event) => {
    if (event.target instanceof Element && event.target.closest(".chat-composer-lane")) {
      refreshAppView();
    }
  });
}

export interface AppViewContext {
  readonly record: UnknownContextRecord;
  /** The inline link that makes the record part of the message the agent receives. */
  readonly reference: string;
}

/** Null unless an app is showing beside the chat and its last read still belongs to that app. */
export function appViewContextForSend(
  prompt: string,
  openingView?: WorkspaceAppView | null,
): AppViewContext | null {
  if (effectiveWorkspaceAppMode() !== "panel") return null;
  const current = openingView ?? peekWorkspaceAppView();
  if (!current) return null;
  // The selection comes from the last read of this same page; a pane the agent or a shortcut changed
  // since then still reports its app and address, just without a selection.
  const view =
    latest?.appKey === current.appKey && latest.url === current.url
      ? { ...current, selection: latest.selection }
      : current;
  refreshAppView();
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
        note: APP_VIEW_NOTE,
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
    (appId === undefined ? undefined : entries.find((candidate) => candidate.appId === appId)) ??
    entries.find((candidate) => candidate.displayName === label);
  if (!entry) return null;
  return { entry, url: typeof payload.url === "string" ? payload.url : undefined };
}
