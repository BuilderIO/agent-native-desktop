import { StoreTitle } from "./StoreTitle";
import {
  DISPATCH_STARTER_SETUP_APPS,
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  type ShellAppEntry,
} from "@agent-native/shell";
import { Dialog } from "@base-ui/react/dialog";
import { T, useGT, useMessages } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { Button } from "../ui/button";
import { StoreActionButton } from "./StoreActionButton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { descriptionFor } from "./storeDescriptions";
import { StoreGallery, galleryImages } from "./StoreGallery";
import { GitHubStars, ProjectLinks } from "./ProjectLinks";
import { AppTile } from "./StoreArt";
import { StoreCapability } from "./StoreCapability";
import { appLink } from "./storeLinks";
import { StoreDetailHeader } from "./StoreShare";
import { AppDetailTabs } from "./AppDetailTabs";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { featuredPitch } from "./storeFeatured";
import { BuiltInMods } from "./StoreMods";

// The installer talks to the built-in Labs workspace. A connected app can share its name.
export function isWorkspaceApp(app: ShellAppEntry) {
  return (
    app.workspaceId === LABS_WORKSPACE_ID &&
    app.catalogId &&
    app.url === `${LABS_ORIGIN}/${app.catalogId}`
  );
}

export function useWorkspaceSubtitle() {
  const resolve = useMessages();
  const gt = useGT();
  return (app: ShellAppEntry, searchResult = false) => {
    const id = isWorkspaceApp(app) && app.catalogId;
    // Keep the service people searched for visible in a single line on narrow screens.
    if (searchResult) {
      if (id === "mail-2") return gt("Email synced with Gmail.");
      if (id === "calendar-2") return gt("Sync with Google Calendar.");
      if (id === "slack-2") return gt("Team chat connected to Slack.");
      if (id === "content-2") return gt("Docs synced with Notion.");
      if (id === "merge-2") return gt("Review GitHub pull requests.");
    }
    const pitch = id && featuredPitch(id);
    return pitch ? resolve(pitch) : app.description?.trim() || app.workspaceName;
  };
}

function hasWorkspaceMods(app: ShellAppEntry) {
  return (
    isWorkspaceApp(app) &&
    Object.values(DISPATCH_STARTER_SETUP_APPS).some((ids) => ids.some((id) => id === app.catalogId))
  );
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
              render={<Button variant="ghost" size="icon-sm" aria-label={gt("Mods")} />}
            />
          }
        >
          <PuzzleIcon className="size-4" />
        </TooltipTrigger>
        <TooltipPopup>{gt("Mods")}</TooltipPopup>
      </Tooltip>
      <SheetPopup>
        <SheetHeader>
          <SheetTitle>{gt("{name} mods", { name: workspaceAppName(app) })}</SheetTitle>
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
  open,
  onOpenMods,
}: {
  readonly detail: ShellAppEntry;
  readonly category: string | undefined;
  readonly back: () => void;
  readonly open: () => void;
  readonly onOpenMods: () => void;
}) {
  const gt = useGT();
  const name = workspaceAppName(detail);
  const subtitle = useWorkspaceSubtitle();
  return (
    <div className="@container space-y-5">
      <StoreDetailHeader back={back} link={appLink(detail.catalogId)} />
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
          <div className="@md:mt-3">
            <StoreActionButton
              installed
              prominent
              onClick={open}
              aria-label={gt("Open {name}", { name })}
            >
              <T>Open</T>
            </StoreActionButton>
          </div>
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
        <div className="flex flex-wrap items-center justify-around gap-3 border-y py-4 text-xs text-muted-foreground">
          <GitHubStars />
          {category ? <span>{category}</span> : null}
        </div>
        {detail.catalogId ? <StoreGallery id={detail.catalogId} name={name} /> : null}
        <ProjectLinks />
      </AppDetailTabs>
    </div>
  );
}
