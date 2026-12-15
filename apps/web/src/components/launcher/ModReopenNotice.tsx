import { useGT } from "gt-react";
import { useLibrary } from "./library";

export function ModReopenNotice({
  appId,
  reopenRequired,
}: {
  appId: string;
  reopenRequired?: boolean | undefined;
}) {
  const gt = useGT();
  const { tabs } = useLibrary();
  const stale = tabs.find(
    (tab) =>
      (tab.app.id === appId || (appId === "photocraft" && tab.photo)) &&
      (reopenRequired || tab.pendingMods?.size),
  );
  if (!stale) return null;
  return (
    <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      {gt("Save your work, then close and reopen {app} to apply mod changes.", {
        app: stale.photo ? "PhotoCraft" : stale.app.name,
      })}
    </p>
  );
}
