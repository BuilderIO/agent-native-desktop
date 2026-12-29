import { appTier } from "../../../../../agent-native/upstream/packages/mods/desktop/store/storeTiers";
import { canSync, following, personalAction, usePersonalLibrary } from "./personalLibrary";
import { CloudDownloadIcon } from "lucide-react";
import { StoreGet, storeGetForVisit } from "./storeGet";
import {
  appKey as key,
  appLabel as label,
  useDescribeApp,
  useWorkspaceSubtitle,
  rankListingMods,
} from "./storeCatalogSearch";
import { rankStore } from "@t3tools/shared/storeSearch";
import { StoreSectionTitle, StoreTitle } from "./StoreTitle";
import { useAppFlowyInstall, cancelAppFlowyInstall } from "./appflowyClient";
import { GetProgressText, useGetStage } from "./getProgress";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { toastManager } from "../ui/toast";
import { connectForAppPublication } from "./publicationChat";
import { trackPublishIntent } from "~/lib/publishIntent";
import { StoreActionButton } from "./StoreActionButton";
import { useRouter } from "@tanstack/react-router";
import { isAppModalPage } from "../sidebar/mainAppLocation";
import { usePendingAppInstall, viewAppInstall } from "./AppGetProgress";
import { AppGet } from "./AppGet";
import { useStoreDirectory } from "./StoreDirectory";
import { editorRecommendations } from "./EditorRecommendations";
import { RevokedMods } from "./RevokedMods";
import { CommunityMods } from "./CommunityMods";
import { GitHubGet, GitHubImport, CommunityApps } from "./CommunityApps";
import { GitHubModImport } from "./GitHubModImport";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  requestGuestFrameFocus,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  editorSourceById,
  isolatedSourceTabs,
  isSourceEditableEditor,
} from "@agent-native/shell/editorSources";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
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
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { BackgroundChat } from "./BackgroundChat";
import { openContextMenuFromKeyboard } from "~/contextMenuSource";
import { useLocalApps } from "./useLocalApps";
import { hasWorkspaceDetail, WorkspaceAppDetail } from "./WorkspaceAppDetail";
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
import { GenOfficeBuildFiles, GenOfficeUpdate } from "./GenOfficeSurface";
import { AppPreview, AppTile, modAppBadge, featureImage } from "./StoreArt";
import {
  DiscoverGrid,
  HighlightGrid,
  FeaturedRail,
  PromoCard,
  usePromoShuffle,
} from "./FeaturedRail";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { sidebarListing } from "./SidebarModCard";
import { featuredMods, inlineModIds } from "./storeModPromos";
import { ModListing } from "./ModListing";
import { ModArtwork, modVideo } from "./ModArtwork";
import { splitHighlights } from "./storeMix";
import type { StoreTab } from "@t3tools/contracts/telemetry";
import { trackStoreAppView, useStoreBrowsingAnalytics } from "./storeAnalytics";
import { storeCollections, storeId } from "./storeCollections";
import { compactAppName } from "@agent-native/shell/appNames";
import { StoreAppPromo, StoreAppRow, AppShowcase } from "./StorePreview";
import { editorTagline, desktopPromoIds, featuredPitch, featuredStoreApps } from "./storeFeatured";
import { appLink, collectionLink, storeDestination } from "./storeLinks";
import { StoreShare, StoreDetailHeader, useStoreCopy, visibleStoreMod } from "./StoreShare";
import { officialAppInstallItem, StoreInstallCount } from "./StoreInstallCount";
import { RelatedApps } from "./RelatedApps";
import { AppDetailTabs } from "./AppDetailTabs";
import { useReviewedMods, type ReviewedMods } from "./useReviewedMods";
import { EditorPackageDetails } from "./EditorPackageDetails";
import { AppDetailMods } from "./AppDetailMods";
import { SourceUpdate } from "./SourceUpdate";
import {
  BuiltInMods,
  rankStarterMods,
  StoreListings,
  StoreMods,
  type ModListPosition,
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
  isWorkspaceApp,
  isLauncherApp,
  canImportEditor,
  canLaunch,
  usesLocalWeb,
  canOpenSourceEdition,
  clearError,
  clearRequestedDetail,
  requestStoreDetail,
  selectLauncherPage,
  editors,
  canPublishApp,
  isLocalApp,
  isAppTab,
  type LocalApp,
  isNativeApp,
  openLocalApp,
  createNewApp,
  localPackage,
  packageTab,
  packageHistory,
  requestPackageChange,
  confirmPackageRestore,
  preferences,
  recordLaunch,
  isLocalBuild,
  t3App,
  togglePin,
  useLibrary,
} from "./library";

import { WorkspaceGet } from "./WorkspaceGet";
import { useSourceChat } from "./useSourceChat";
import { hasSource, hasT3, source } from "./sourceClient";
import { useLiveStoreMods } from "./useLiveStoreMods";
import { isExternalNativeApp, nativeExternalListing } from "./nativeExternalClient";

type Props = {
  readonly initialPage?: import("./library").LauncherPage;
  readonly entries: readonly ShellAppEntry[];
  readonly onOpenApp: (app: ShellAppEntry) => void | Promise<boolean | void>;
  readonly onOpenMods: () => void;
};
type App = ArtcraftApp | ShellAppEntry;
type StoreSort = "category" | "popular" | "name";
type RelatedOrigin = { id: string; top: number; target: string };
type ModPromo = { appId: string; listingId: string };
type StorePosition = {
  returnTo:
    | { appId: string }
    | {
        visit: number;
        page: import("./library").LauncherPage;
        href: string;
        detailId: string | undefined;
        modId: string | undefined;
        promo: ModPromo | undefined;
        listingTop: number | undefined;
        related: RelatedOrigin[];
        mods: ModListPosition | undefined;
      };
  seed: number | undefined;
  catalog: string;
  tab: StoreTab;
  sort: StoreSort;
  search: string;
  collection: string | null;
  top: number;
};
// Restore only the browse position. The install session owns any pending Get.
let storeReturn: StorePosition | undefined;
function storeCatalog(environment: string | null, entries: Props["entries"]) {
  return JSON.stringify([
    environment,
    // A late local workspace or a change in pin order must not remount the Store.
    entries
      .filter((entry) => isWorkspaceApp(entry) && firstPartyStoreApps.has(entry.catalogId ?? ""))
      .map(({ profileId, catalogId }) => JSON.stringify([profileId, catalogId]))
      .sort(),
  ]);
}
const stars = (app: App) => starCount("appId" in app ? undefined : app) ?? -1;

// Notices float over the page. In the flow they push the listing down and scroll anchoring then moves the viewport.
// Store notices stay below the extension sheet, which shows its own progress and Open action.
const noticePosition = "fixed right-4 bottom-4 z-40 text-sm shadow-lg/5";
const noticeDock = cn(noticePosition, "w-[min(28rem,calc(100%-2rem))]");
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
    : canGet(app) || canImportEditor(app);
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
  const open = !!library.installed[app.id] || (!canGet(app) && hasInstalledMod(app, reviewed));
  if (!hasAction(app, open, reviewed)) return null;
  if (!open && canImportEditor(app)) return <GitHubGet repo={repo(app)} name={app.name} />;
  const action = open ? gt`Open` : gt`Get`;
  return (
    <AppGet
      app={app}
      installed={open}
      actionLabel={action}
      busyAppId={busy}
      prominent={prominent}
    />
  );
}
function PackageRestore({ app }: { app: ArtcraftApp }) {
  const gt = useGT();
  const router = useRouter();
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
        {gt`Retry version history`}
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
                ? gt`Package ${{ version: history.version }} and custom build ${{ sourceVersion: history.sourceVersion }} differ. Use Check now to reactivate your custom build or review your edits in Mods.`
                : gt`Package ${{ version: history.version }} and custom build ${{ sourceVersion: history.sourceVersion }} differ. Your custom build is inactive. Open Mods to review your edits.`}
            </p>
          ) : null}
          {history.rollbackBlockedReason ? <p>{history.rollbackBlockedReason}</p> : null}
        </div>
      </div>
    );
  }
  const previous = history?.previousVersion;
  if (!previous) return null;
  const sameVersion = previous === history.version;
  if (running)
    return (
      <span className="text-xs text-muted-foreground">
        {sameVersion
          ? gt`Close ${{ name: app.name }} to restore the previous version.`
          : gt`Close ${{ name: app.name }} to restore ${{ version: previous }}.`}
      </span>
    );
  async function confirm(version: string) {
    if (await confirmPackageRestore(app, version, history?.sourceVersion, sameVersion)) {
      await requestPackageChange(
        app,
        {
          version,
          sha256: history?.previousSha256,
          sourceVersion: history?.sourceVersion,
        },
        undefined,
        router,
      );
      setHistory(undefined);
    }
  }
  return (
    <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void confirm(previous)}>
      {sameVersion ? gt`Restore previous version` : gt`Restore ${{ version: previous }}`}
    </Button>
  );
}

