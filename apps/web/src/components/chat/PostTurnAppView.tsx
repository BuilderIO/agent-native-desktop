import type { MessageId } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";
import type { PostTurnAppView } from "./PostTurnAppView.logic";
import { useWorkspaceAppEntries } from "@agent-native/shell";
import { resolveAppViewChipTarget } from "../../lib/appViewContext";
import { AppViewChipButton } from "./AppViewChip";

const EMPTY_VIEWS: ReadonlyMap<MessageId, PostTurnAppView> = new Map();
const PostTurnAppViewContext = createContext<ReadonlyMap<MessageId, PostTurnAppView>>(EMPTY_VIEWS);

export function PostTurnAppViewProvider({
  views,
  children,
}: {
  views: ReadonlyMap<MessageId, PostTurnAppView>;
  children: ReactNode;
}) {
  return <PostTurnAppViewContext value={views}>{children}</PostTurnAppViewContext>;
}

export function PostTurnAppViewChip({ messageId }: { messageId: MessageId }) {
  const view = use(PostTurnAppViewContext).get(messageId);
  const entries = useWorkspaceAppEntries();
  const record = view ? { payload: { appId: view.appId, url: view.url } } : null;
  // An app that is no longer available renders nothing, not an empty row under the answer.
  if (!view || !record || !resolveAppViewChipTarget(record, "", entries)) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" data-post-turn-app-view="true">
      <AppViewChipButton record={record} label="" />
    </div>
  );
}
