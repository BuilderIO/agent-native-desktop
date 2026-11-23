import type { MessageId } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";
import type { PostTurnAppView } from "./PostTurnAppView.logic";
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
  if (!view) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5" data-post-turn-app-view="true">
      <AppViewChipButton record={{ payload: { appId: view.appId, url: view.url } }} label="" />
    </div>
  );
}