type Schedule = "weekly" | "daily" | "manual";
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
  const router = useRouter();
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
    const workspaceEntry = "appId" in app ? app : undefined;
    const pkg = "appId" in app ? undefined : app;
    const isT3 = pkg?.id === t3App.id;
    const saved = pkg && library.installed[pkg.id];
    const updatable = pkg && saved && (isT3 ? hasT3 : !!localPackage(pkg)) ? pkg : undefined;
    const updates = !!updatable;
    const schedule = isT3 ? (upstream.schedule ?? "weekly") : saved?.schedule;
    const checkedAt = isT3 ? upstream.checkedAt : saved?.checkedAt;
    const running = pkg && packageTab(tabs, pkg.id);
    const status = !updates
      ? describe(app)
      : isT3 && issue
        ? issue
        : isT3 && upstream.available
          ? gt`Upstream ${{ version: upstream.available }} awaits review.`
          : busy === pkg?.id || (isT3 && checking)
            ? gt`Checking…`
            : !checkedAt
              ? gt`No check yet`
              : running && running.version !== saved?.version
                ? gt`Reopen to finish updating`
                : gt`Last checked ${{ time: new Date(checkedAt).toLocaleString() }}`;
    const removable =
      workspaceEntry ?? (pkg && !isLocalApp(pkg) && canUninstall(pkg, !!saved) ? pkg : undefined);
    const menu = (
      <>
        {updatable ? (
          <>
            <MenuItem
              disabled={!!busy || checking || (!!running && !isT3)}
              onClick={() =>
                isT3
                  ? void check("now")
                  : void requestPackageChange(updatable, undefined, undefined, router)
              }
            >
              <RefreshCwIcon />
              {running && !isT3 ? gt`Close the app before checking for updates.` : gt`Check now`}
            </MenuItem>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{gt`Check for ${{ name }} updates`}</MenuGroupLabel>
              <MenuRadioGroup
                value={schedule}
                onValueChange={(value: string) => {
                  if (value !== "weekly" && value !== "daily" && value !== "manual") return;
                  if (isT3) void check(value);
                  else preferences(updatable.id, { schedule: value });
                }}
              >
                <MenuRadioItem value="weekly" disabled={isT3 && checking}>
                  {gt`Weekly`}
                </MenuRadioItem>
                <MenuRadioItem value="daily" disabled={isT3 && checking}>
                  {gt`Daily`}
                </MenuRadioItem>
                <MenuRadioItem value="manual" disabled={isT3 && checking}>
                  {gt`Manually`}
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
          </>
        ) : null}
        {removable ? (
          <>
            {updates ? <MenuSeparator /> : null}
            <MenuItem
              variant="destructive"
              disabled={!!busy}
              onClick={() => void uninstallApp(removable)}
            >
              <Trash2Icon />
              {gt`Uninstall`}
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
            <p className="truncate text-xs text-muted-foreground">{status}</p>
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {updatable && !isT3 && <BackgroundChat appId={updatable.id} action="update" />}
            {updatable && !isT3 && <BackgroundChat appId={updatable.id} action="restore" />}
            {updates || removable ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="store-pill"
                      variant="store-open"
                      data-store-action="open"
                      aria-label={gt`Manage ${{ name }}`}
                    />
                  }
                >
                  {gt`Manage`}
                </MenuTrigger>
                <MenuPopup align="end" width="content">
                  {menu}
                </MenuPopup>
              </Menu>
            ) : null}
            <StoreActionButton
              installed
              disabled={!workspaceEntry && !!busy}
              onClick={() => open(app)}
              aria-label={gt`Open ${{ name }}`}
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
    <section className="space-y-4" aria-label={gt`Apps`}>
      {failed ? (
        <Alert variant="error">
          <AlertDescription>{gt`Could not load local apps.`}</AlertDescription>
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
          aria-label={gt`Loading apps…`}
          className="rounded-xl border p-6 text-sm text-muted-foreground"
        >
          {gt`Loading apps…`}
        </p>
      ) : (
        <p className="rounded-xl border p-6 text-sm text-muted-foreground">
          {gt`Apps you add or create will appear here.`}
        </p>
      )}
    </section>
  );
}
function Detail({
  app,
  related,
  back,
  reviewed,
  category,
}: {
  readonly category: string | undefined;
  readonly related: ReactNode;
  readonly app: ArtcraftApp;
  readonly back: () => void;
  readonly reviewed: ReviewedMods;
}) {
  const { busy, getting, library, tabs, installFailures, errorAppId } = useLibrary();
  const detailFailure =
    !library.installed[app.id] && errorAppId !== app.id ? installFailures.get(app.id) : undefined;
  const gt = useGT();
  const resolveMessage = useMessages();
  const tagline = desktopPromoIds.includes(app.id) ? featuredPitch(app.id) : undefined;
  const installed = library.installed[app.id];
  const [customizeSlot, setCustomizeSlot] = useState<HTMLSpanElement | null>(null);
  const pinned = library.pins.includes(app.id);
  const sourceApp = app.id === t3App.id;
  const nativeApp = isNativeApp(app);
  const eligible = canLaunch(app) && (sourceApp || (hasSource && isSourceEditableEditor(app.id)));
  const edition = hostedEdition(app, tabs);
  const editionLabel =
    !installed && canImportEditor(app)
      ? gt`Import from GitHub`
      : edition === "local"
        ? gt`Local app`
        : edition === "unknown"
          ? gt`Website or local app`
          : gt`Hosted app`;
  return (
    <div role="region" aria-label={app.name} className="@container space-y-5">
      <StoreDetailHeader back={back} link={appLink(app.id)} />
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 @md:flex">
        <div
          data-store-morph="icon"
          className="shrink-0 [&>*]:size-20 [&>span]:rounded-2xl @lg:[&>*]:size-24"
        >
          <AppTile app={app} />
        </div>
        <div className="min-w-0 flex-1 @max-md:contents">
          <div className="min-w-0 wrap-anywhere">
            <h1 data-store-morph="title" className="w-fit text-2xl font-bold tracking-tight">
              <StoreTitle>{app.name}</StoreTitle>
            </h1>
            <p data-store-morph="tagline" className="w-fit text-sm text-muted-foreground">
              {tagline ? resolveMessage(tagline) : editorTagline(app, resolveMessage)}
            </p>
          </div>
          {hasAction(app, !!installed, reviewed) ? (
            <div className="flex flex-wrap items-center gap-2 @md:mt-3">
              <AppAction app={app} reviewed={reviewed} prominent />
              {installed && nativeExternalListing(app.id) ? <span ref={setCustomizeSlot} /> : null}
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
      {app.id === "genoffice" && !installed && canLaunch(app) ? (
        <GenOfficeBuildFiles busy={!!busy || getting.includes(app.id)} />
      ) : null}
      {app.id === "genoffice" && installed ? <GenOfficeUpdate /> : null}
      {detailFailure ? (
        <p role="status" className="text-sm text-foreground">
          {detailFailure.message}
        </p>
      ) : null}
      <StoreCapability app={app} importing={!installed && canImportEditor(app)} />
      <AppDetailTabs
        name={app.name}
        mods={
          <AppDetailMods
            app={app}
            reviewed={eligible ? reviewed : undefined}
            customizeSlot={customizeSlot}
          />
        }
      >
        <div className="flex flex-wrap items-center justify-around gap-3 border-y py-4 text-xs text-muted-foreground">
          <GitHubStars app={app} />
          <StoreInstallCount kind="app" item={officialAppInstallItem(app.id)} />
          <span>
            {category && category !== app.category ? `${category} · ${app.category}` : app.category}
          </span>
          <span>
            {sourceApp
              ? canLaunch(app)
                ? gt`Local app`
                : gt`Requires Agent-Native on an Apple silicon Mac`
              : app.id === "plannotator"
                ? canLaunch(app)
                  ? gt`50 MB download`
                  : gt`Requires Agent-Native on an Apple silicon Mac`
                : app.id === "opencode"
                  ? canLaunch(app)
                    ? gt`118 MB download`
                    : gt`Requires Agent-Native on an Apple silicon Mac`
                  : app.id === "code-server"
                    ? canLaunch(app)
                      ? gt`213 MB download`
                      : gt`Requires Agent-Native on an Apple silicon Mac`
                    : usesLocalWeb(app.id) || isDeveloperToolApp(app.id)
                      ? canLaunch(app)
                        ? gt`Local app`
                        : gt`Requires Agent-Native on an Apple silicon Mac`
                      : app.id === "hyperframes"
                        ? canLaunch(app)
                          ? gt`One local project · No thumbnails`
                          : gt`Requires Agent-Native on an Apple silicon Mac`
                        : app.id === "appflowy" ||
                            app.id === "genoffice" ||
                            (nativeApp && app.id === "mailcraft")
                          ? canLaunch(app)
                            ? gt`Built on this device · ${{ version: editorSourceById(app.id)?.version ?? "0.15.3" }}`
                            : gt`Requires Agent-Native on an Apple silicon Mac`
                          : nativeApp
                            ? canLaunch(app)
                              ? gt`Native desktop app · ${{
                                  version:
                                    installed?.version ??
                                    nativeExternalListing(app.id)?.version ??
                                    (app.id === "mailspring"
                                      ? "1.26.2"
                                      : app.id === "dbeaver"
                                        ? "26.3.0"
                                        : "5.3.1"),
                                }}`
                              : gt`Requires Agent-Native on an Apple silicon Mac`
                            : localPackage(app)
                              ? gt`Desktop download · ${{ version: installed?.version ?? app.web!.version }}`
                              : isolatedSourceTabs.has(app.id)
                                ? gt`Local app`
                                : isLocalBuild(app) || (!app.url && canOpenSourceEdition(app))
                                  ? gt`Built on this device`
                                  : app.url
                                    ? editionLabel
                                    : app.web
                                      ? gt`Requires Agent-Native desktop`
                                      : gt`Source only`}
          </span>
        </div>
        {localPackage(app) && <EditorPackageDetails app={app} reviewed={reviewed} />}
        <AppPreview app={app} />
        <ProjectLinks app={app} />
        {canUninstall(app, !!installed) ? (
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={!!busy}
            onClick={() => void uninstallApp(app)}
          >
            <T>Uninstall</T>
          </Button>
        ) : null}
        {related}
      </AppDetailTabs>
    </div>
  );
}

const preferredHighlights = new Set(["zen", "zed"]);

function categoryHighlights(
  groups: ReturnType<typeof storeCollections>,
  picks: readonly App[],
  shuffle: ReturnType<typeof usePromoShuffle>["shuffle"],
) {
  const categories = [];
  const priority = (app: App) => {
    const id = storeId(app) ?? "";
    if (preferredHighlights.has(id)) return 2;
    return appTier(id) < 3 ? 1 : 0;
  };
  for (const group of groups) {
    const { highlights, rows } = splitHighlights(
      shuffle(group.items).toSorted((a, b) => priority(b) - priority(a)),
      (app) => storeId(app) ?? "",
      (app) => {
        const id = storeId(app);
        return !!id && !("appId" in app) && !picks.includes(app) && !!featureImage(id);
      },
    );
    categories.push({ id: group.id, title: group.title, highlights, rows });
  }
  return categories;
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

  const {
    library,
    busy,
    getting,
    cancelEditorGet,
    installFailures,
    choosing,
    error,
    errorAppId,
    active,
    retry,
    fixWithAI,
    requestedDetail,
    newApp,
  } = useLibrary();
  // Waiting on the user's choice is not work: no spinner or timer until setup actually runs.
  const latestGet = getting.filter((id) => id !== choosing).at(-1);
  const agentGet = usePendingAppInstall(latestGet, true);
  const stage = useGetStage(latestGet ?? "");
  // A Get already has a progress control in its slot and a chat in Recent.
  // Keep notices for approval prompts and work with no agent conversation.
  const working =
    (agentGet && stage?.stage !== "approval" ? undefined : latestGet) ??
    (busy === choosing ? null : busy);
  const appFlowyRequest = useAppFlowyInstall();
  const { projects, refreshLocalApps, localIssue } = useLocalApps(active);
  const localApps = projects ?? [];
  const openingChat = newApp?.tag === "Opening";
  const creating = newApp?.tag === "Creating" || newApp?.tag === "Created" || openingChat;
  const retryChat = newApp?.tag === "OpenFailed";
  const chat = useSourceChat();
  const primaryEnvironment = usePrimaryEnvironmentId();
  const createButton = (label: string) => (
    <Button variant="outline" disabled={creating || !!busy} onClick={() => void createNewApp(chat)}>
      {retryChat ? null : <PlusIcon />}
      {retryChat ? gt`Retry` : openingChat ? gt`Opening chat…` : creating ? gt`Creating…` : label}
    </Button>
  );
  const communityActions = hasSource ? (
    <div className="flex flex-wrap gap-2">
      <GitHubImport
        label={gt`Import repo`}
        showInstaller={setDetail}
        disabled={creating || !!busy}
      />
      {createButton(gt`Create app`)}
    </div>
  ) : null;
  const preparing = [...editors, ...localApps].find((app) => app.id === working);
  const progressApp = appFlowyRequest ? { id: "appflowy", name: "AppFlowy" } : preparing;
  const cancelGet = appFlowyRequest
    ? () => void cancelAppFlowyInstall(appFlowyRequest)
    : working
      ? cancelEditorGet.get(working)
      : undefined;
  const errorText = splitLauncherError(error ?? "");
  const { page: chosenPage, visit } = useLibrary();
  const page = initialPage ?? chosenPage;
  const inStore = page !== "home";
  useLiveStoreMods(inStore);
  const storeListed = (app: ShellAppEntry) =>
    !isWorkspaceApp(app) || firstPartyStoreApps.has(app.catalogId ?? "");
  const owned = entries.filter(isLauncherApp);
  const workspaceListings = owned.filter(storeListed);
  const [get] = useState(() => storeGetForVisit(requestedDetail));
  const [destination] = useState(() => storeDestination(requestedDetail));
  const [manageApp, setManageApp] = useState<string>();
  const [discoverReturn, setDiscoverReturn] = useState<{ top: number; left: number; id: string }>();
  const appsAnchor = useRef<HTMLElement>(null);
  const seeAll = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const catalogKey = storeCatalog(primaryEnvironment, entries);
  const [back] = useState(() => {
    if (requestedDetail || storeReturn?.catalog !== catalogKey) return;
    const target = storeReturn.returnTo;
    if ("appId" in target)
      return page === "store" && library.installed[target.appId] ? storeReturn : undefined;
    if (
      target.visit === visit &&
      target.page === page &&
      target.href === router.state.location.href
    )
      return storeReturn;
  });
  const modalReturn = back && "visit" in back.returnTo ? back.returnTo : undefined;
  const [mod, setMod] = useState(destination.modId ?? modalReturn?.modId);
  const [promo, setPromo] = useState(modalReturn?.promo);
  const [missing, setMissing] = useState(destination.missing);
  const [tab, setTab] = useState<StoreTab>(
    destination.tab ??
      back?.tab ??
      (page === "mods" ? "mods" : page === "updates" ? "installed" : "discover"),
  );
  const [selection, setSelection] = useState<App | { id: string; unavailable: App } | null>(() => {
    const id = destination.appId ?? modalReturn?.detailId;
    if (!id) return null;
    const editor = editors.find((app) => app.id === id);
    if (
      editor &&
      (typeof requestedDetail === "string" ||
        (canLaunch(editor) && (canGet(editor) || canImportEditor(editor) || library.installed[id])))
    ) {
      return editor;
    }
    const entry = workspaceListings.find((app) => app.catalogId === id && hasWorkspaceDetail(app));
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
  const [arrival] = useState(() => {
    if (!requestedDetail || !selection) return null;
    const app = "unavailable" in selection ? selection.unavailable : selection;
    // Featured apps in New chat and app chips in a message ask by ID. Links carry a tab.
    const source = typeof requestedDetail === "string" ? ("chat" as const) : ("link" as const);
    return { id: storeId(app), source };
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
  const related = useRef<RelatedOrigin[]>(modalReturn?.related ?? []);
  const returning = useRef<RelatedOrigin | undefined>(undefined);
  function showRelated(from: ArtcraftApp, to: ArtcraftApp) {
    trackStoreAppView(to.id, "related");
    related.current.push({ id: from.id, target: to.id, top: scroller.current?.scrollTop ?? 0 });
    setMod(undefined);
    setSelection(to);
  }
  function backFromApp() {
    const previous = related.current.pop();
    const app = previous && editors.find((item) => item.id === previous.id);
    if (!app) return setDetail(null);
    returning.current = previous;
    setMod(undefined);
    setSelection(app);
  }
  function setDetail(app: App | null, trigger?: HTMLElement) {
    related.current = [];
    if (app) rememberOrigin(trigger);
    setMissing(undefined);
    setMod(undefined);
    setPromo(undefined);
    setSelection(app);
  }
  function viewApp(app: App, trigger?: HTMLElement, promo?: "featured" | "highlight") {
    trackStoreAppView(storeId(app), query ? "search" : inStore ? (promo ?? "list") : "my_apps");
    setDetail(app, trigger);
  }
  const detail =
    selection && "appId" in selection
      ? workspaceListings.find(
          (entry) => entry.profileId === selection.profileId && hasWorkspaceDetail(entry),
        )
      : selection;
  const activeDetail = detail
    ? "appId" in detail
      ? detail.profileId
      : detail.id
    : promo?.listingId;
  const showingDetail = !!activeDetail;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore DOM focus and scroll before the browser paints the destination.
  useLayoutEffect(() => {
    const main = scroller.current;
    const saved = origin.current;
    if (!main) return;
    if (activeDetail) {
      if (!saved && !returning.current && !related.current.length) return;
      const previous = returning.current;
      returning.current = undefined;
      main.scrollTop = previous?.top ?? 0;
      const trigger =
        previous &&
        main.querySelector<HTMLElement>(`[data-related-app="${previous.target}"] button`);
      (trigger ?? main).focus({ preventScroll: true });
    } else if (saved) {
      main.scrollTop = saved.top;
      const trigger = saved.trigger;
      (trigger && main.contains(trigger) ? trigger : main).focus({ preventScroll: true });
      origin.current = null;
    }
  }, [activeDetail, returning, related, origin, scroller]);
  const reviewed = useReviewedMods(
    hasSource && (page === "store" || page === "mods" || (!!detail && !("appId" in detail))),
  );
  const starter = useStarterModInstaller();
  const modUnlisted =
    tab === "mods" &&
    !!mod &&
    !reviewed.loading &&
    !reviewed.error &&
    (starter.resolved || !starter.ready || !!starter.error);
  const { seed, shuffle } = usePromoShuffle(back?.seed);
  const [search, setSearch] = useState(destination.query ?? back?.search ?? "");
  const [sort, setSort] = useState<StoreSort>(back?.sort ?? "category");
  const appSort = sort === "category" ? "popular" : sort;
  const [collection, setCollection] = useState<string | null>(
    destination.collection ?? back?.collection ?? null,
  );
  const connecting = useRef(false);
  async function publishApp(app: LocalApp, entry: "my_apps_menu" | "my_apps_detail") {
    if (connecting.current || busy || !canPublishApp(app)) return;
    trackPublishIntent("app", entry);
    connecting.current = true;
    const origin = scroller.current;
    try {
      if (
        await connectForAppPublication(() => !!origin?.isConnected && scroller.current === origin)
      )
        await openLocalApp(app, true);
    } catch {
      toastManager.add({ type: "error", title: gt`Could not open the app workspace.` });
    }
    connecting.current = false;
  }
  const detailId = detail ? ("appId" in detail ? detail.catalogId : detail.id) : undefined;
  const detailLink = appLink(detailId);
  const copy = useStoreCopy(
    scroller,
    inStore && !active ? tab : null,
    detail ? (detailLink ?? collectionLink("apps", "", null)) : undefined,
    search,
    collection,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the page and its Back destination before paint.
  useLayoutEffect(() => {
    if (back && scroller.current) scroller.current.scrollTop = back.top;
    if (modalReturn?.listingTop !== undefined)
      origin.current = { top: modalReturn.listingTop, trigger: null };
    // Leaving /#store can briefly mount My Apps behind Settings. It isn't the return visit.
    if (!router || !isAppModalPage(router.state.location.pathname)) storeReturn = undefined;
  }, [back, modalReturn, scroller, origin, router]);
  const listing = { catalog: catalogKey, tab, sort, search, collection, seed };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Modal routes unmount the launcher. Capture the visible page before leaving it.
  useLayoutEffect(() => {
    // A Settings redirect still reports the original Store as its source. Never
    // let the temporary home mounted behind the modal overwrite that snapshot.
    if (!router || isAppModalPage(router.state.location.pathname)) return;
    return router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
      if (
        !fromLocation ||
        !isAppModalPage(toLocation.pathname) ||
        isAppModalPage(fromLocation.pathname)
      )
        return;
      const mods =
        listing.tab === "mods"
          ? scroller.current?.querySelector<HTMLElement>("[data-store-filter]")
          : null;
      storeReturn = {
        ...listing,
        top: scroller.current?.scrollTop ?? 0,
        returnTo: {
          visit,
          page,
          href: fromLocation.href,
          detailId,
          modId:
            !promo && scroller.current
              ? visibleStoreMod(scroller.current)?.dataset.storeMod
              : undefined,
          promo,
          listingTop: origin.current?.top,
          related: [...related.current],
          mods: mods?.dataset.storeFilter
            ? { filter: mods.dataset.storeFilter, height: mods.getBoundingClientRect().height }
            : undefined,
        },
      };
    });
  }, [router, page, visit, detailId, promo, listing, origin, scroller, related]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read scroll before the loader hides the page, commit it only if the app opens.
  useLayoutEffect(() => {
    if (page !== "store") return;
    return onStoreOpen((appId) => {
      const top = origin.current?.top ?? scroller.current?.scrollTop ?? 0;
      return () => {
        storeReturn = { ...listing, top, returnTo: { appId } };
      };
    });
  }, [page, listing, origin, scroller]);
  // The Store browses only what Get can install. A saved website stays reachable in My Apps and search.
  const listed = editors.filter(
    (app) => canGet(app) || (canImportEditor(app) && !library.installed[app.id]),
  );
  const savedSites = (inStore && search.trim() ? editors : []).filter(
    (app) =>
      app.id !== t3App.id &&
      !canGet(app) &&
      !isNativeApp(app) &&
      library.installed[app.id] &&
      canLaunch(app),
  );
  const compareApps = (a: App, b: App) =>
    (appSort === "popular" && stars(b) - stars(a)) || label(a).localeCompare(label(b));
  const available = listed.filter(canLaunch).sort(compareApps);

  const subtitle = useWorkspaceSubtitle();
  const query = search
    .trim()
    .toLowerCase()
    .replace(/^agent native /, "agent-native ");
  const describeApp = useDescribeApp();
  const personal = usePersonalLibrary();
  const savedApps = personal.library?.items ?? [];
  const cloudApps = editors.filter(
    (a) => !library.installed[a.id] && canSync(a) && savedApps.some((item) => item.app === a.id),
  );
  const installed = editors.filter((a) => library.installed[a.id]);
  const inMyApps = (app: ShellAppEntry) => library.installedProfiles.includes(app.profileId);
  // Only surface existing installs when entering My Apps. Clicking a recommendation
  // must keep its progress in that same row.
  const [onArrival] = useState(() => new Set(getting));
  const installing = (app: App) => {
    const id = storeId(app);
    return id && onArrival.has(id) && getting.includes(id) && cancelEditorGet.has(id)
      ? id
      : undefined;
  };
  const mine: App[] = [...localApps, ...installed, ...cloudApps, ...owned.filter(inMyApps)];
  const pinned = library.pins.flatMap((id) => mine.filter((a) => key(a) === id));
  const mainApps = [...pinned, ...mine.filter((a) => !library.pins.includes(key(a)))];
  if (!inStore && !query) {
    for (const app of [...available, ...workspaceListings]) {
      if (installing(app) && !mainApps.includes(app)) mainApps.push(app);
    }
  }
  const { hero: picks, recommendations } = featuredStoreApps(
    page === "home" && !query
      ? available.filter(
          (app) => !library.installed[app.id] && !cloudApps.includes(app) && !installing(app),
        )
      : available,
    seed,
  );
  const recommended = page === "home" && !query ? recommendations : [];
  const appsDirectory = useStoreDirectory(
    "communityList",
    hasSource && inStore && tab !== "installed",
  );
  const community = inStore && tab === "community";
  const storeTabs: readonly (readonly [StoreTab, string])[] = [
    ["discover", gt`Discover`],
    ["apps", gt`Apps`],
    ["mods", gt`Mods`],
    ...(community || appsDirectory.data?.listings?.length
      ? [["community", gt`Community`] as const]
      : []),
    ["installed", gt`Installed`],
  ];
  const discoverSearch = inStore && (tab === "discover" || community) && !!query;
  const filteredSearch = inStore && (tab === "apps" || tab === "mods") && !!query;
  const searchApps =
    !query || community || (inStore && tab === "installed")
      ? []
      : rankStore(
          inStore ? [...localApps, ...workspaceListings, ...available, ...savedSites] : mainApps,
          query,
          describeApp,
        );
  useStoreBrowsingAnalytics({
    tab: inStore ? tab : undefined,
    query,
    foundApps: searchApps.length > 0,
    arrival,
  });
  const suggestions =
    !inStore && query
      ? rankStore<App>(
          [
            ...workspaceListings.filter((app) => !inMyApps(app)),
            ...available.filter((app) => !library.installed[app.id]),
          ],
          query,
          describeApp,
        )
      : [];
  const modCount = filteredSearch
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
      editors.flatMap((app) =>
        canLaunch(app) ? editorRecommendations(app.id, query, resolveMessage) : [],
      ).length +
      rankStore(
        reviewed.items.filter((item) => available.some((app) => app.id === item.appId)),
        query,
        (item) => ({
          modFor: item.appId,
          name: item.name,
          text: available.find((app) => app.id === item.appId)?.name + " " + item.description,
        }),
      ).length
    : 0;
  const lookingForApps = tab === "mods";
  const checkOther = !!(
    hasSource &&
    filteredSearch &&
    (lookingForApps ? !modCount : !searchApps.length)
  );
  const modDirectory = useStoreDirectory("modDirectory", checkOther && !lookingForApps);
  const directory = lookingForApps ? appsDirectory : modDirectory;
  const communityCount = !checkOther
    ? 0
    : lookingForApps
      ? rankStore(directory.data?.listings ?? [], query, (app) => ({
          name: app.name,
          text: `${app.repo} ${app.description}`,
        })).length
      : rankStore(
          [...(directory.data?.publicMods ?? []), ...(directory.data?.linkedMods ?? [])].filter(
            (item) => item.repo && item.revision,
          ),
          query,
          (item) => ({
            name: item.listing.title,
            text: `${item.mod.app} ${item.listing.summary} ${item.repo}`,
          }),
        ).length;
  const matchCount = (lookingForApps ? searchApps.length : modCount) + communityCount;
  const elsewhere = !filteredSearch || !matchCount ? null : lookingForApps ? "apps" : "mods";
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
    setDiscoverReturn(undefined);
  }
  const crossTab = elsewhere && (
    <div className="flex justify-center py-16">
      <Button onClick={switchResults}>
        {elsewhere === "mods"
          ? gt`${plural({ count: matchCount }, { one: part`View ${{ count: matchCount }} matching mod`, other: part`View ${{ count: matchCount }} matching mods` })}`
          : gt`${plural({ count: matchCount }, { one: part`View ${{ count: matchCount }} matching app`, other: part`View ${{ count: matchCount }} matching apps` })}`}
      </Button>
    </div>
  );
  const [opening, setOpening] = useState<string[]>([]);
  const busyTile =
    busy && !detail && !inStore && !query && mainApps.some((app) => key(app) === busy);
  function open(app: App) {
    if (
      !("appId" in app) &&
      !isLocalApp(app) &&
      cloudApps.includes(app) &&
      !getting.includes(app.id)
    ) {
      void personalAction(app, "restore");
      return;
    }
    const pending = !inStore && installing(app);
    if (pending) return viewAppInstall(router, pending);
    if ("appId" in app) {
      if (opening.includes(app.profileId)) return;
      setOpening((current) => [...current, app.profileId]);
      return Promise.resolve(onOpenApp(app))
        .then((opened) => {
          if (opened === true) recordLaunch(app);
          return opened;
        })
        .finally(() => {
          setOpening((current) => current.filter((id) => id !== app.profileId));
        });
    } else if (isLocalApp(app)) {
      requestGuestFrameFocus(app.id);
      void openLocalApp(app);
    } else if (library.installed[app.id]) {
      requestGuestFrameFocus(app.id);
      void acquire(app, isAppTab(app.id) || isExternalNativeApp(app) ? "storeOpen" : "open");
    } else viewApp(app);
  }
  function workspaceAction(app: ShellAppEntry, prominent = false) {
    return (
      <WorkspaceGet
        app={app}
        name={label(app)}
        installed={inMyApps(app)}
        prominent={prominent}
        open={() => open(app)}
      />
    );
  }
  const describe = (app: App) =>
    "appId" in app
      ? subtitle(app)
      : isLocalApp(app)
        ? app.category
        : editorTagline(app, resolveMessage);
  function row(app: App) {
    const workspace = "appId" in app && isWorkspaceApp(app);
    const workspaceDetails =
      "appId" in app && (inStore || !inMyApps(app)) && hasWorkspaceDetail(app);
    return (
      <StoreAppRow
        key={key(app)}
        app={app}
        name={label(app)}
        badge={
          "appId" in app ? (
            !workspace && app.description ? (
              <span className="truncate text-xs text-muted-foreground">{app.workspaceName}</span>
            ) : null
          ) : isLocalApp(app) ? null : (
            <GitHubStars app={app} />
          )
        }
        summary={
          "appId" in app ? (
            subtitle(app, !!query)
          ) : isLocalApp(app) ? (
            app.category
          ) : errorAppId !== app.id && installFailures.has(app.id) ? (
            <span role="status" className="text-foreground">
              {installFailures.get(app.id)?.message}
            </span>
          ) : (
            editorTagline(app, resolveMessage)
          )
        }
        onSelect={(trigger) => {
          if ("appId" in app) {
            if (workspaceDetails) viewApp(app, trigger);
            else if (inMyApps(app)) open(app);
          } else if (isLocalApp(app)) open(app);
          else viewApp(app, trigger);
        }}
      >
        {"appId" in app ? (
          workspaceAction(app)
        ) : isLocalApp(app) ? (
          <>
            {!inStore && canPublishApp(app) && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() => void publishApp(app, "my_apps_detail")}
              >
                {gt`Publish app`}
              </Button>
            )}
            <StoreActionButton
              installed
              disabled={!!busy}
              onClick={() => open(app)}
              aria-label={gt`Open ${{ name: label(app) }}`}
            >
              <T>Open</T>
            </StoreActionButton>
          </>
        ) : (
          <AppAction app={app} reviewed={reviewed} />
        )}
      </StoreAppRow>
    );
  }
  function list(items: readonly App[]) {
    return (
      <div className="grid min-w-0 gap-x-7 @2xl:grid-cols-2 @5xl:grid-cols-3">{items.map(row)}</div>
    );
  }
  function changeSearch(value: string) {
    setMissing(undefined);
    setMod(undefined);
    setPromo(undefined);
    setSearch(value);
  }
  const emptySearch =
    query && (tab === "mods" || !searchApps.length) ? (
      elsewhere === "mods" ? (
        crossTab
      ) : checkOther && !directory.data && !directory.failure ? null : (
        <div
          className={cn("flex flex-col items-center px-4 text-center", inStore ? "py-16" : "py-6")}
        >
          <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-muted">
            <SearchIcon aria-hidden="true" className="size-6 text-muted-foreground" />
          </div>
          <h2 className="text-lg font-semibold tracking-tight">
            {!inStore ? (
              gt`No matches in My Apps`
            ) : discoverSearch ? (
              gt`No results found.`
            ) : tab === "mods" ? (
              gt`No mods found matching your search`
            ) : (
              <T>No apps found matching your search</T>
            )}
          </h2>
          {inStore && hasSource && (
            <p className="mt-1 text-sm text-muted-foreground">
              {tab === "mods"
                ? gt`You can add a mod using its GitHub URL.`
                : gt`You can add an app using its GitHub URL.`}
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => changeSearch("")}>
              {gt`Clear search`}
            </Button>
            {inStore &&
              hasSource &&
              (tab === "mods" ? (
                <GitHubModImport
                  label={gt`Import mod from GitHub`}
                  search={search}
                  disabled={creating || !!busy}
                />
              ) : (
                <GitHubImport
                  label={gt`Import from GitHub`}
                  search={search}
                  showInstaller={setDetail}
                  disabled={creating || !!busy}
                />
              ))}
          </div>
        </div>
      )
    ) : null;
  // CommunityApps supplies the fallback only once its own results settle. A sibling mod or loader hides it.
  const fallback =
    discoverSearch && emptySearch ? (
      <div className="hidden only:block">{emptySearch}</div>
    ) : (
      emptySearch
    );
  const appResults = (
    <>
      {searchApps.length > 0 &&
        (discoverSearch ? (
          <section>
            <h2 className="text-lg font-semibold tracking-tight">{gt`Apps`}</h2>
            {list(searchApps)}
          </section>
        ) : (
          list(searchApps)
        ))}
      {hasSource && inStore ? (
        <CommunityApps
          directory={appsDirectory}
          query={query}
          sort={appSort}
          empty={fallback}
          actions={communityActions}
        />
      ) : (
        fallback
      )}
    </>
  );
  const workspace = inStore ? workspaceListings.filter(isWorkspaceApp) : [];
  function modTarget(id: string) {
    const target =
      workspace.find((app) => app.catalogId === id) ??
      editors.find((app) => app.id === id && canLaunch(app));
    if (!target) return null;
    const bundled = "appId" in target;
    if (bundled && !inMyApps(target)) return workspaceAction(target, true);
    if (!bundled && !library.installed[target.id] && canGet(target))
      return <AppAction app={target} reviewed={reviewed} prominent />;
    return (
      <StoreActionButton
        installed
        prominent
        disabled={bundled ? opening.includes(target.profileId) : !!busy}
        onClick={() => {
          if (bundled) return void open(target);
          requestGuestFrameFocus(target.id);
          void acquire(target, "storeOpen");
        }}
      >
        {gt`Open in ${{ app: bundled ? target.displayName : target.name }}`}
      </StoreActionButton>
    );
  }
  const groups = inStore ? storeCollections(available, workspace) : [];
  const otherWorkspace = workspaceListings.filter((app) => !isWorkspaceApp(app));
  const category =
    detail && !("unavailable" in detail)
      ? groups.find(({ items }) => items.includes(detail))?.title
      : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the Apps section or restore the Discover rail on Back.
  useLayoutEffect(() => {
    if (tab === "apps" && appsAnchor.current) {
      appsAnchor.current.scrollIntoView({ block: "start", behavior: "instant" });
      appsAnchor.current.focus({ preventScroll: true });
      return;
    }
    if (tab !== "discover" || !discoverReturn || !scroller.current) return;
    scroller.current.scrollTop = discoverReturn.top;
    const grid = seeAll.current?.closest("section")?.querySelector("[data-discover-grid]");
    grid?.scrollTo({ left: discoverReturn.left, behavior: "instant" });
    seeAll.current?.focus({ preventScroll: true });
  }, [tab, discoverReturn, scroller]);
  const categories = categoryHighlights(groups, picks, shuffle);
  const selected = categories.find(({ id }) => id === collection);
  function categorySection({ id, title: category, highlights, rows }: (typeof categories)[number]) {
    const browsing = tab === "discover";
    const anchored = !browsing && discoverReturn?.id === id;
    const viewAll = browsing && rows.length > 3 && (
      <Button
        variant="ghost-muted"
        size="sm"
        ref={discoverReturn?.id === id ? seeAll : undefined}
        aria-label={gt`View all ${{ category }} apps`}
        onClick={(event) => {
          const grid = event.currentTarget
            .closest("section")
            ?.querySelector("[data-discover-grid]");
          setDiscoverReturn({
            top: scroller.current?.scrollTop ?? 0,
            left: grid?.scrollLeft ?? 0,
            id,
          });
          setSort("category");
          setCollection(null);
          setTab("apps");
        }}
      >
        {gt`See all`}
        <ChevronRightIcon />
      </Button>
    );
    return (
      <section
        key={id}
        aria-label={category}
        ref={anchored ? appsAnchor : undefined}
        tabIndex={anchored ? -1 : undefined}
        className="min-w-0 scroll-mt-6 space-y-3"
      >
        <StoreSectionTitle
          action={
            anchored ? (
              <Button variant="ghost-muted" size="sm" onClick={() => setTab("discover")}>
                <ChevronLeftIcon />
                {gt`Back`}
              </Button>
            ) : (
              viewAll
            )
          }
        >
          {category}
        </StoreSectionTitle>
        <HighlightGrid>{highlights.map(appPromo)}</HighlightGrid>
        {rows.length ? (
          browsing ? (
            <DiscoverGrid label={category}>{rows.map(row)}</DiscoverGrid>
          ) : (
            list(rows)
          )
        ) : null}
      </section>
    );
  }
  function appPromo(app: App) {
    if ("appId" in app) return null;
    return (
      <StoreAppPromo
        key={key(app)}
        app={app}
        onSelect={(trigger) =>
          viewApp(app, trigger, picks.includes(app) ? "featured" : "highlight")
        }
        action={<AppAction app={app} reviewed={reviewed} />}
      />
    );
  }
  const modPromos =
    inStore && hasSource && !reviewed.loading
      ? featuredMods(
          resolveMessage,
          reviewed.items,
          shuffle,
          new Set(
            rankListingMods("", resolveMessage).map(({ app, modId }) => app.id + ":" + modId),
          ),
        )
      : [];
  // Later workspace reads may add rows. Only replace a pick when it becomes unavailable.
  const [pickedIds, setPickedIds] = useState<readonly string[]>([]);
  const retained = pickedIds.flatMap((id) => modPromos.find((mod) => mod.id === id) ?? []);
  const { highlights: modPicks, rows: modRows } = splitHighlights(
    [...retained, ...modPromos.filter((mod) => !retained.includes(mod))],
    (mod) => mod.appId,
    () => true,
  );
  if (modPicks.length !== pickedIds.length || modPicks.some((mod, i) => pickedIds[i] !== mod.id)) {
    setPickedIds(modPicks.map((mod) => mod.id));
  }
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
      setPromo({ appId: pick.appId, listingId: pick.listingId });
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
        mod
        icon={<ModArtwork id={mod.id} small />}
        badge={modAppBadge(mod.appId)}
        id={mod.id}
        name={mod.name}
        pitch={mod.pitch ?? ""}
        image={mod.image}
        video={modVideo(mod.id)}
        cta={<T>View mod</T>}
        ctaVisible
        onSelect={(trigger) => viewMod(mod, trigger)}
      />
    );
  }
  const modHighlights = <HighlightGrid>{modPicks.map(modPromo)}</HighlightGrid>;
  const spotlights = new Map<string, () => ReactNode>();
  if (tab === "mods" && !query) {
    for (const id of inlineModIds) {
      const mod = modRows.find((entry) => entry.id === id);
      if (mod) spotlights.set(mod.listingId, () => modPromo(mod));
    }
  }
  const featured = picks.length ? <FeaturedRail>{picks.map(appPromo)}</FeaturedRail> : null;
  const nativePromo =
    promo && editors.find((app) => app.id === promo.appId && app.id === "mailspring");
  const inlinePromo = tab === "mods" && promo && !nativePromo;
  const content = (
    <div
      className="flex size-full min-h-0 min-w-0 bg-background text-foreground group-data-[sidebar-state=collapsed]/sidebar-wrapper:pt-(--workspace-topbar-height)"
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
                {inStore ? gt`Apps & Mods` : gt`My Apps`}
              </h1>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
                {hasSource && page === "home" ? createButton(gt`Create new app`) : null}
                {hasSource && inStore && tab === "mods" && !query ? (
                  <GitHubModImport disabled={creating || !!busy} />
                ) : hasSource && (!inStore || (!community && tab !== "installed" && !query)) ? (
                  <GitHubImport showInstaller={setDetail} disabled={creating || !!busy} />
                ) : null}
                {tab !== "installed" || !inStore ? (
                  <div className="w-52 max-w-full">
                    <Input
                      type="search"
                      value={search}
                      onChange={(e) => changeSearch(e.currentTarget.value)}
                      placeholder={
                        inStore && (tab === "discover" || community)
                          ? gt`Search apps and mods`
                          : inStore && tab === "mods"
                            ? gt`Search mods`
                            : gt`Search apps`
                      }
                      aria-label={gt`Search`}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          )}
          {inStore && !detail ? (
            <div role="tablist" aria-label={gt`Apps & Mods`} className="-mt-3 flex flex-wrap gap-1">
              {storeTabs.map(([id, name]) => (
                <Button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  size="sm-pill"
                  variant={tab === id ? "secondary" : "ghost-muted"}
                  onClick={() => {
                    setMissing(undefined);
                    setMod(undefined);
                    setPromo(undefined);
                    setManageApp(undefined);
                    setDiscoverReturn(undefined);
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
                ? gt`${plural({ count: modCount }, { one: part`${{ count: modCount }} mod also matches.`, other: part`${{ count: modCount }} mods also match.` })}`
                : gt`${plural({ count: searchApps.length }, { one: part`${{ count: searchApps.length }} app also matches.`, other: part`${{ count: searchApps.length }} apps also match.` })}`}
              <InlineButton onClick={switchResults}>
                {elsewhere === "mods" ? gt`View mods` : gt`View apps`}
              </InlineButton>
            </p>
          ) : null}
          {inStore && !showingDetail && (missing || modUnlisted) ? (
            // A listed mod renders its own page once its catalog has loaded.
            <Alert role="status" className="group-has-[[data-store-mod]]/store:hidden">
              <CircleAlertIcon />
              <AlertDescription>
                {missing === "app"
                  ? gt`This app isn’t available right now.`
                  : gt`This mod isn’t available right now.`}
              </AlertDescription>
            </Alert>
          ) : null}
          {retryChat || newApp?.tag === "CreateFailed" ? (
            <p role="alert" className="text-sm text-destructive">
              {retryChat ? gt`Could not open the chat.` : gt`Could not start a new app. Try again.`}
            </p>
          ) : null}
          {localIssue && page === "home" ? (
            <p role="alert" className="text-sm text-destructive">
              {gt`Could not load local apps.`}
            </p>
          ) : null}
          {error ? (
            <div
              className={cn(
                noticeDock,
                "rounded-lg border bg-background p-3",
                !fixWithAI && "text-destructive",
              )}
              role={fixWithAI ? "status" : "alert"}
            >
              <div className="flex items-center gap-2">
                {!fixWithAI && <CircleAlertIcon className="size-4 shrink-0" />}
                <span className="flex-1 break-words">{errorText.summary}</span>
                {fixWithAI ? (
                  <>
                    {retry ? (
                      <Button size="sm-pill" disabled={!!busy} onClick={retry}>
                        {gt`Try again`}
                      </Button>
                    ) : null}
                    <Button
                      size="sm-pill"
                      variant={retry ? "outline" : "default"}
                      disabled={!!busy}
                      onClick={fixWithAI}
                    >
                      {gt`Connect AI`}
                    </Button>
                  </>
                ) : retry ? (
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={retry}>
                    {gt`Retry`}
                  </Button>
                ) : null}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Dismiss`}
                  onClick={clearError}
                >
                  <XIcon />
                </Button>
              </div>
              {!fixWithAI && (
                <div className="mt-2 pl-6 text-muted-foreground">
                  <LauncherErrorDetails
                    summary={errorText.summary}
                    detail={errorText.detail}
                    subject={preparing?.name ?? t3App.name}
                  />
                </div>
              )}
            </div>
          ) : null}
          {progressApp && cancelGet ? (
            <div
              role="status"
              className={cn(noticeDock, "flex items-center gap-2 rounded-lg bg-muted px-4 py-2")}
            >
              <Spinner size="sm" aria-hidden />
              <span className="flex items-center gap-2">
                <GetProgressText app={progressApp.id} name={progressApp.name} />
              </span>
              <Button size="sm" variant="outline" className="ml-auto" onClick={cancelGet}>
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
                  {gt`Agent-Native checks the download against the pinned release before opening it.`}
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
                  {gt`This app isn’t available on this device.`}
                </p>
              </div>
            </>
          ) : detail && "appId" in detail ? (
            <WorkspaceAppDetail
              detail={detail}
              category={category}
              back={() => setDetail(null)}
              action={workspaceAction(detail, true)}
              installed={inMyApps(detail)}
              onOpenMods={inStore ? () => manageMods(detail.catalogId ?? "all") : onOpenMods}
            />
          ) : detail ? (
            <Detail
              key={detail.id}
              app={detail}
              related={
                inStore && (
                  <RelatedApps
                    app={detail}
                    available={available}
                    onSelect={(other) => showRelated(detail, other)}
                  />
                )
              }
              category={category}
              reviewed={reviewed}
              back={backFromApp}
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
            {hasSource &&
              (community ||
                discoverSearch ||
                (inStore && (tab === "mods" || tab === "installed"))) && <RevokedMods key={tab} />}
            {inStore && tab === "installed" ? (
              <ModCollection>
                <InstalledApps
                  apps={mine}
                  loading={projects === null}
                  failed={localIssue}
                  retry={refreshLocalApps}
                  open={open}
                  describe={describe}
                />
                <InstalledMods initialApp={manageApp} projects={localApps} />
              </ModCollection>
            ) : inStore && tab === "mods" ? (
              <StoreMods
                restore={search === back?.search ? modalReturn?.mods : undefined}
                empty={elsewhere === "apps" ? crossTab : !modCount ? emptySearch : null}
                onManage={manageMods}
                spotlights={spotlights}
                highlighted={query ? [] : modPicks.map((mod) => mod.listingId)}
                query={query}
                header={
                  !query && modPicks.length ? (
                    <section aria-label={gt`Featured`}>{modHighlights}</section>
                  ) : null
                }
              >
                {(active) => hasSource && <CommunityMods query={query} active={active} />}
              </StoreMods>
            ) : community || discoverSearch ? (
              <ModCollection>
                <div className="flex flex-col gap-6">
                  {appResults}
                  {!community && <BuiltInMods store discover={reviewed} query={query} />}
                  {hasSource && <CommunityMods query={query} />}
                </div>
              </ModCollection>
            ) : query ? (
              <>
                {appResults}
                {suggestions.length > 0 && (
                  <section aria-label={gt`In Apps & Mods`}>
                    <StoreSectionTitle>{gt`In Apps & Mods`}</StoreSectionTitle>
                    {list(suggestions)}
                  </section>
                )}
              </>
            ) : page === "home" ? (
              <>
                {mainApps.length ? (
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] justify-items-center gap-x-3 gap-y-6 pt-4 @xl:grid-cols-[repeat(auto-fill,minmax(126px,1fr))] @xl:gap-y-9">
                    {mainApps.map((app) => {
                      const editor = !("appId" in app) && !isLocalApp(app) ? app : undefined;
                      const remote = editor && savedApps.find((entry) => entry.app === editor.id);
                      const cloud = editor && cloudApps.includes(editor);
                      const update =
                        editor &&
                        remote &&
                        personal.library &&
                        !following(remote, personal.library.owner);
                      const progress = installing(app);
                      const pending =
                        !!progress ||
                        !!(editor && personal.busy.has(editor.id)) ||
                        ("appId" in app ? opening.includes(app.profileId) : busy === app.id);
                      const removable =
                        "appId" in app ||
                        (!isLocalApp(app) && canUninstall(app, !!library.installed[app.id]));
                      const menu = (event: ReactMouseEvent) => {
                        event.preventDefault();
                        const local = !("appId" in app) && isLocalApp(app) ? app : undefined;
                        const link = local
                          ? undefined
                          : appLink("appId" in app ? app.catalogId : app.id);
                        void showAppMenu(event, gt, {
                          open: () => open(app),
                          removeFromAccount:
                            editor && cloud
                              ? () => void personalAction(editor, "uninstall")
                              : undefined,
                          sync:
                            editor && !cloud && canSync(editor) && !progress && (!remote || update)
                              ? {
                                  restore: !!update,
                                  run: () =>
                                    void personalAction(editor, update ? "restore" : "install"),
                                }
                              : undefined,
                          publish:
                            local && canPublishApp(local)
                              ? () => void publishApp(local, "my_apps_menu")
                              : undefined,
                          copyLink: link ? () => void copy(link) : undefined,
                          uninstall:
                            !cloud && !progress && removable ? () => uninstallApp(app) : undefined,
                        });
                      };
                      return (
                        <div key={key(app)} className="group/app relative w-full min-w-0 max-w-36">
                          <button
                            aria-label={
                              cloud
                                ? gt`Restore ${{ name: label(app) }} from your account`
                                : label(app)
                            }
                            aria-busy={pending}
                            aria-disabled={!progress && ("appId" in app ? pending : !!busy)}
                            aria-description={progress ? gt`View progress` : undefined}
                            className="flex w-full min-w-0 flex-col items-center gap-3 rounded-xl py-2 -outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                            onClick={() => open(app)}
                            onContextMenu={menu}
                            onKeyDown={openContextMenuFromKeyboard}
                          >
                            <span className="grid size-[72px] place-items-center transition-transform group-hover/app:scale-105 group-active/app:scale-95 motion-reduce:transition-none [&>*]:scale-150">
                              <LaunchTile app={app} pending={pending} />
                              {cloud && !pending && (
                                <CloudDownloadIcon
                                  aria-hidden
                                  className="absolute end-3 top-2 size-3 rounded-full bg-background text-muted-foreground"
                                />
                              )}
                            </span>
                            <StoreTitle className="w-full text-center text-sm leading-5">
                              {"appId" in app
                                ? compactAppName(label(app), app.workspaceId)
                                : app.name}
                            </StoreTitle>
                          </button>
                          {update && !cloud && !pending && (
                            <Button
                              size="xs"
                              variant="ghost"
                              className="w-full"
                              onClick={() => void personalAction(editor, "restore")}
                            >
                              <CloudDownloadIcon />
                              {gt`Restore…`}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : localIssue ? null : projects === null ? (
                  <div
                    className="grid flex-1 place-items-center"
                    role="status"
                    aria-label={gt`Loading apps…`}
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
                      {gt`Add your first app to My Apps`}
                    </h2>
                    <p className="mt-1 mb-5 text-sm text-muted-foreground">
                      {gt`Apps you add or create will appear here.`}
                    </p>
                    <Button
                      onClick={() => selectLauncherPage("store")}
                    >{gt`Browse Apps & Mods`}</Button>
                  </div>
                )}
                {recommended.length > 0 && (projects !== null || mainApps.length > 0) && (
                  <AppShowcase
                    className="mt-2 border-t border-border/65 pt-6"
                    title={gt`Recommended apps`}
                    apps={recommended}
                    onSeeAll={() => requestStoreDetail({ tab: "discover" })}
                    renderPromo={appPromo}
                    renderRow={row}
                  />
                )}
              </>
            ) : tab === "discover" ? (
              <>
                {featured}
                <div className="space-y-8">{categories.map(categorySection)}</div>
                <StoreListings shuffle={shuffle}>
                  {modPromos.length ? (
                    <section aria-label={gt`Popular mods`} className="min-w-0 space-y-3">
                      <StoreSectionTitle
                        action={
                          <Button variant="ghost-muted" size="sm" onClick={() => setTab("mods")}>
                            {gt`View all mods`}
                            <ChevronRightIcon />
                          </Button>
                        }
                      >
                        {gt`Popular mods`}
                      </StoreSectionTitle>
                      {modHighlights}
                      {modRows.length ? (
                        <DiscoverGrid label={gt`Popular mods`}>
                          {modRows.map((mod) => (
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
                                    aria-label={gt`View ${{ name: mod.name }}`}
                                    onClick={() => viewMod(mod)}
                                  >
                                    {gt`View`}
                                  </Button>
                                }
                              />
                            </div>
                          ))}
                        </DiscoverGrid>
                      ) : null}
                    </section>
                  ) : null}
                </StoreListings>
                {hasSource ? (
                  <CommunityApps
                    directory={appsDirectory}
                    featuredOnly
                    query={query}
                    sort={appSort}
                    actions={
                      <Button variant="ghost-muted" size="sm" onClick={() => setTab("community")}>
                        {gt`See all`}
                        <ChevronRightIcon />
                      </Button>
                    }
                  />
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
                      }}
                    >
                      <ChevronLeftIcon />
                      {gt`All apps`}
                    </Button>
                    {categorySection(selected)}
                  </section>
                ) : (
                  <>
                    {available.length || workspace.length ? (
                      <section>
                        <StoreSectionTitle
                          action={
                            <Select
                              value={sort}
                              onValueChange={(value) => {
                                if (value === "category" || value === "popular" || value === "name")
                                  setSort(value);
                              }}
                            >
                              <SelectTrigger variant="ghost" size="sm" aria-label={gt`Sort by`}>
                                <SelectValue>
                                  {sort === "category"
                                    ? gt`Category`
                                    : sort === "popular"
                                      ? gt`GitHub stars`
                                      : gt`Name`}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                <SelectItem value="category">{gt`Category`}</SelectItem>
                                <SelectItem value="popular">{gt`GitHub stars`}</SelectItem>
                                <SelectItem value="name">
                                  <T>Name</T>
                                </SelectItem>
                              </SelectPopup>
                            </Select>
                          }
                        >
                          {gt`All apps`}
                        </StoreSectionTitle>
                        {sort !== "category" &&
                          list([...available, ...workspace].sort(compareApps))}
                      </section>
                    ) : null}
                    {sort === "category" && categories.map(categorySection)}
                    {hasSource ? (
                      <CommunityApps
                        directory={appsDirectory}
                        query={query}
                        sort={appSort}
                        actions={communityActions}
                      />
                    ) : null}
                    {otherWorkspace.length ? (
                      <section>
                        <StoreSectionTitle>
                          <T>In your workspace</T>
                        </StoreSectionTitle>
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
      <StoreGet
        value={
          inStore && search === destination.query && tab === destination.tab && !showingDetail
            ? get
            : undefined
        }
      >
        {content}
      </StoreGet>
    </StoreShare>
  );
}
