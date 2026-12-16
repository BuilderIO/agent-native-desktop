import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { MessageSquareIcon, XIcon } from "lucide-react";
import { useQuietThreadShell } from "../../state/entities";
import { cn } from "~/lib/utils";
import { ClaudeAI, OpenAI } from "../Icons";
import { Button } from "../ui/button";

function ChatSidebarTab(props: {
  threadKey: string;
  appearance: "claude" | "chatgpt" | null;
  active: boolean;
  closable: boolean;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
}) {
  const gt = useGT();
  const { threadKey, appearance, active, closable, onSelect, onClose } = props;
  const shell = useQuietThreadShell(parseScopedThreadKey(threadKey));
  const title = shell?.title.trim();
  const name = !title || title === "New thread" ? gt("New chat") : title;
  const Icon =
    appearance === "claude" ? ClaudeAI : appearance === "chatgpt" ? OpenAI : MessageSquareIcon;
  return (
    <div
      className={cn(
        "group/tab flex h-8 min-w-0 shrink-0 items-center rounded-lg border border-transparent px-1 text-sm",
        active
          ? "border-border/70 bg-background shadow-xs"
          : "text-muted-foreground hover:bg-hover hover:text-foreground",
      )}
    >
      <button
        type="button"
        data-chat-sidebar-tab=""
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 items-center gap-2 rounded-md px-1.5 text-ui font-medium"
        onClick={() => onSelect(threadKey)}
      >
        <Icon aria-hidden className="size-4 shrink-0" />
        <span className="max-w-36 truncate">{name}</span>
      </button>
      {closable ? (
        <span className="flex pointer-fine:opacity-0 group-hover/tab:opacity-100 has-[:focus-visible]:opacity-100">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Close {name}", { name })}
            className="size-5"
            onClick={() => onClose(threadKey)}
          >
            <XIcon className="size-3.5" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function ChatSidebarTabs(props: {
  tabs: readonly string[];
  activeKey: string;
  appearance: "claude" | "chatgpt" | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
}) {
  const gt = useGT();
  return (
    <nav
      aria-label={gt("Chats")}
      className="flex min-w-0 grow items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none]"
    >
      {props.tabs.map((key) => (
        <ChatSidebarTab
          key={key}
          threadKey={key}
          appearance={props.appearance}
          active={key === props.activeKey}
          closable={props.tabs.length > 1}
          onSelect={props.onSelect}
          onClose={props.onClose}
        />
      ))}
    </nav>
  );
}
