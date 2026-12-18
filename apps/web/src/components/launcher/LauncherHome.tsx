import { rankStore } from "@t3tools/shared/storeSearch";
import { StoreTitle } from "./StoreTitle";
import { useAppFlowyInstall, cancelAppFlowyInstall } from "./appflowyClient";
import { GetProgressText } from "./getProgress";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { SharingWaitlist } from "./SharingWaitlist";
import { StoreActionButton } from "./StoreActionButton";
import { AppGet } from "./AppGet";
import { useStoreDirectory } from "./StoreDirectory";
import { matchesAgentMentions } from "./AgentMentionsMod";
import { CommunityMods } from "./CommunityMods";
import { GitHubGet, GitHubImport, CommunityApps } from "./CommunityApps";
import { GitHubModImport, looksLikeModLink } from "./GitHubModImport";
import {
  appPinKey,
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  getPinnedAppKeys,
  resolveWorkspaceApps,
  subscribeWorkspacePreferences,
  type ShellAppEntry,
} from "@agent-native/shell";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import {
  isDeveloperToolApp,
  localWebModListings,
  hasLocalWebListings,
} from "./developerToolsCatalog";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  LayoutGridIcon,
  PinIcon,
  RefreshCwIcon,
  SearchIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { openContextMenuFromKeyboard } from "~/contextMenuSource";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  hasWorkspaceDetail,
  isWorkspaceApp,
  useWorkspaceSubtitle,
  WorkspaceAppDetail,
} from "./WorkspaceAppDetail";
import { cn } from "~/lib/utils";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Spinner } from "../ui/spinner";
import { RequiresAccount, StoreCapability } from "./StoreCapability";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import styles from "./launcher-art.module.css";
import { canUninstall, showAppMenu, uninstallApp } from "./uninstall";
import { LaunchTile } from "./LaunchTile";
import { LauncherErrorDetails } from "./LauncherErrorDetails";
import { splitLauncherError } from "./launcherError";
import { GitHubStars, ProjectLinks, repo, starCount } from "./ProjectLinks";
import { AppPreview, AppTile, modAppBadge, featureImage } from "./StoreArt";
import { FeaturedRail, PromoCard, usePromoShuffle } from "./FeaturedRail";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { sidebarListing } from "./SidebarModCard";
import { featuredMods } from "./storeModPromos";
import { ModListing } from "./ModListing";
import { ModArtwork } from "./ModArtwork";
import { isCraft, mixCraft, promoMix } from "./storeMix";
import { storeCollections } from "./storeCollections";
import { compactAppName, workspaceAppName } from "@agent-native/shell/appNames";
import { desktopPromoIds, emptyDiscoverIds, featuredPitch } from "./storeFeatured";
import { appLink, collectionLink, storeDestination } from "./storeLinks";
import { StoreShare, StoreDetailHeader, useStoreCopy } from "./StoreShare";
import { AppDetailTabs } from "./AppDetailTabs";
import { useReviewedMods, type ReviewedMods } from "./useReviewedMods";
import { AppDetailMods } from "./AppDetailMods";
import { SourceUpdate } from "./SourceUpdate";
import {
  BuiltInMods,
  rankListingMods,
  rankStarterMods,
  StoreListings,
  StoreMods,
} from "./StoreMods";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import { ModCollection } from "./ModCard";
import { InstalledMods } from "../mods/ModsPage";
import { storeStarterMods } from "../mods/modState";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import {
  acquire,
  onStoreOpen,
  canGet,
  canImportEditor,
  opensWebsite,
  canLaunch,
  canOpenSourceEdition,
  clearError,
  clearRequestedDetail,
  selectLauncherPage,
  editors,
  isLocalApp,
  isNativeApp,
  openLocalApp,
  readLocalApps,
  createNewApp,
  type LocalApp,
  localPackage,
  packageTab,
  packageHistory,
  restorePackage,
  preferences,
  recordLaunch,
  isLocalBuild,
  t3App,
  togglePin,
  setAppHidden,
  useLibrary,
} from "./library";

import { useSourceChat } from "./useSourceChat";
import { hasSource, hasT3, source } from "./sourceClient";
import { nativeExternalListing } from "./nativeExternalClient";
const publisher = "ArtCraft";

type Props = {
  readonly initialPage?: import("./library").LauncherPage;
  readonly entries: readonly ShellAppEntry[];
  readonly onOpenApp: (app: ShellAppEntry) => void | Promise<boolean | void>;
  readonly onOpenMods: () => void;
};
type App = ArtcraftApp | ShellAppEntry;
type StoreTab = "discover" | "apps" | "mods" | "installed";
type StoreSort = "category" | "popular" | "name";
type StorePosition = {
  appId: string;
  seed: number | undefined;
  catalog: string;
  tab: StoreTab;
  sort: StoreSort;
  search: string;
  collection: string | null;
  top: number;
};
// Only the next Store visit in this window can resume a launch.
let storeReturn: StorePosition | undefined;
function storeCatalog(environment: string | null, entries: Props["entries"]) {
  return JSON.stringify([
    environment,
    entries.map(({ workspaceId, profileId, catalogId }) => [workspaceId, profileId, catalogId]),
  ]);
}
const key = (app: App) => ("appId" in app ? app.profileId : app.id);
const label = (app: App) => ("appId" in app ? workspaceAppName(app) : app.name);
const stars = (app: App) => starCount("appId" in app ? undefined : app) ?? -1;
const promoted: ReadonlySet<string> = new Set(emptyDiscoverIds);
const rank = (app: ShellAppEntry) => ["clips", "design", "mail", "calendar"].indexOf(app.appId);
function Title({
  children,
  action,
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold tracking-tight">{children}</h2>
      {action}
    </div>
  );
}
// Notices float over the page. In the flow they push the listing down and scroll anchoring then moves the viewport.
// Store notices stay below the extension sheet, which shows its own progress and Open action.
const noticePosition = "fixed right-4 bottom-4 z-40 text-sm shadow-lg/5";
const noticeDock = cn(noticePosition, "w-[min(28rem,calc(100%-2rem))]");
function isHosted(app: ArtcraftApp) {
  return Boolean(app.url) && !localPackage(app);
}
function hostedEdition(app: ArtcraftApp, tabs: ReturnType<typeof useLibrary>["tabs"]) {
  if (!canOpenSourceEdition(app)) return "website";
  const tabUrl = packageTab(tabs, app.id)?.url;
  if (tabUrl === app.url) return "website";
  return tabUrl ? "local" : "unknown";
}
function hasInstalledMod(app: ArtcraftApp, reviewed: ReviewedMods) {
  return reviewed.items.some((item) => item.appId === app.id && item.installed);
}
function hasAction(app: ArtcraftApp, installed: boolean, reviewed: ReviewedMods) {
  return installed || hasInstalledMod(app, reviewed)
    ? canLaunch(app)
    : canGet(app) || canImportEditor(app) || opensWebsite(app);
}
function AppAction({
  app,
  reviewed,
  prominent = false,
}: {
  readonly app: ArtcraftApp;
  readonly reviewed: ReviewedMods;
  readonly prominent?: boolean;
}) {
  const { library, busy } = useLibrary();
  const gt = useGT();
  const open = app.id === t3App.id || !!library.installed[app.id] || hasInstalledMod(app, reviewed);
  if (!hasAction(app, open, reviewed)) return null;
  if (!open && canImportEditor(app)) return <GitHubGet repo={repo(app)} name={app.name} />;
  const website = opensWebsite(app);
  const action = open || website ? gt("Open") : gt("Get");
  return (
    <AppGet
      app={app}
      installed={open || website}
      actionLabel={action}
      busyAppId={busy}
      prominent={prominent}
    />
  );
}
function PackageRestore({ app }: { app: ArtcraftApp }) {
  const gt = useGT();
  const { busy, tabs } = useLibrary();
  const running = !!packageTab(tabs, app.id);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof packageHistory>> | null>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the retained archive from desktop after an install, update or restore.
  useEffect(() => {
    if (history !== undefined) return;
    let current = true;
    void packageHistory(app).then(
      (result) => {
        if (current) setHistory(result);
      },
      () => {
        if (current) setHistory(null);
      },
    );
    return () => {
      current = false;
    };
  }, [app, history]);
  if (history === null)
    return (
      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setHistory(undefined)}>
        {gt("Retry version history")}
      </Button>
    );
  if (history?.mismatch || history?.rollbackBlockedReason) {
    return (
      <div role="status" className="flex w-full items-start gap-2 text-xs text-muted-foreground">
        <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
        <div className="space-y-1">
          {history.mismatch && history.sourceVersion ? (
            <p>
              {!running && history.sourceVersion === app.web?.version
                ? gt(
                    "Package {version} and custom build {sourceVersion} differ. Use Check now to reactivate your custom build or review your edits in Mods.",
                    { version: history.version, sourceVersion: history.sourceVersion },
                  )
                : gt(
                    "Package {version} and custom build {sourceVersion} differ. Your custom build is inactive. Open Mods to review your edits.",
                    { version: history.version, sourceVersion: history.sourceVersion },
                  )}
            </p>
          ) : null}
          {history.rollbackBlockedReason ? <p>{history.rollbackBlockedReason}</p> : null}
        </div>
      </div>
    );
  }
  const previous = history?.previousVersion;
  if (!previous) return null;
  if (running)
    return (
      <span className="text-xs text-muted-foreground">
        {gt("Close {name} to restore {version}.", { name: app.name, version: previous })}
      </span>
    );
  async function confirm(version: string) {
    if (
      await requestConfirmDialog(
        history?.sourceVersion
          ? gt(
              "Restore {name} and your saved source build to {version}? This switches to the edits saved for that version.",
              { name: app.name, version },
            )
          : gt(
              "Restore {name} to {version}? Your mod settings will stay in place. Use Check now to install this update again.",
              { name: app.name, version },
            ),
        { variant: "default" },
      )
    ) {
      await restorePackage(app, version, history?.sourceVersion);
      setHistory(undefined);
    }
  }
  return (
    <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void confirm(previous)}>
      {gt("Restore {version}", { version: previous })}
    </Button>
  );
}

