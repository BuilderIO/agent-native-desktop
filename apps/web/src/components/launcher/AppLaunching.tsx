import { useGT } from "gt-react";
import { AppWindowIcon } from "lucide-react";
import { Spinner } from "../ui/spinner";
import { hasOpenAppIcon, OpenAppIcon } from "./openAppIcons";

/** Fills the app pane while a saved app starts, so the layout never waits on the guest. */
export function AppLaunching({ id, name }: { readonly id: string; readonly name: string }) {
  const gt = useGT();
  return (
    <div
      data-app-launching={id}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-background text-muted-foreground"
    >
      {hasOpenAppIcon(id) ? (
        <OpenAppIcon id={id} small={false} />
      ) : (
        <AppWindowIcon className="size-11" aria-hidden />
      )}
      <div className="flex items-center gap-2 text-sm">
        <Spinner size="sm" tone="muted" />
        <span>{gt("Launching {name}…", { name })}</span>
      </div>
    </div>
  );
}
