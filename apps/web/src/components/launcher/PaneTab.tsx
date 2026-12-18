import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

export const paneTabTriggerClass =
  "flex h-full min-w-0 grow items-center gap-2 rounded-md px-1.5 text-ui font-medium";

// The app menu may wrap the trigger. Keep the close button outside that menu and its trigger.
export function PaneTab({
  active,
  name,
  onClose,
  overlayClose,
  children,
  className,
  ...props
}: Pick<ComponentProps<"div">, "ref" | "onContextMenu" | "children" | "className"> & {
  active: boolean;
  name: string;
  overlayClose?: boolean;
  onClose: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div
      {...props}
      className={cn(
        "group/tab flex h-8 items-center rounded-lg border border-transparent px-1 text-sm [-webkit-app-region:no-drag]",
        active
          ? "bg-foreground/[0.06] text-foreground dark:bg-foreground/[0.08]"
          : "text-muted-foreground hover:bg-hover hover:text-foreground",
        className,
      )}
    >
      {children}
      {onClose ? (
        <span
          className={cn(
            "flex pointer-fine:opacity-0 group-hover/tab:opacity-100 has-[:focus-visible]:opacity-100",
            overlayClose &&
              "pointer-fine:absolute pointer-fine:right-1 pointer-fine:pointer-events-none group-hover/tab:pointer-events-auto",
          )}
        >
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Close {name}", { name })}
            className="size-5"
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}
