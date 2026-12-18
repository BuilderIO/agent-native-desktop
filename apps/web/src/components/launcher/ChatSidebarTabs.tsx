import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { useQuietThreadShell } from "../../state/entities";
import { PaneTab, paneTabTriggerClass } from "./PaneTab";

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
    <PaneTab
      ref={active ? revealActiveTab : undefined}
      active={active}
      name={name}
      overlayClose
      className="relative min-w-20"
      onClose={closable ? () => onClose(threadKey) : undefined}
    >
      <button
        type="button"
        data-chat-sidebar-tab=""
        aria-current={active ? "page" : undefined}
        className={cn(
          paneTabTriggerClass,
          "justify-center",
          closable &&
            "[--close-fade:linear-gradient(to_right,black_calc(100%-2.25rem),transparent_calc(100%-1.25rem))] pointer-fine:group-hover/tab:mask-(--close-fade) pointer-fine:[&:has(+span_:focus-visible)]:mask-(--close-fade)",
        )}
        onClick={() => onSelect(threadKey)}
      >
        <span className="max-w-40 truncate">{name}</span>
      </button>
    </PaneTab>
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
      className="flex min-w-0 grow items-center gap-1 overflow-x-auto px-0.5 py-1 [scrollbar-width:none] [-webkit-app-region:no-drag]"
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
