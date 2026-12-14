import { useGT } from "gt-react";
import { SquarePenIcon } from "lucide-react";
import { ClaudeAI, OpenAI } from "../Icons";
import { Button } from "../ui/button";
import "./sidebarAppearance.css";

export function SidebarBrand({
  appearance,
  showAcp,
  provider,
  newChat,
}: {
  appearance: "claude" | "chatgpt";
  showAcp: boolean;
  provider?: string | undefined;
  newChat?: (() => void) | undefined;
}) {
  const gt = useGT();
  const claude = appearance === "claude";
  return (
    <div className="flex min-w-0 grow items-center gap-2" data-sidebar-brand="">
      {claude ? (
        <ClaudeAI aria-hidden className="size-5 shrink-0" />
      ) : (
        <OpenAI aria-hidden className="size-5 shrink-0" />
      )}
      <span className="text-base font-semibold tracking-tight">
        {claude ? "Claude" : "ChatGPT"}
      </span>
      {showAcp ? (
        <span className="rounded-md border bg-card px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
          {"ACP"}
        </span>
      ) : null}
      {provider ? <span className="truncate text-xs text-muted-foreground">{provider}</span> : null}
      {newChat ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt("New chat")}
          className="ml-auto"
          onClick={newChat}
        >
          <SquarePenIcon />
        </Button>
      ) : null}
    </div>
  );
}
