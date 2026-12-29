import { currentAppDocument, subscribeAppSelection } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { readThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  type ThreadRouteTarget,
} from "~/threadRoutes";
import { isChatShown, setEditor, toggleEditorChat, useLibrary } from "./library";

// Document IDs are local to one loaded editor. Never persist them or a selection.
const conversations = new Map<string, Map<string, ThreadRouteTarget>>();
export function forgetEditorChats(id: string) {
  conversations.delete(id);
}

function liveChat(saved: ThreadRouteTarget, environment: EnvironmentId): ThreadRouteTarget | null {
  const drafts = useComposerDraftStore.getState();
  const draft = saved.kind === "draft" ? drafts.getDraftSession(saved.draftId) : null;
  const ref = resolveActiveThreadRouteRef(
    saved,
    draft,
    saved.kind === "draft" ? drafts.getPromotedDraftRedirect(saved.draftId) : null,
  );
  if (!ref) return draft?.environmentId === environment && !draft.originApp ? saved : null;
  if (ref.environmentId !== environment) return null;
  const thread = readThreadShell(ref);
  return thread && !thread.archivedAt && !thread.deletedAt && !thread.originApp
    ? { kind: "server", threadRef: ref }
    : null;
}

export function useEditorChat(id: string | undefined, figcraftDocument: number | undefined) {
  const router = useRouter();
  const target = useThreadRouteTarget();
  const environment = usePrimaryEnvironmentId();
  const { sideChat, styleWorkspace, panel, modsBesideChat } = useLibrary();
  const documentId = useSyncExternalStore(subscribeAppSelection, () =>
    id ? currentAppDocument("editor:" + id) : undefined,
  );
  const key =
    environment && documentId !== undefined ? JSON.stringify([environment, documentId]) : null;
  const attached = useRef<{
    id: string;
    chats: Map<string, ThreadRouteTarget>;
    key: string | null;
    environment: EnvironmentId | null;
    figcraftDocument: number | undefined;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the routed draft and its promotion only to the canvas that opened it.
  useLayoutEffect(() => {
    const current = attached.current;
    if (!id || !sideChat || styleWorkspace) {
      attached.current = null;
      return;
    }
    // Switching tabs with chat visible carries the conversation, not the
    // original document binding. Never overwrite another document’s draft.
    if (
      current &&
      current.id !== id &&
      current.environment === environment &&
      !id.startsWith("photo-copy-")
    ) {
      attached.current = null;
      return;
    }
    if (!current && !id.startsWith("photo-copy-")) return;
    // A copy can open directly from FigCraft with the old route still showing.
    if (
      !current ||
      current.chats !== conversations.get(id) ||
      current.environment !== environment ||
      (figcraftDocument !== undefined &&
        current.figcraftDocument !== undefined &&
        current.figcraftDocument !== figcraftDocument) ||
      (key && current.key && current.key !== key)
    ) {
      // A copy opens on Home once, where its conversation starts. Hiding and showing the chat
      // clears the binding, and bouncing to Home on each return never settled. Only that first
      // open hides the chat; a later rebind on the conversation's own route keeps the chat shown.
      const first = !conversations.has(id);
      const chats = conversations.get(id) ?? new Map<string, ThreadRouteTarget>();
      conversations.set(id, chats);
      attached.current = { id, chats, key, environment, figcraftDocument };
      if (first || current) {
        setEditor(id);
        void router.navigate({ to: "/", search: {}, replace: true });
      }
      return;
    }
    if (current.key === null) current.key = key;
    if (current.key && target && isChatShown({ panel, modsBesideChat }))
      current.chats.set(current.key, target);
  }, [
    id,
    sideChat,
    styleWorkspace,
    panel,
    modsBesideChat,
    key,
    target,
    router,
    environment,
    figcraftDocument,
  ]);

  return function toggleChat() {
    if (!id) return;
    if (sideChat) return toggleEditorChat();
    setEditor(id, true);
    if (id === "photocraft" || id === "figcraft" || id.startsWith("photo-copy-")) {
      const chats = conversations.get(id) ?? new Map<string, ThreadRouteTarget>();
      conversations.set(id, chats);
      attached.current = { id, chats, key, environment, figcraftDocument };
      const saved = key && chats.get(key);
      const next = saved && environment ? liveChat(saved, environment) : null;
      if (next?.kind === "server") {
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(next.threadRef),
        });
        return;
      }
      if (next?.kind === "draft") {
        void router.navigate({ to: "/draft/$draftId", params: { draftId: next.draftId } });
        return;
      }
    }
    dispatchMenuAction("chat.new");
  };
}
