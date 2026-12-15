import { ClaudeAI, OpenAI } from "../Icons";
import "./sidebarAppearance.css";

export function SidebarBrand({
  iconOnly = false,
  appearance,
  showAcp,
  provider,
}: {
  iconOnly?: boolean;
  appearance: "claude" | "chatgpt";
  showAcp: boolean;
  provider?: string | undefined;
}) {
  const claude = appearance === "claude";
  if (iconOnly)
    return claude ? (
      <ClaudeAI aria-label="Claude" className="size-5 shrink-0" />
    ) : (
      <OpenAI aria-label="ChatGPT" className="size-5 shrink-0" />
    );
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
    </div>
  );
}
