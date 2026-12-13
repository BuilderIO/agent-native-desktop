import {
  DISPATCH_STARTER_SETUP_APPS,
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  type ShellAppEntry,
} from "@agent-native/shell";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { Button } from "../ui/button";
import { AppTile } from "./StoreArt";
import { BuiltInMods } from "./StoreMods";

// The installer talks to the built-in Labs workspace. A connected app can share its name.
export function hasWorkspaceMods(app: ShellAppEntry) {
  return (
    app.workspaceId === LABS_WORKSPACE_ID &&
    app.catalogId &&
    app.url === `${LABS_ORIGIN}/${app.catalogId}` &&
    Object.values(DISPATCH_STARTER_SETUP_APPS).some((ids) => ids.some((id) => id === app.catalogId))
  );
}

export function WorkspaceAppDetail({
  detail,
  back,
  open,
  onOpenMods,
}: {
  readonly detail: ShellAppEntry;
  readonly back: () => void;
  readonly open: () => void;
  readonly onOpenMods: () => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-7">
      <Button variant="ghost" size="sm" onClick={back}>
        <ChevronLeftIcon />
        <T>Back</T>
      </Button>
      <div className="flex flex-wrap items-center gap-4">
        <AppTile app={detail} />
        <h1 className="flex-1 text-2xl font-bold tracking-tight">{detail.displayName}</h1>
        <Button onClick={open} aria-label={gt("Open {name}", { name: detail.displayName })}>
          <T>Open</T>
        </Button>
      </div>
      <BuiltInMods query="" onManage={onOpenMods} catalogId={detail.catalogId} />
    </div>
  );
}