type Schedule = "weekly" | "daily" | "manual";
// Store > Installed: every app in My Apps plus the built-in apps hidden from it, each with one
// Manage menu. Downloaded apps keep their update checks and version restore there.
function InstalledApps({
  apps,
  loading,
  failed,
  retry,
  open,
  describe,
}: {
  readonly apps: readonly App[];
  readonly loading: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
  readonly open: (app: App) => void;
  readonly describe: (app: App) => string;
}) {
  const { library, busy, tabs } = useLibrary();
  const gt = useGT();
  const [upstream, setUpstream] = useState<Awaited<ReturnType<typeof source>>>({});
  const [checking, setChecking] = useState(false);
  const [issue, setIssue] = useState("");
  const showSource = hasT3 && !!library.installed[t3App.id];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the locally cached update report without starting an upstream request.
  useEffect(() => {
    if (!showSource) return;
    let live = true;
    void source({ action: "updates" }).then(
      (result) => {
        if (live) setUpstream(result);
      },
      (error: unknown) => {
        if (live) setIssue(String(error));
      },
    );
    return () => {
      live = false;
    };
  }, [showSource]);
  async function check(frequency: Schedule | "now") {
    setChecking(true);
    setIssue("");
    try {
      setUpstream(await source({ action: "updates", frequency }));
    } catch (error) {
      setIssue(String(error));
    }
    setChecking(false);
  }
  function row(app: App) {
    const name = label(app);
    const builtIn = "appId" in app ? app : undefined;
    const pkg = "appId" in app ? undefined : app;
    const isT3 = pkg?.id === t3App.id;
    const saved = pkg && library.installed[pkg.id];
    const updatable = pkg && saved && (isT3 ? hasT3 : !!localPackage(pkg)) ? pkg : undefined;
    const updates = !!updatable;
    const hidden = !!builtIn && library.hidden.includes(builtIn.profileId);
    const schedule = isT3 ? (upstream.schedule ?? "weekly") : saved?.schedule;
    const checkedAt = isT3 ? upstream.checkedAt : saved?.checkedAt;
    const running = pkg && packageTab(tabs, pkg.id);
    const status = !updates
      ? describe(app)
      : isT3 && issue
        ? issue
        : isT3 && upstream.available
          ? gt("Upstream {version} awaits review.", { version: upstream.available })
          : busy === pkg?.id || (isT3 && checking)
            ? gt("Checking…")
            : !checkedAt
              ? gt("No check yet")
              : running && running.version !== saved?.version
                ? gt("Reopen to finish updating")
                : gt("Last checked {time}", { time: new Date(checkedAt).toLocaleString() });
    const removable = pkg && !isLocalApp(pkg) && canUninstall(pkg, !!saved) ? pkg : undefined;
    const menu = (
      <>
        {updatable ? (
          <>
            <MenuItem
              disabled={!!busy || checking || (!!running && !isT3)}
              onClick={() => (isT3 ? void check("now") : void acquire(updatable, "check"))}
            >
              <RefreshCwIcon />
              {running && !isT3
                ? gt("Close the app before checking for updates.")
                : gt("Check now")}
            </MenuItem>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{gt("Check for {name} updates", { name })}</MenuGroupLabel>
              <MenuRadioGroup
                value={schedule}
                onValueChange={(value: string) => {
                  if (value !== "weekly" && value !== "daily" && value !== "manual") return;
                  if (isT3) void check(value);
                  else preferences(updatable.id, { schedule: value });
                }}
              >
                <MenuRadioItem value="weekly" disabled={isT3 && checking}>
                  {gt("Weekly")}
                </MenuRadioItem>
                <MenuRadioItem value="daily" disabled={isT3 && checking}>
                  {gt("Daily")}
                </MenuRadioItem>
                <MenuRadioItem value="manual" disabled={isT3 && checking}>
                  {gt("Manually")}
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
          </>
        ) : null}
        {builtIn ? (
          <MenuItem onClick={() => setAppHidden(builtIn.profileId, !hidden)}>
            {hidden ? <EyeIcon /> : <EyeOffIcon />}
            {hidden ? gt("Show in My Apps") : gt("Hide from My Apps")}
          </MenuItem>
        ) : null}
        {removable ? (
          <>
            {updates ? <MenuSeparator /> : null}
            <MenuItem
              variant="destructive"
              disabled={!!busy}
              onClick={() => void uninstallApp(removable, gt)}
            >
              <Trash2Icon />
              {gt("Uninstall")}
            </MenuItem>
          </>
        ) : null}
      </>
    );
    return (
      <li key={key(app)} className="space-y-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <AppTile app={app} />
          <div className="min-w-40 flex-1">
            <h3 className="text-sm font-semibold tracking-tight">
              {name}
              {updates ? (
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                  {saved?.version}
                </span>
              ) : null}
            </h3>
            <p className="truncate text-xs text-muted-foreground">
              {hidden ? gt("Hidden from My Apps") : status}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {updates || removable || builtIn ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="store-pill"
                      variant="store-open"
                      data-store-action="open"
                      aria-label={gt("Manage {name}", { name })}
                    />
                  }
                >
                  {gt("Manage")}
                </MenuTrigger>
                <MenuPopup align="end" width="content">
                  {menu}
                </MenuPopup>
              </Menu>
            ) : null}
            <StoreActionButton
              installed
              disabled={!builtIn && !!busy}
              onClick={() => open(app)}
              aria-label={gt("Open {name}", { name })}
            >
              <T>Open</T>
            </StoreActionButton>
          </div>
        </div>
        {isT3 ? (
          <SourceUpdate />
        ) : updatable && saved ? (
          <PackageRestore
            key={saved.version + ":" + saved.checkedAt + ":" + !!running}
            app={updatable}
          />
        ) : null}
      </li>
    );
  }
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold tracking-tight">{gt("Apps")}</h2>
      {failed ? (
        <Alert variant="error">
          <AlertDescription>{gt("Could not load local apps.")}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={retry}>
              <T>Retry</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {apps.length ? (
        <ul className="divide-y rounded-xl border bg-card">{apps.map(row)}</ul>
      ) : failed ? null : loading ? (
        <p
          role="status"
          aria-label={gt("Loading apps…")}
          className="rounded-xl border p-6 text-sm text-muted-foreground"
        >
          {gt("Loading apps…")}
        </p>
      ) : (
        <p className="rounded-xl border p-6 text-sm text-muted-foreground">
          {gt("Apps you add or create will appear here.")}
        </p>
      )}
    </section>
  );
}
function Detail({
  app,
  back,
  reviewed,
  category,
}: {
  readonly category: string | undefined;
  readonly app: ArtcraftApp;
  readonly back: () => void;
  readonly reviewed: ReviewedMods;
}) {
  const { busy, library, tabs } = useLibrary();
  const gt = useGT();
  const resolveMessage = useMessages();
  const tagline = desktopPromoIds.includes(app.id) ? featuredPitch(app.id) : undefined;
  const installed = library.installed[app.id];
  const pinned = library.pins.includes(app.id);
  const sourceApp = app.id === t3App.id;
  const nativeApp = isNativeApp(app);
  const eligible = canLaunch(app) && (sourceApp || (hasSource && isSourceEditableEditor(app.id)));
  const edition = hostedEdition(app, tabs);
  const editionLabel =
    !installed && canImportEditor(app)
      ? gt("Import from GitHub")
      : edition === "local"
        ? gt("Local app")
        : edition === "unknown"
          ? gt("Website or local app")
          : gt("Hosted app");
  return (
    <div role="region" aria-label={app.name} className="@container space-y-5">
      <StoreDetailHeader back={back} link={appLink(app.id)} />
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 @md:flex">
        <div className="shrink-0 [&>*]:size-20 [&>span]:rounded-2xl @lg:[&>*]:size-24">
          <AppTile app={app} />
        </div>
        <div className="min-w-0 flex-1 @max-md:contents">
          <div className="min-w-0 wrap-anywhere">
            <h1 className="text-2xl font-bold tracking-tight">
              <StoreTitle>{app.name}</StoreTitle>
            </h1>
            <p className="text-sm text-muted-foreground">
              {tagline ? resolveMessage(tagline) : app.summary}
            </p>
          </div>
          {hasAction(app, !!installed, reviewed) ? (
            <div className="@md:mt-3">
              <AppAction app={app} reviewed={reviewed} prominent />
            </div>
          ) : null}
        </div>
        {installed ? (
          <Button
            className="justify-self-start"
            variant="outline"
            size="sm"
            aria-pressed={pinned}
            onClick={() => togglePin(app.id)}
          >
            <PinIcon />
            {pinned ? <T>Unpin</T> : <T>Pin</T>}
          </Button>
        ) : null}
      </div>
      <RequiresAccount app={app} />
      <StoreCapability app={app} importing={!installed && canImportEditor(app)} />
      <AppDetailTabs
        name={app.name}
        mods={<AppDetailMods app={app} reviewed={eligible ? reviewed : undefined} />}
      >
        <div className="flex flex-wrap items-center justify-around gap-3 border-y py-4 text-xs text-muted-foreground">
          <GitHubStars app={app} />
          <span>
            {category && category !== app.category ? `${category} · ${app.category}` : app.category}
          </span>
          <span>
            {sourceApp
              ? canLaunch(app)
                ? gt("Local app")
                : gt("Requires Agent-Native on an Apple silicon Mac")
              : app.id === "plannotator"
                ? canLaunch(app)
                  ? gt("50 MB download")
                  : gt("Requires Agent-Native on an Apple silicon Mac")
                : app.id === "opencode"
                  ? canLaunch(app)
                    ? gt("118 MB download")
                    : gt("Requires Agent-Native on an Apple silicon Mac")
                  : app.id === "code-server"
                    ? canLaunch(app)
                      ? gt("213 MB download")
                      : gt("Requires Agent-Native on an Apple silicon Mac")
                    : isLocalWebId(app.id) || isDeveloperToolApp(app.id)
                      ? canLaunch(app)
                        ? gt("Local app")
                        : gt("Requires Agent-Native on an Apple silicon Mac")
                      : app.id === "hyperframes"
                        ? canLaunch(app)
                          ? gt("One local project · No thumbnails")
                          : gt("Requires Agent-Native on an Apple silicon Mac")
                        : app.id === "appflowy"
                          ? canLaunch(app)
                            ? gt("Built on this device · {version}", { version: "0.15.3" })
                            : gt("Requires Agent-Native on an Apple silicon Mac")
                          : nativeApp
                            ? canLaunch(app)
                              ? gt("Native desktop app · {version}", {
                                  version:
                                    installed?.version ??
                                    nativeExternalListing(app.id)?.version ??
                                    (app.id === "mailspring"
                                      ? "1.26.2"
                                      : app.id === "dbeaver"
                                        ? "26.3.0"
                                        : "5.3.1"),
                                })
                              : gt("Requires Agent-Native on an Apple silicon Mac")
                            : localPackage(app)
                              ? gt("Desktop download · {version}", {
                                  version: installed?.version ?? app.web!.version,
                                })
                              : isLocalBuild(app) || (!app.url && canOpenSourceEdition(app))
                                ? gt("Built on this device")
                                : app.url
                                  ? editionLabel
                                  : app.web
                                    ? gt("Requires Agent-Native desktop")
                                    : gt("Source only")}
          </span>
        </div>
        {localPackage(app) && app.id === "figcraft" ? (
          <p className="text-xs text-muted-foreground">
            <T>Agent-Native adds document tabs to FigCraft.</T>
          </p>
        ) : localPackage(app) && app.id === "photocraft" ? (
          <p className="text-xs text-muted-foreground">
            <T>Agent-Native adds image import to PhotoCraft.</T>
          </p>
        ) : null}
        <AppPreview app={app} />
        <ProjectLinks app={app} />
        {canUninstall(app, !!installed) ? (
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={!!busy}
            onClick={() => void uninstallApp(app, gt)}
          >
            <T>Uninstall</T>
          </Button>
        ) : null}
      </AppDetailTabs>
    </div>
  );
}
export function LauncherHome(props: Props) {
  const { visit, page } = useLibrary();
  const environment = usePrimaryEnvironmentId();
  // Retain a browse session only within this account and workspace catalog.
  const scope =
    (props.initialPage ?? page) === "home"
      ? visit
      : visit + storeCatalog(environment, props.entries);
  return <LauncherPageContent key={scope} {...props} />;
}
function LauncherPageContent({ initialPage, entries, onOpenApp, onOpenMods }: Props) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const pitch = (message?: string) => (message ? resolveMessage(message) : undefined);
  const { library, busy, choosing, error, active, retry, requestedDetail, newApp } = useLibrary();
  // Waiting on the user's choice is not work: no spinner or timer until setup actually runs.
  const working = busy === choosing ? null : busy;
  const appFlowyRequest = useAppFlowyInstall();
  const [projects, setProjects] = useState<LocalApp[] | null>(hasSource ? null : []);
  const localApps = projects ?? [];
  const workspacePins = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getPinnedAppKeys,
    getPinnedAppKeys,
  );
  const [localIssue, setLocalIssue] = useState(false);
  const localRead = useRef(0);
  const refreshLocalApps = useStableCallback(() => {
    const request = ++localRead.current;
    void readLocalApps().then(
      (apps) => {
        if (localRead.current !== request) return;
        setProjects(apps);
        setLocalIssue(false);
      },
      () => {
        if (localRead.current === request) setLocalIssue(true);
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop library is authoritative after edits and restarts.
  useEffect(() => {
    if (!hasSource || active) return;
    refreshLocalApps();
    return () => {
      localRead.current++;
    };
  }, [active, refreshLocalApps]);
  const openingChat = newApp?.tag === "Opening";
  const creating = newApp?.tag === "Creating" || newApp?.tag === "Created" || openingChat;
  const retryChat = newApp?.tag === "OpenFailed";
  const [sharing, setSharing] = useState(false);
  const chat = useSourceChat();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironment = usePrimaryEnvironmentId();
  const signedInEmail = (
    primaryEnvironment === null ? undefined : providersByEnvironment.get(primaryEnvironment)
  )?.find((provider) => provider.auth.status === "authenticated")?.auth.email;
  const createButton = (label: string) => (
    <Button variant="outline" disabled={creating || !!busy} onClick={() => void createNewApp(chat)}>
      {retryChat ? null : <PlusIcon />}
      {retryChat
        ? gt("Retry")
        : openingChat
          ? gt("Opening chat…")
          : creating
            ? gt("Creating…")
            : label}
    </Button>
  );
  const communityActions = hasSource ? (
    <div className="flex flex-wrap gap-2">
      <GitHubImport
        label={gt("Import repo")}
        showInstaller={setDetail}
        disabled={creating || !!busy}
      />
      {createButton(gt("Create app"))}
    </div>
  ) : null;
  const preparing = [...editors, ...localApps].find((app) => app.id === busy);
  const errorText = splitLauncherError(error ?? "");
  const { page: chosenPage } = useLibrary();
  const page = initialPage ?? chosenPage;
  const inStore = page !== "home";
  const storeListed = (app: ShellAppEntry) =>
    !isWorkspaceApp(app) || firstPartyStoreApps.has(app.catalogId ?? "");
  const owned = entries
    .filter((a) => a.appId !== "browser")
    .sort((a, b) => (rank(a) < 0 ? 10 : rank(a)) - (rank(b) < 0 ? 10 : rank(b)));
  const builtin = owned.filter((a) => !inStore || storeListed(a));
  const [destination] = useState(() => storeDestination(requestedDetail));
  const [mod, setMod] = useState(destination.modId);
  const [promo, setPromo] = useState<ReturnType<typeof featuredMods>[number]>();
  const [manageApp, setManageApp] = useState<string>();
  const [discoverTop, setDiscoverTop] = useState<number>();
  const [back] = useState(() =>
    page === "store" &&
    !requestedDetail &&
    storeReturn?.catalog === storeCatalog(primaryEnvironment, entries) &&
    library.installed[storeReturn.appId]
      ? storeReturn
      : undefined,
  );
  const [tab, setTab] = useState<StoreTab>(
    destination.tab ??
      back?.tab ??
      (page === "mods" ? "mods" : page === "updates" ? "installed" : "discover"),
  );
  const [selection, setSelection] = useState<App | { id: string; unavailable: App } | null>(() => {
    const id = destination.appId;
    if (!id) return null;
    const editor = editors.find((app) => app.id === id);
    if (
      editor &&
      (typeof requestedDetail === "string" ||
        (canLaunch(editor) &&
          (canGet(editor) ||
            canImportEditor(editor) ||
            opensWebsite(editor) ||
            library.installed[id])))
    ) {
      return editor;
    }
    const entry = builtin.find((app) => app.catalogId === id && hasWorkspaceDetail(app));
    if (entry) return entry;
    if (!inStore || destination.tab !== "apps") return null;

    // A published app can be missing on this device or in the current workspace.
    // Use its public artwork and name only, never an action from the offline catalog.
    if (editor) return { id, unavailable: editor };
    if (!firstPartyStoreApps.has(id)) return null;
    const catalog = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
    const app = catalog.entries.find((item) => item.catalogId === id);
    return app ? { id, unavailable: app } : null;
  });
  // A link from elsewhere (the New chat Store preview) opens this app's page first.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the request is consumed once the page that honors it has mounted
  useEffect(() => {
    clearRequestedDetail();
  }, []);
  const scroller = useRef<HTMLElement>(null);
  const origin = useRef<{ top: number; trigger: HTMLElement | null } | null>(null);
  function rememberOrigin(trigger?: HTMLElement) {
    if (scroller.current) {
      origin.current = {
        top: scroller.current.scrollTop,
        trigger:
          trigger ??
          (document.activeElement instanceof HTMLElement ? document.activeElement : null),
      };
    }
  }
  function setDetail(app: App | null, trigger?: HTMLElement) {
    if (app) rememberOrigin(trigger);
    setMod(undefined);
    setPromo(undefined);
    setSelection(app);
  }
  const detail =
    selection && "appId" in selection
      ? builtin.find(
          (entry) => entry.profileId === selection.profileId && hasWorkspaceDetail(entry),
        )
      : selection;
  const showingDetail = !!detail || !!promo;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore DOM focus and scroll before the browser paints the destination.
  useLayoutEffect(() => {
    const main = scroller.current;
    const saved = origin.current;
    if (!main || !saved) return;
    if (showingDetail) {
      main.scrollTop = 0;
      main.focus({ preventScroll: true });
    } else {
      main.scrollTop = saved.top;
      const trigger = saved.trigger;
      (trigger && main.contains(trigger) ? trigger : main).focus({ preventScroll: true });
      origin.current = null;
    }
  }, [showingDetail, origin, scroller]);
  const reviewed = useReviewedMods(
    hasSource && (page === "store" || page === "mods" || (!!detail && !("appId" in detail))),
  );
  const starter = useStarterModInstaller();
  const { seed, shuffle } = usePromoShuffle(back?.seed);
  const [search, setSearch] = useState(destination.query ?? back?.search ?? "");
  const [sort, setSort] = useState<StoreSort>(back?.sort ?? "category");
  const appSort = sort === "category" ? "popular" : sort;
  const [collection, setCollection] = useState<string | null>(
    destination.collection ?? back?.collection ?? null,
  );
  const detailLink = detail ? appLink("appId" in detail ? detail.catalogId : detail.id) : undefined;
  const copy = useStoreCopy(
    scroller,
    inStore && !active ? tab : null,
    detail ? (detailLink ?? collectionLink("apps", "", null)) : undefined,
    search,
    collection,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app route unmounts the Store. Restore its listing before paint.
  useLayoutEffect(() => {
    if (back && scroller.current) scroller.current.scrollTop = back.top;
    storeReturn = undefined;
  }, [back, scroller]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read scroll before the loader hides the page, commit it only if the app opens.
  useLayoutEffect(() => {
    if (page !== "store") return;
    return onStoreOpen((appId) => {
      const top = origin.current?.top ?? scroller.current?.scrollTop ?? 0;
      const catalog = storeCatalog(primaryEnvironment, entries);
      return () => {
        storeReturn = { appId, catalog, tab, sort, search, collection, top, seed };
      };
    });
  }, [page, primaryEnvironment, entries, tab, sort, search, collection, origin, scroller, seed]);
  // The Store browses only what Get can install. A saved website stays reachable in My Apps and search.
  const listed = (inStore ? editors : []).filter(
    (app) =>
      canGet(app) || opensWebsite(app) || (canImportEditor(app) && !library.installed[app.id]),
  );
  const savedSites = (inStore && search.trim() ? editors : []).filter(
    (app) =>
      app.id !== t3App.id &&
      !canGet(app) &&
      !opensWebsite(app) &&
      !isNativeApp(app) &&
      library.installed[app.id] &&
      canLaunch(app),
  );
  const compareApps = (a: App, b: App) =>
    (appSort === "popular" && stars(b) - stars(a)) || label(a).localeCompare(label(b));
  const available = listed.filter((app) => app.id !== t3App.id && canLaunch(app)).sort(compareApps);

  const subtitle = useWorkspaceSubtitle();
  const query = search
    .trim()
    .toLowerCase()
    .replace(/^agent native /, "agent-native ");
  function describeApp(app: App) {
    const name = label(app);
    if ("appId" in app)
      return {
        name,
        id: isWorkspaceApp(app) ? app.catalogId : undefined,
        text: [
          app.displayName,
          app.catalogId === "design" ? "design" : "",
          app.workspaceName,
          app.description,
          subtitle(app),
        ].join(" "),
      };
    const id = isLocalApp(app) ? undefined : app.id;
    const mods = (
      id && hasLocalWebListings(id)
        ? localWebModListings.filter((mod) => mod.appId === id)
        : (id && nativeExternalListing(id)?.mods) || []
    ).map((mod) => resolveMessage(mod.name));
    return {
      id,
      name,
      mods,
      text: [
        app.summary,
        app.category,
        repo(app),
        artcraftCatalog.includes(app) ? publisher : "",
        ...mods,
      ].join(" "),
    };
  }

  const installed = editors.filter((a) => library.installed[a.id]);
  const hiddenApp = (app: ShellAppEntry) => library.hidden.includes(app.profileId);
  // A workspace catalog includes every bundled and discovered app, even on first run.
  const inMyApps = (app: ShellAppEntry) =>
    !hiddenApp(app) &&
    (library.workspaceProfiles.includes(app.profileId) ||
      library.pins.includes(app.profileId) ||
      (workspacePins.length > 0 && workspacePins.includes(appPinKey(app))));
  const added = builtin.filter(inMyApps);
  const mine: App[] = [...localApps, ...installed, ...added];
  const pinned = library.pins.flatMap((id) => mine.filter((a) => key(a) === id));
  const mainApps = [...pinned, ...mine.filter((a) => !library.pins.includes(key(a)))];
  // Store > Installed also lists apps the Store does not browse and built-in apps hidden from My Apps.
  const ownedApps: App[] = [
    ...localApps,
    ...installed,
    ...owned.filter(inMyApps),
    ...owned.filter(hiddenApp),
  ];
  // Recommendations come from what the Store can install: the four first-party apps
  // (Clips, Studio, Mail and Calendar) and Store apps this device can get.
  const recommended: App[] =
    page === "home" && !query
      ? [
          ...owned.filter(
            (a) =>
              rank(a) >= 0 && isWorkspaceApp(a) && storeListed(a) && !inMyApps(a) && !hiddenApp(a),
          ),
          ...editors
            .filter(
              (app) =>
                app.id !== t3App.id &&
                canLaunch(app) &&
                !library.installed[app.id] &&
                (canGet(app) || opensWebsite(app) || canImportEditor(app)),
            )
            .sort(
              (a, b) =>
                Number(promoted.has(b.id)) - Number(promoted.has(a.id)) || stars(b) - stars(a),
            ),
        ].slice(0, 6)
      : [];
  const readyToOpen = (app: App) =>
    "appId" in app || opensWebsite(app) || hasInstalledMod(app, reviewed);
  const storeTabs: readonly (readonly [StoreTab, string])[] = [
    ["discover", gt("Discover")],
    ["apps", gt("Apps")],
    ["mods", gt("Mods")],
    ["installed", gt("Installed")],
  ];
  // A search on one tab points to matches on the other, so nothing looks missing.
  const searchApps =
    !query || (inStore && tab === "installed")
      ? []
      : rankStore(
          inStore ? [...localApps, ...builtin, ...available, ...savedSites] : mainApps,
          query,
          describeApp,
        );
  const modCount =
    inStore && query && tab !== "installed"
      ? rankStarterMods(
          storeStarterMods.filter(
            (mod) =>
              !mod.requiresCatalog ||
              (starter.resolved && starter.available?.some((id) => id === mod.id)),
          ),
          query,
          resolveMessage,
        ).length +
        rankListingMods(query, resolveMessage).length +
        editors.filter((app) => canLaunch(app) && matchesAgentMentions(app.id, query)).length +
        rankStore(
          reviewed.items.filter((item) =>
            item.appId === t3App.id ? hasT3 : available.some((app) => app.id === item.appId),
          ),
          query,
          (item) => ({
            modFor: item.appId,
            name: item.name,
            text:
              (available.find((app) => app.id === item.appId)?.name ?? t3App.name) +
              " " +
              item.description,
          }),
        ).length
      : 0;
  const lookingForApps = tab === "mods";
  const checkOther = !!(
    hasSource &&
    inStore &&
    query &&
    tab !== "installed" &&
    (lookingForApps ? !modCount : !searchApps.length)
  );
  const directory = useStoreDirectory(
    lookingForApps ? "communityList" : "modDirectory",
    checkOther,
  );
  const communityCount = !checkOther
    ? 0
    : lookingForApps
      ? rankStore(directory.data?.listings ?? [], query, (app) => ({
          name: app.name,
          text: `${app.repo} ${app.description}`,
        })).length
      : rankStore(
          (directory.data?.publicMods ?? []).filter((item) => item.repo && item.revision),
          query,
          (item) => ({
            name: item.listing.title,
            text: `${item.mod.app} ${item.listing.summary}`,
          }),
        ).length;
  const matchCount = (lookingForApps ? searchApps.length : modCount) + communityCount;
  const elsewhere =
    tab === "installed" ? null : !matchCount ? null : lookingForApps ? "apps" : "mods";
  function manageMods(appId: string) {
    origin.current = null;
    setDetail(null);
    setManageApp(appId);
    setTab("installed");
  }
  function switchResults() {
    if (!elsewhere) return;
    setMod(undefined);
    setPromo(undefined);
    setTab(elsewhere);
    setCollection(null);
    setDiscoverTop(undefined);
  }
  const crossTab = elsewhere && (
    <div className="flex justify-center py-16">
      <Button onClick={switchResults}>
        {elsewhere === "mods"
          ? gt(
              "{count, plural, one {View {count} matching mod} other {View {count} matching mods}}",
              { count: matchCount },
            )
          : gt(
              "{count, plural, one {View {count} matching app} other {View {count} matching apps}}",
              { count: matchCount },
            )}
      </Button>
    </div>
  );
  const [opening, setOpening] = useState<string[]>([]);
  const busyTile =
    busy && !detail && !inStore && !query && mainApps.some((app) => key(app) === busy);
  function open(app: App) {
    if ("appId" in app) {
      if (opening.includes(app.profileId)) return;
      setOpening((current) => [...current, app.profileId]);
      void Promise.resolve(onOpenApp(app))
        .then((opened) => {
          if (opened === true) recordLaunch(app);
        })
        .finally(() => {
          setOpening((current) => current.filter((id) => id !== app.profileId));
        });
    } else if (isLocalApp(app)) {
      void openLocalApp(app);
    } else if (library.installed[app.id]) {
      void acquire(app, "open");
    } else setDetail(app);
  }
  const describe = (app: App) =>
    "appId" in app ? subtitle(app) : isLocalApp(app) ? app.category : app.summary;
  function row(app: App, newRow: boolean) {
    const workspace = "appId" in app && isWorkspaceApp(app);
    const workspaceDetails = "appId" in app && inStore && hasWorkspaceDetail(app);
    return (
      <div
        key={key(app)}
        className={cn(
          "flex min-w-0 items-center gap-2 border-b border-border/65 py-3",
          newRow && "col-start-1",
        )}
      >
        <button
          onClick={(event) => {
            if ("appId" in app) {
              if (workspaceDetails) setDetail(app, event.currentTarget);
              else open(app);
            } else if (isLocalApp(app)) open(app);
            else setDetail(app, event.currentTarget);
          }}
          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <AppTile app={app} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2">
              <StoreTitle className="max-w-full text-balance font-semibold tracking-tight">
                {label(app)}
              </StoreTitle>
              {"appId" in app ? (
                !workspace && app.description ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {app.workspaceName}
                  </span>
                ) : null
              ) : isLocalApp(app) ? null : (
                <GitHubStars app={app} />
              )}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {"appId" in app
                ? subtitle(app, !!query)
                : isLocalApp(app)
                  ? app.category
                  : app.summary}
            </span>
          </span>
        </button>
        {"appId" in app || isLocalApp(app) ? (
          <StoreActionButton
            installed
            disabled={!("appId" in app) && !!busy}
            onClick={() => open(app)}
            aria-label={gt("Open {name}", { name: label(app) })}
          >
            <T>Open</T>
          </StoreActionButton>
        ) : (
          <AppAction app={app} reviewed={reviewed} />
        )}
      </div>
    );
  }
  function list(items: readonly App[]) {
    return (
      <div className="grid min-w-0 gap-x-7 @2xl:grid-cols-2 @6xl:grid-cols-3">
        {items.map((app, i, visible) =>
          row(app, i > 0 && isCraft(key(app)) && isCraft(key(visible[i - 1]!))),
        )}
      </div>
    );
  }
  function changeSearch(value: string) {
    setMod(undefined);
    setPromo(undefined);
    setSearch(value);
  }
  const emptySearch =
    query && (tab === "mods" || !searchApps.length) ? (
      elsewhere === "mods" ? (
        crossTab
      ) : checkOther && !directory.data && !directory.failure ? null : inStore ? (
        <div className="flex flex-col items-center px-4 py-16 text-center">
          <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-muted">
            <SearchIcon aria-hidden="true" className="size-6 text-muted-foreground" />
          </div>
          <h2 className="text-lg font-semibold tracking-tight">
            {tab === "mods" ? (
              gt("No mods found matching your search")
            ) : (
              <T>No apps found matching your search</T>
            )}
          </h2>
          {hasSource && (
            <p className="mt-1 text-sm text-muted-foreground">
              {tab === "mods"
                ? gt("You can add a mod using its GitHub URL.")
                : gt("You can add an app using its GitHub URL.")}
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => changeSearch("")}>
              {gt("Clear search")}
            </Button>
            {hasSource &&
              (tab === "mods" ? (
                looksLikeModLink(search) && (
                  <GitHubModImport
                    label={gt("Import mod from GitHub")}
                    search={search}
                    disabled={creating || !!busy}
                  />
                )
              ) : (
                <GitHubImport
                  label={gt("Import from GitHub")}
                  search={search}
                  showInstaller={setDetail}
                  disabled={creating || !!busy}
                />
              ))}
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">
          <T>No apps found.</T>
        </p>
      )
    ) : null;
  const workspace = inStore ? builtin.filter(isWorkspaceApp) : [];
  function modTarget(id: string) {
    const target =
      workspace.find((app) => app.catalogId === id) ??
      editors.find((app) => app.id === id && canLaunch(app));
    if (!target) return null;
    const bundled = "appId" in target;
    return (
      <StoreActionButton
        installed
        prominent
        disabled={bundled ? opening.includes(target.profileId) : !!busy}
        onClick={() => (bundled ? open(target) : void acquire(target, "storeOpen"))}
      >
        {gt("Open in {app}", { app: bundled ? target.displayName : target.name })}
      </StoreActionButton>
    );
  }
  const groups = inStore ? storeCollections(available, workspace) : [];
  const otherWorkspace = builtin.filter((app) => !isWorkspaceApp(app));
  const category =
    detail && !("unavailable" in detail)
      ? groups.find(({ items }) => items.includes(detail))?.title
      : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the Discover scroller when returning from a category.
  useLayoutEffect(() => {
    if (tab === "discover" && discoverTop !== undefined && scroller.current)
      scroller.current.scrollTop = discoverTop;
  }, [tab, discoverTop, scroller]);
  const selected = groups.find(({ id }) => id === collection);
  const featuredIds: readonly string[] =
    tab === "apps" ? ["calendar-2", "excalidraw"] : emptyDiscoverIds;
  const promoIds = [
    ...new Set([
      ...featuredIds,
      "mail-2",
      "calendar-2",
      "photocraft",
      "figcraft",
      "hyperframes",
      "clips",
      "design",
      ...desktopPromoIds,
    ]),
  ];
  const featuredApp = (id: string) =>
    available.find((entry) => entry.id === id) ??
    workspace.find((entry) => entry.catalogId === id && hasWorkspaceDetail(entry));
  const picks = featuredIds.flatMap((id) => {
    const app = featuredApp(id);
    return app ? [{ id, app }] : [];
  });
  const discovery = groups
    .map(({ items, ...group }) => ({
      ...group,
      items: items
        .filter(
          (app) => !picks.some((pick) => pick.app === app) || (!("appId" in app) && isHosted(app)),
        )
        .slice(0, 8),
    }))
    .filter(({ items }) => items.length > 0);
  function categorySection({ id, title: category, items }: (typeof groups)[number]) {
    const browsing = tab === "discover";
    // Two cards fit side by side. Borrow from Featured only if the category
    // needs another screenshot to scroll or a separator between Craft apps.
    const categoryItems = groups.find((group) => group.id === id)?.items ?? items;
    const candidates = items.filter(
      (app) => !("appId" in app) && !promoIds.includes(app.id) && featureImage(app.id),
    );
    const target = categoryItems.length >= 5 ? 3 : 2;
    if (promoMix(candidates, key).length < target && (target === 3 || candidates.length >= 2)) {
      for (const app of categoryItems) {
        if ("appId" in app || candidates.includes(app) || !featureImage(app.id)) continue;
        candidates.push(app);
        if (promoMix(candidates, key).length >= target) break;
      }
    }
    const highlights = promoMix(shuffle(candidates), key).slice(0, 4);
    // On Discover a card above the short list already shows its app, so the list skips it.
    const rowApps =
      browsing && highlights.length >= 2 ? items.filter((app) => !highlights.includes(app)) : items;
    const visibleRows = browsing ? rowApps.slice(0, 6) : rowApps;
    const viewAll = browsing &&
      categoryItems.length >
        visibleRows.length + (highlights.length >= 2 ? highlights.length : 0) && (
        <Button
          variant="ghost-muted"
          size="sm"
          aria-label={gt("View all {category} apps", { category })}
          onClick={() => {
            setDiscoverTop(scroller.current?.scrollTop ?? 0);
            setCollection(id);
            setTab("apps");
          }}
        >
          {gt("See all")}
          <ChevronRightIcon />
        </Button>
      );
    // Reorder only the visible picks so Discover keeps the same six listings.
    const rows = list(mixCraft(visibleRows, key));
    if (highlights.length >= 2) {
      return (
        <FeaturedRail key={id} label={category} title={category} action={viewAll} below={rows}>
          {highlights.map((app) => appPromo(app, key(app), true))}
        </FeaturedRail>
      );
    }
    return (
      <section key={id} aria-label={category} className="min-w-0">
        <Title action={viewAll}>{category}</Title>
        {rows}
      </section>
    );
  }
  function appPromo(app: App, id: string, categoryTile = false) {
    return (
      <PromoCard
        key={`app:${id}`}
        id={id}
        name={label(app)}
        pitch={pitch(featuredPitch(id)) ?? ("appId" in app ? undefined : app.summary)}
        image={featureImage(id)}
        cta={<T>View app</T>}
        ctaVisible={categoryTile || tab === "apps"}
        onSelect={(trigger) => setDetail(app, trigger)}
        action={
          !categoryTile && tab !== "apps" ? (
            "appId" in app ? (
              <StoreActionButton
                installed
                onClick={() => open(app)}
                aria-label={gt("Open {name}", { name: label(app) })}
              >
                <T>Open</T>
              </StoreActionButton>
            ) : (
              <AppAction app={app} reviewed={reviewed} />
            )
          ) : undefined
        }
      />
    );
  }
  const cards = <>{mixCraft(picks, (pick) => pick.id).map(({ app, id }) => appPromo(app, id))}</>;
  const modPromos =
    inStore && hasSource
      ? promoMix(shuffle(featuredMods(resolveMessage, reviewed.items, starter)), (mod) => mod.id)
      : [];
  const appPromos =
    !inStore || tab === "mods"
      ? []
      : promoIds.flatMap((id) => {
          const app = featuredApp(id);
          return app && (featuredIds.includes(id) || (featureImage(id) && featuredPitch(id)))
            ? [{ id, app }]
            : [];
        });
  const modApp = (appId: string) => {
    const starterApp = STARTER_MODS.find((mod) => mod.appCatalogId === appId)?.appName;
    return (
      editors.find((app) => app.id === appId)?.name ??
      (starterApp ? resolveMessage(starterApp) : undefined)
    );
  };
  const viewMod = (pick: (typeof modPromos)[number], trigger?: HTMLElement) => {
    const app = editors.find((entry) => entry.id === pick.appId);
    const available =
      storeStarterMods.some((item) => item.id === pick.listingId) ||
      (app &&
        canLaunch(app) &&
        (pick.listingId.includes(":") ||
          reviewed.items.some(
            (item) => item.appId === pick.appId && sidebarListing(item).promoId === pick.listingId,
          )));
    if (available) {
      rememberOrigin(trigger);
      setPromo(pick);
      return;
    }
    setSearch(pick.search);
    setTab("mods");
    setCollection(null);
    scroller.current?.scrollTo({ top: 0 });
  };
  function modPromo(mod: (typeof modPromos)[number]) {
    return (
      <PromoCard
        key={mod.key}
        modBadge={modAppBadge(mod.appId)}
        id={mod.id}
        name={mod.name}
        pitch={mod.pitch}
        image={mod.image}
        cta={<T>View mod</T>}
        ctaVisible
        onSelect={(trigger) => viewMod(mod, trigger)}
      />
    );
  }
  const promos =
    tab === "mods"
      ? modPromos.map(modPromo)
      : promoMix(shuffle(appPromos), (tile) => tile.id).map(({ app, id }) => appPromo(app, id));
  const splitMods = tab === "mods" && promos.length >= 6;
  const promoRail = (
    <FeaturedRail hero={tab === "discover"}>
      {splitMods ? promos.slice(0, -3) : promos}
    </FeaturedRail>
  );
  const featured =
    inStore && promos.length >= (tab === "discover" ? 1 : 2) ? (
      promoRail
    ) : picks.length ? (
      <section aria-label={gt("Featured")} className="grid gap-4 @3xl:grid-cols-2">
        {cards}
      </section>
    ) : null;
  const nativePromo =
    promo && editors.find((app) => app.id === promo.appId && app.id === "mailspring");
  const inlinePromo = tab === "mods" && promo && !nativePromo;
  const content = (
    <div
      className="flex size-full min-h-0 min-w-0 bg-background text-foreground"
      data-testid="launcher-home"
    >
      <main
        key={inStore ? tab : page}
        ref={scroller}
        tabIndex={-1}
        className="@container min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both"
      >
        <div className="group/store mx-auto flex min-h-full max-w-[1160px] flex-col gap-6 px-4 pt-5 pb-12 @xl:px-8 @3xl:px-10 @3xl:pt-7">
          {detail ? null : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className={cn("font-bold", styles.title)}>
                {inStore ? gt("Store") : gt("My Apps")}
              </h1>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
                {hasSource && page === "home" ? createButton(gt("Create new app")) : null}
                {hasSource && inStore && tab === "mods" && !query ? (
                  <GitHubModImport disabled={creating || !!busy} />
                ) : hasSource && (!inStore || (tab !== "installed" && !query)) ? (
                  <GitHubImport showInstaller={setDetail} disabled={creating || !!busy} />
                ) : null}
                {tab !== "installed" || !inStore ? (
                  <div className="w-52 max-w-full">
                    <Input
                      type="search"
                      value={search}
                      onChange={(e) => changeSearch(e.currentTarget.value)}
                      placeholder={
                        inStore && tab === "mods" ? gt("Search mods") : gt("Search apps")
                      }
                      aria-label={gt("Search")}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          )}
          {inStore && !detail ? (
            <div role="tablist" aria-label={gt("Store")} className="-mt-3 flex flex-wrap gap-1">
              {storeTabs.map(([id, name]) => (
                <Button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  size="sm-pill"
                  variant={tab === id ? "secondary" : "ghost-muted"}
                  onClick={() => {
                    setMod(undefined);
                    setPromo(undefined);
                    setManageApp(undefined);
                    setDiscoverTop(undefined);
                    setTab(id);
                    setCollection(null);
                  }}
                >
                  {name}
                </Button>
              ))}
            </div>
          ) : null}
          {inStore && !showingDetail && elsewhere && searchApps.length && modCount ? (
            <p
              role="status"
              className={cn(
                "-mt-2 flex-wrap items-center gap-x-2 text-sm text-muted-foreground",
                elsewhere === "apps"
                  ? "hidden group-has-[[data-store-filter]_article]/store:flex"
                  : "flex",
              )}
            >
              {elsewhere === "mods"
                ? gt(
                    "{count, plural, one {{count} mod also matches.} other {{count} mods also match.}}",
                    {
                      count: modCount,
                    },
                  )
                : gt(
                    "{count, plural, one {{count} app also matches.} other {{count} apps also match.}}",
                    {
                      count: searchApps.length,
                    },
                  )}
              <InlineButton onClick={switchResults}>
                {elsewhere === "mods" ? gt("View mods") : gt("View apps")}
              </InlineButton>
            </p>
          ) : null}
          <SharingWaitlist
            key={signedInEmail}
            signedInEmail={signedInEmail ?? ""}
            open={sharing}
            onOpenChange={setSharing}
          />
          {retryChat || newApp?.tag === "CreateFailed" ? (
            <p role="alert" className="text-sm text-destructive">
              {retryChat
                ? gt("Could not open the chat.")
                : gt("Could not start a new app. Try again.")}
            </p>
          ) : null}
          {localIssue && page === "home" ? (
            <p role="alert" className="text-sm text-destructive">
              {gt("Could not load local apps.")}
            </p>
          ) : null}
          {error ? (
            <div
              className={cn(noticeDock, "rounded-lg border bg-background p-3 text-destructive")}
              role="alert"
            >
              <div className="flex items-center gap-2">
                <CircleAlertIcon className="size-4 shrink-0" />
                <span className="flex-1 break-words">{errorText.summary}</span>
                {retry ? (
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={retry}>
                    {gt("Retry")}
                  </Button>
                ) : null}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("Dismiss")}
                  onClick={clearError}
                >
                  <XIcon />
                </Button>
              </div>
              <div className="mt-2 pl-6 text-muted-foreground">
                <LauncherErrorDetails
                  summary={errorText.summary}
                  detail={errorText.detail}
                  subject={preparing?.name ?? t3App.name}
                />
              </div>
            </div>
          ) : null}
          {appFlowyRequest ? (
            <div
              role="status"
              className={cn(noticeDock, "flex items-center gap-2 rounded-lg bg-muted px-4 py-2")}
            >
              <Spinner size="sm" aria-hidden />
              <GetProgressText app="appflowy" name="AppFlowy" />
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                onClick={() => void cancelAppFlowyInstall(appFlowyRequest)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          ) : working && preparing?.web ? (
            <div role="status" className={cn(noticeDock, "rounded-lg bg-muted px-4 py-2")}>
              <details>
                <summary className="flex cursor-pointer items-center gap-2">
                  <Spinner size="md" aria-hidden />
                  <GetProgressText app={preparing.id} name={preparing.name} />
                </summary>
                <p className="mt-2 text-xs text-muted-foreground">
                  {gt(
                    "Agent-Native checks the download against the pinned release before opening it.",
                  )}
                </p>
                <a
                  href={preparing.source}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs underline"
                >
                  {repo(preparing)} · {preparing.web.version}
                </a>
                <code className="block break-all text-xs">SHA-256 {preparing.web.sha256}</code>
              </details>
            </div>
          ) : working ? (
            <div
              role="status"
              className={
                busyTile
                  ? "sr-only"
                  : cn(
                      noticePosition,
                      "pointer-events-none flex items-center gap-2.5 rounded-full border bg-popover py-2.5 pr-4 pl-2.5",
                    )
              }
            >
              {!busyTile && <Spinner size="md" aria-hidden />}
              <GetProgressText app={working} name={preparing?.name ?? working} timer={!busyTile} />
            </div>
          ) : null}
          {detail && "unavailable" in detail ? (
            <>
              <StoreDetailHeader back={() => setDetail(null)} link={detailLink} />
              <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
                <AppTile app={detail.unavailable} />
                <h1 className="mt-2 max-w-full text-2xl font-bold tracking-tight">
                  <StoreTitle>{label(detail.unavailable)}</StoreTitle>
                </h1>
                <p className="text-sm text-muted-foreground">
                  {gt("This app isn’t available on this device.")}
                </p>
              </div>
            </>
          ) : detail && "appId" in detail ? (
            <WorkspaceAppDetail
              detail={detail}
              category={category}
              back={() => setDetail(null)}
              open={() => open(detail)}
              onOpenMods={inStore ? () => manageMods(detail.catalogId ?? "all") : onOpenMods}
            />
          ) : detail ? (
            <Detail
              app={detail}
              category={category}
              reviewed={reviewed}
              back={() => setDetail(null)}
            />
          ) : null}
          {promo && !inlinePromo && (
            <StoreShare
              value={{
                copy,
                mod: promo.listingId,
                modTarget,
                clearMod: () => setPromo(undefined),
                filter: undefined,
              }}
            >
              {nativePromo ? (
                <AppDetailMods app={nativePromo} reviewed={reviewed} />
              ) : (
                <BuiltInMods store query="" catalogId={promo.appId} />
              )}
            </StoreShare>
          )}
          {/* Keep the listing and sticky download notices in the same scroll boundary. */}
          <div hidden={showingDetail && !inlinePromo} className="flex flex-1 flex-col gap-6">
            {inStore && tab === "installed" ? (
              <ModCollection>
                <InstalledApps
                  apps={ownedApps}
                  loading={projects === null}
                  failed={localIssue}
                  retry={refreshLocalApps}
                  open={open}
                  describe={describe}
                />
                <InstalledMods initialApp={manageApp} />
              </ModCollection>
            ) : inStore && tab === "mods" ? (
              <StoreMods
                empty={elsewhere === "apps" ? crossTab : !modCount ? emptySearch : null}
                onManage={manageMods}
                morePromos={splitMods && !query ? promos.slice(-3) : null}
                query={query}
                header={query ? null : promos.length ? promoRail : null}
              >
                {(active) => hasSource && <CommunityMods query={query} active={active} />}
              </StoreMods>
            ) : query ? (
              <>
                {searchApps.length > 0 && list(searchApps)}
                {hasSource && inStore ? (
                  <CommunityApps
                    query={query}
                    sort={appSort}
                    empty={emptySearch}
                    actions={communityActions}
                  />
                ) : (
                  emptySearch
                )}
              </>
            ) : page === "home" ? (
              <>
                {mainApps.length ? (
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] justify-items-center gap-x-3 gap-y-6 pt-4 @xl:grid-cols-[repeat(auto-fill,minmax(126px,1fr))] @xl:gap-y-9">
                    {mainApps.map((app) => {
                      const pending =
                        "appId" in app ? opening.includes(app.profileId) : busy === app.id;
                      const removable =
                        !("appId" in app) &&
                        !isLocalApp(app) &&
                        canUninstall(app, !!library.installed[app.id]);
                      const menu = (event: ReactMouseEvent) => {
                        event.preventDefault();
                        void showAppMenu(event, gt, {
                          open: () => open(app),
                          share: () => setSharing(true),
                          uninstall: removable ? () => uninstallApp(app, gt) : undefined,
                          hide:
                            "appId" in app ? () => setAppHidden(app.profileId, true) : undefined,
                        });
                      };
                      return (
                        <div key={key(app)} className="group/app relative w-full min-w-0 max-w-36">
                          <button
                            aria-label={label(app)}
                            aria-busy={pending}
                            aria-disabled={"appId" in app ? pending : !!busy}
                            className="flex w-full min-w-0 flex-col items-center gap-3 rounded-xl py-2 -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                            onClick={() => open(app)}
                            onContextMenu={menu}
                            onKeyDown={openContextMenuFromKeyboard}
                          >
                            <span className="grid size-[72px] place-items-center transition-transform group-hover/app:scale-105 group-active/app:scale-95 motion-reduce:transition-none [&>*]:scale-150">
                              <LaunchTile app={app} pending={pending} />
                            </span>
                            <StoreTitle className="w-full text-center text-sm leading-5">
                              {"appId" in app
                                ? compactAppName(label(app), app.workspaceId)
                                : app.name}
                            </StoreTitle>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : localIssue ? null : projects === null ? (
                  <div
                    className="grid flex-1 place-items-center"
                    role="status"
                    aria-label={gt("Loading apps…")}
                  >
                    <Spinner size="md" aria-hidden />
                  </div>
                ) : (
                  <div
                    className={cn(
                      "flex flex-col items-center justify-center py-10 text-center",
                      !recommended.length && "flex-1",
                    )}
                  >
                    <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                      <LayoutGridIcon className="size-6" aria-hidden />
                    </div>
                    <h2 className="text-xl font-semibold tracking-tight">
                      {gt("Add your first app to My Apps")}
                    </h2>
                    <p className="mt-1 mb-5 text-sm text-muted-foreground">
                      {gt("Apps you add or create will appear here.")}
                    </p>
                    <Button onClick={() => selectLauncherPage("store")}>
                      {gt("Browse Store")}
                    </Button>
                  </div>
                )}
                {!(projects === null && !mainApps.length) &&
                  [
                    {
                      title: gt("Ready to open"),
                      items: recommended.filter(readyToOpen),
                    },
                    {
                      title: gt("Recommended apps"),
                      items: recommended.filter((app) => !readyToOpen(app)),
                    },
                  ].map(
                    ({ title, items }) =>
                      items.length > 0 && (
                        <section
                          key={title}
                          aria-label={title}
                          className="mt-2 border-t border-border/65 pt-6"
                        >
                          <Title>{title}</Title>
                          {list(items)}
                        </section>
                      ),
                  )}
              </>
            ) : tab === "discover" ? (
              <>
                {featured}
                <div className="space-y-8">{discovery.map(categorySection)}</div>
                <StoreListings>
                  {modPromos.length ? (
                    <FeaturedRail
                      label={gt("Popular mods")}
                      title={gt("Popular mods")}
                      action={
                        modPromos.length > 6 && (
                          <Button variant="ghost-muted" size="sm" onClick={() => setTab("mods")}>
                            {gt("View all mods")}
                            <ChevronRightIcon />
                          </Button>
                        )
                      }
                      below={
                        <div className="grid gap-x-9 @2xl:grid-cols-2">
                          {modPromos.slice(0, 6).map((mod) => (
                            <div key={mod.key} className="min-w-0 border-b border-border/65">
                              <ModListing
                                name={mod.name}
                                app={modApp(mod.appId)}
                                summary={mod.pitch}
                                icon={<ModArtwork id={mod.id} small />}
                                onSelect={() => viewMod(mod)}
                                action={
                                  <Button
                                    size="sm-pill"
                                    variant="secondary"
                                    className="min-w-14 shrink-0"
                                    aria-label={gt("View {name}", { name: mod.name })}
                                    onClick={() => viewMod(mod)}
                                  >
                                    {gt("View")}
                                  </Button>
                                }
                              />
                            </div>
                          ))}
                        </div>
                      }
                    >
                      {modPromos.map(modPromo)}
                    </FeaturedRail>
                  ) : null}
                </StoreListings>
                {hasSource ? (
                  <CommunityApps query={query} sort={appSort} actions={communityActions} />
                ) : null}
              </>
            ) : (
              <>
                {selected ? (
                  <section className="space-y-3">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setCollection(null);
                        if (discoverTop !== undefined) setTab("discover");
                      }}
                    >
                      <ChevronLeftIcon />
                      {discoverTop !== undefined ? gt("Back") : gt("All apps")}
                    </Button>
                    <Title>{selected.title}</Title>
                    {list(mixCraft(selected.items, key))}
                  </section>
                ) : (
                  <>
                    {featured}
                    {available.length || workspace.length ? (
                      <section>
                        <Title
                          action={
                            <Select
                              value={sort}
                              onValueChange={(value) => {
                                if (value === "category" || value === "popular" || value === "name")
                                  setSort(value);
                              }}
                            >
                              <SelectTrigger variant="ghost" size="sm" aria-label={gt("Sort by")}>
                                <SelectValue>
                                  {sort === "category"
                                    ? gt("Category")
                                    : sort === "popular"
                                      ? gt("GitHub stars")
                                      : gt("Name")}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                <SelectItem value="category">{gt("Category")}</SelectItem>
                                <SelectItem value="popular">{gt("GitHub stars")}</SelectItem>
                                <SelectItem value="name">
                                  <T>Name</T>
                                </SelectItem>
                              </SelectPopup>
                            </Select>
                          }
                        >
                          {gt("All apps")}
                        </Title>
                        {sort !== "category" &&
                          list([...available, ...workspace].sort(compareApps))}
                      </section>
                    ) : null}
                    {sort === "category" && groups.map(categorySection)}
                    {hasSource ? (
                      <CommunityApps query={query} sort={appSort} actions={communityActions} />
                    ) : null}
                    {otherWorkspace.length ? (
                      <section>
                        <Title>
                          <T>In your workspace</T>
                        </Title>
                        {list(otherWorkspace)}
                      </section>
                    ) : null}
                  </>
                )}
              </>
            )}
            {inStore ? (
              <footer className="mt-auto pt-10 text-center text-xs text-muted-foreground">
                <T>
                  All trademarks belong to their respective owners. Listings do not imply
                  affiliation or endorsement.
                </T>
              </footer>
            ) : null}
          </div>
        </div>
      </main>
    </div>
  );
  return (
    <StoreShare
      value={
        inStore
          ? {
              copy,
              mod: inlinePromo ? promo.listingId : mod,
              modTarget,
              clearMod: () => {
                setMod(undefined);
                setPromo(undefined);
              },
              filter: destination.filter,
            }
          : null
      }
    >
      {content}
    </StoreShare>
  );
}
