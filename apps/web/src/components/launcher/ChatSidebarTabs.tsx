import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { observeResize } from "~/lib/observeResize";
import { XIcon } from "lucide-react";
import { useQuietThreadShell } from "../../state/entities";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

function revealActiveTab(tab: HTMLDivElement | null) {
  if (!tab?.parentElement) return;
  const reveal = () => tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  reveal();
  return observeResize([tab.parentElement, tab], reveal);
}

function ChatSidebarTab(props: {
  threadKey: string;
  active: boolean;
  closable: boolean;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
}) {
  const gt = useGT();
  const { threadKey, active, closable, onSelect, onClose } = props;
  const shell = useQuietThreadShell(parseScopedThreadKey(threadKey));
  const title = shell?.title.trim();
  const name = !title || title === "New thread" ? gt("New chat") : title;
  return (
    <div
      ref={active ? revealActiveTab : undefined}
      className={cn(
        "group/tab flex h-7 min-w-24 items-center rounded-md border border-transparent pr-0.5 text-xs",
        active
          ? "border-border/70 bg-background shadow-xs"
          : "text-muted-foreground hover:bg-hover hover:text-foreground",
      )}
    >
      <button
        type="button"
        data-chat-sidebar-tab=""
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 grow items-center rounded-md px-1.5 font-medium"
        onClick={() => onSelect(threadKey)}
      >
        <span className="max-w-40 truncate">{name}</span>
      </button>
      {closable ? (
        <span className="flex pointer-fine:opacity-0 group-hover/tab:opacity-100 has-[:focus-visible]:opacity-100">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Close {name}", { name })}
            className="size-4"
            onClick={() => onClose(threadKey)}
          >
            <XIcon className="size-3" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function ChatSidebarTabs(props: {
  tabs: readonly string[];
  activeKey: string;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
}) {
  const gt = useGT();
  return (
    <nav
      aria-label={gt("Chats")}
      className="flex min-w-0 grow items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none] [-webkit-app-region:no-drag]"
    >
      {props.tabs.map((key) => (
        <ChatSidebarTab
          key={key}
          threadKey={key}
          active={key === props.activeKey}
          closable={props.tabs.length > 1}
          onSelect={props.onSelect}
          onClose={props.onClose}
        />
      ))}
    </nav>
  );
}
