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
  const Icon =
    visible.kind === "text"
      ? TextCursorIcon
      : visible.kind.toLowerCase() === "frame"
        ? FrameIcon
        : visible.kind.toLowerCase() === "layer"
          ? LayersIcon
          : ["object", "scene"].includes(visible.kind.toLowerCase())
            ? BoxIcon
            : MousePointer2Icon;
  return (
    <div
      className="mx-[var(--chat-composer-drawer-inset,0.75rem)] flex min-w-0 pt-2 pb-1"
      data-app-selection=""
    >
      <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[var(--control-radius)] border border-border/70 bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs">
        <Tooltip>
          <TooltipTrigger render={<span className="flex min-w-0 items-center gap-1.5" />}>
            <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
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
