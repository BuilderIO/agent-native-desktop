import { StoreTitle } from "./StoreTitle";
import type { ShellAppEntry } from "@agent-native/shell";
import { Dialog } from "@base-ui/react/dialog";
import { T, useGT } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { Button } from "../ui/button";
import { isWorkspaceApp, togglePin, useLibrary } from "./library";
import { uninstallApp } from "./uninstall";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { descriptionFor } from "./storeDescriptions";
import { StoreGallery, galleryImages } from "./StoreGallery";
import { ProjectLinks } from "./ProjectLinks";
import { AppTile } from "./StoreArt";
import { StoreCapability } from "./StoreCapability";
import { appLink } from "./storeLinks";
import { StoreDetailHeader } from "./StoreShare";
import { officialAppInstallItem, StoreInstallCount } from "./StoreInstallCount";
import { AppDetailTabs } from "./AppDetailTabs";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { useWorkspaceSubtitle } from "./storeCatalogSearch";
import { discoverMods } from "../mods/modState";
import { BuiltInMods } from "./StoreMods";

function hasWorkspaceMods(app: ShellAppEntry) {
  return isWorkspaceApp(app) && !!app.catalogId && discoverMods(app.catalogId).length > 0;
}

export function WorkspaceModsButton({ app }: { readonly app: ShellAppEntry }) {
  const gt = useGT();
  if (!hasWorkspaceMods(app)) return null;
  return (
    <Sheet>
      <Tooltip>
        <TooltipTrigger
          render={
            <Dialog.Trigger
              render={<Button variant="ghost" size="icon-sm" aria-label={gt`Mods`} />}
            />
          }
        >
          <PuzzleIcon className="size-4" />
        </TooltipTrigger>
        <TooltipPopup>{gt`Mods`}</TooltipPopup>
      </Tooltip>
      <SheetPopup>
        <SheetHeader>
          <SheetTitle>{gt`${{ name: workspaceAppName(app) }} mods`}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <BuiltInMods sidebar query="" catalogId={app.catalogId} />
        </div>
      </SheetPopup>
    </Sheet>
  );
}

export function hasWorkspaceDetail(app: ShellAppEntry) {
  return (
    hasWorkspaceMods(app) ||
    (isWorkspaceApp(app) &&
      app.catalogId &&
      !!(descriptionFor(app.catalogId) || galleryImages(app.catalogId)))
  );
}
export function WorkspaceAppDetail({
  detail,
  category,
  back,
  action,
  installed,
  onOpenMods,
}: {
  readonly detail: ShellAppEntry;
  readonly category: string | undefined;
  readonly back: () => void;
  readonly action: React.ReactNode;
  readonly installed: boolean;
  readonly onOpenMods: () => void;
}) {
  const name = workspaceAppName(detail);
  const { library, busy } = useLibrary();
  const subtitle = useWorkspaceSubtitle();
  return (
    <div className="@container space-y-5">
      <StoreDetailHeader
        back={back}
        link={appLink(detail.catalogId)}
        appActions={{
          pin: installed
            ? {
                pinned: library.pins.includes(detail.profileId),
                toggle: () => togglePin(detail.profileId),
              }
            : undefined,
          uninstall: installed ? () => void uninstallApp(detail) : undefined,
          busy: !!busy,
        }}
      />
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 @md:flex">
        <div className="shrink-0 [&>*]:size-20 [&>span]:rounded-2xl @lg:[&>*]:size-24">
          <AppTile app={detail} />
        </div>
        <div className="min-w-0 flex-1 @max-md:contents">
          <div className="min-w-0 wrap-anywhere">
            <h1 className="text-2xl font-bold tracking-tight">
              <StoreTitle>{name}</StoreTitle>
            </h1>
            <p className="text-sm text-muted-foreground">{subtitle(detail)}</p>
          </div>
          <div className="@md:mt-3">{action}</div>
        </div>
      </div>
      <StoreCapability app={detail} />
      <AppDetailTabs
        name={name}
        mods={
          hasWorkspaceMods(detail) ? (
            <BuiltInMods query="" onManage={onOpenMods} catalogId={detail.catalogId} />
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>No mods yet.</T>
            </p>
          )
        }
      >
        {category && <p className="text-xs text-muted-foreground">{category}</p>}
        <StoreInstallCount kind="app" item={officialAppInstallItem(detail.catalogId)} />
        {detail.catalogId ? <StoreGallery id={detail.catalogId} name={name} /> : null}
        <ProjectLinks />
      </AppDetailTabs>
    </div>
  );
}
