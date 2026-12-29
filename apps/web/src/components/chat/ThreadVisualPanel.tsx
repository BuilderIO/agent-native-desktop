import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import { T } from "gt-react";

import type { ThreadVisualTarget } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useTurnItemDetail } from "../../state/queries";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";

export function ThreadVisualPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly target: ThreadVisualTarget;
  readonly onSendAppMessage: (text: string, target: ScopedThreadRef) => Promise<void>;
}) {
  const { environmentId, target } = props;
  const threadRef = scopeThreadRef(environmentId, target.conversationThreadId);
  const thread = useQuietThreadShell(threadRef);
  const detail = useTurnItemDetail(target.type === "mcp-app" ? { environmentId, ...target } : null);

  if (target.type === "html-render") {
    return (
      <HtmlRenderFrame
        environmentId={environmentId}
        htmlRender={target.render}
        threadRef={threadRef}
        inPanel
      />
    );
  }

  const item = detail.data?.item;
  const app = item?.type === "dynamic_tool" ? mcpAppFromToolItem(item) : undefined;
  if (app === undefined) {
    return detail.isPending ? null : (
      <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
        <T>Page unavailable</T>
      </p>
    );
  }

  return (
    <McpAppFrame
      key={app.attachmentId}
      environmentId={environmentId}
      threadId={target.threadId}
      conversationThreadId={target.conversationThreadId}
      itemId={target.itemId}
      revision={target.revision}
      app={app}
      awaitingUser={thread?.hasPendingApprovals === true || thread?.hasPendingUserInput === true}
      onSendMessage={(text) => props.onSendAppMessage(text, threadRef)}
      inPanel
    />
  );
}
