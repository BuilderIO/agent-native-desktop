import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  currentAppSelection,
  dismissAppSelection,
  subscribeAppSelection,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import {
  BoxIcon,
  FrameIcon,
  LayersIcon,
  MousePointer2Icon,
  TextCursorIcon,
  XIcon,
} from "lucide-react";
import { bindSelectedItem } from "~/lib/selectedItem";
import { Button } from "../ui/button";
import { isChatShown, useLibrary } from "../launcher/library";

export function AppSelectionChip({
  scope,
  workspaceKey,
  launcher,
}: {
  scope: string;
  workspaceKey: string | null;
  launcher: boolean;
}) {
  const { active, panel, modsBesideChat, styleWorkspace } = useLibrary();
  const key =
    launcher && active && isChatShown({ panel, modsBesideChat })
      ? styleWorkspace
        ? null
        : "editor:" + active
      : workspaceKey;
  const visible = useSyncExternalStore(subscribeAppSelection, () =>
    key ? currentAppSelection(key, scope) : null,
  );
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind only the chip painted in this composer, including after route changes.
  useLayoutEffect(() => (visible ? bindSelectedItem(scope, visible) : undefined), [scope, visible]);
  if (!visible) return null;
  const highlighted = visible.kind === "text" && visible.id === "highlight";
  const label = highlighted ? gt("Selected text") : visible.title;
  return (
    <div
      className="mx-[var(--chat-composer-drawer-inset,0.75rem)] flex min-w-0 pt-2 pb-1"
      data-app-selection=""
    >
      <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs">
        <Tooltip>
          <TooltipTrigger render={<span className="flex min-w-0 items-center gap-1.5" />}>
            <SelectionIcon kind={visible.kind} />
            <span className="truncate font-medium">{label}</span>
          </TooltipTrigger>
          <TooltipPopup>
            {visible.appName} · {highlighted ? label : `${visible.kind} · ${label}`}
          </TooltipPopup>
        </Tooltip>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt("Remove {name} from context", { name: label })}
          onClick={() => dismissAppSelection(visible, scope)}
        >
          <XIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}

function SelectionIcon({ kind }: { kind: string }) {
  const lower = kind.toLowerCase();
  const className = "size-3.5 shrink-0 text-muted-foreground";
  if (lower === "text") return <TextCursorIcon className={className} aria-hidden="true" />;
  if (lower === "frame") return <FrameIcon className={className} aria-hidden="true" />;
  if (lower === "layer") return <LayersIcon className={className} aria-hidden="true" />;
  if (lower === "object" || lower === "scene")
    return <BoxIcon className={className} aria-hidden="true" />;
  return <MousePointer2Icon className={className} aria-hidden="true" />;
}

/** The composer's chip as it reads in a sent message: same look, nothing to remove. */
export function SentSelectionChip({ kind, title }: { kind: string; title: string }) {
  return (
    <div className="mb-1.5 flex min-w-0" data-app-selection="sent">
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-xs">
        <SelectionIcon kind={kind} />
        <span className="truncate font-medium">{title}</span>
      </span>
    </div>
  );
}
