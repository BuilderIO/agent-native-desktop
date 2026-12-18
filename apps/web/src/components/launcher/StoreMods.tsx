import { rankStore } from "@t3tools/shared/storeSearch";
import { firstPartyAppName, T3_APP_NAME } from "@agent-native/shell/appNames";
import { DiscoverSkeleton, ModRowsSkeleton } from "./StoreSkeleton";
import { ModBatchNotice, ModReopenNotice } from "./ModReopenNotice";
import { StoreActionButton } from "./StoreActionButton";
import { workspaceAppArtwork } from "@agent-native/shell";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { useGT, useMessages, T } from "gt-react";
import { ModInformation, starterBatchEntries, useModUninstall } from "../mods/ModsPage";
import { starterInUse } from "./storeModPromos";
import { FeaturedRail } from "./FeaturedRail";
import { StoreShare } from "./StoreShare";
import { ModCard, ModCollection } from "./ModCard";
import { AgentMentionsMod, matchesAgentMentions } from "./AgentMentionsMod";
import { sidebarListing } from "./SidebarModCard";
import { ModScreenshot } from "./ModScreenshot";
import { RefreshCwIcon } from "lucide-react";
import {
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ReviewedProgress } from "./ReviewedProgress";
import { getStageLabel, useGetStages } from "./getProgress";
import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";
import { ModAction } from "./ModListing";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { modStatus, discoverMods, storeStarterMods } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { editorPatchIdea } from "./SourceModIdeas";
import {
  acquire,
  canGet,
  canLaunch,
  editors,
  openEditorMods,
  selectSourceMod,
  supportsStoreMods,
  t3App,
  useLibrary,
} from "./library";
import { localWebModListings, hasLocalWebListings } from "./developerToolsCatalog";
import { useLocalWebMods } from "./LocalWebMods";
import { isPending, useReviewedMods, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";
import { firstSetupNote, ReviewedAction, ReviewedGroupUndo } from "./ReviewedAction";
import { hasSource, hasT3, source } from "./sourceClient";
import { InstalledMod, orderedT3Mods, reviewedT3Id, reviewedT3Item, T3ModCard } from "./T3ModCard";
import { AppTile } from "./StoreArt";
import { appInstalledByMod } from "./InstallsAppNote";
import { MakeModButton } from "./MakeModButton";
import {
  nativeExternalInstall,
  nativeExternalListing,
  nativeExternalSetMod,
  type NativeExternalAppId,
} from "./nativeExternalClient";
import { rememberNativeInstall } from "./library";
type LocalCatalog = Awaited<ReturnType<typeof source>>;
// Window-local artwork and copy only. Never replay cached actions or installation state.
let lastMods: LocalCatalog["mods"];
function remember(result: LocalCatalog) {
  if (result.base) lastMods = result.mods;
  return result;
}
function useSourceCatalog(enabled: boolean, shared?: ReviewedMods) {
  const { busy, library } = useLibrary();
  const [previous] = useState(() => lastMods);
  const [current, setCatalog] = useState<LocalCatalog | "error" | null>(null);
  const local = useReviewedMods(
    enabled &&
      !shared &&
      (!hasT3 || !!(previous || (current && current !== "error" && current.base))),
  );
  const installer = shared ?? local;
  const loading = hasT3 && current === null;
  const failed = current === "error";
  // An idle snapshot from a previous visit cannot authorize actions during a read.
  const active = installer.busy || installer.items.some(isPending);
  const reviewed = (loading || failed) && !active ? { ...installer, items: [] } : installer;
  // Resume the installer's own polling independently of a delayed local catalog.
  // Only exact base + patch matches can use that live snapshot.
  const resumed =
    (loading || failed) && active
      ? previous?.filter((mod) => reviewedT3Item(mod, reviewed))
      : undefined;
  const catalog: LocalCatalog | null =
    current && current !== "error" ? current : resumed?.length ? { mods: resumed } : null;
  const latest = useRef(0);
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);
  function refresh(page?: "next" | "previous") {
    if (syncing || busy || loading) return;
    if (failed) {
      setCatalog(null);
      return;
    }
    setSyncing(true);
    setOffline(false);
    void source({ action: "sync", ...(page && { page }) }).then(
      (result) => {
        setCatalog(remember(result));
        if (result.base) void reviewed.refresh();
        setSyncing(false);
      },
      () => {
        setOffline(true);
        setSyncing(false);
      },
    );
  }
  // Keep mounted cards in place while rereading local state behind the editor.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Local catalog reads never sync over the network.
  useEffect(() => {
    if (!enabled || !hasT3) return;
    function read() {
      const request = ++latest.current;
      void source({ action: "catalog" }).then(
        (result) => {
          if (request === latest.current) setCatalog(remember(result));
        },
        () => {
          if (request === latest.current) setCatalog("error");
        },
      );
    }
    if (loading) read();
    window.addEventListener("launcher-mods-changed", read);
    window.addEventListener("launcher-source-updated", read);
    return () => {
      latest.current++;
      window.removeEventListener("launcher-mods-changed", read);
      window.removeEventListener("launcher-source-updated", read);
    };
  }, [loading, enabled]);
  return { catalog, busy, library, refresh, offline, syncing, loading, failed, reviewed };
}
export function featuredT3Mods(
  ordered: ReturnType<typeof orderedT3Mods>,
  installed: readonly string[],
  items: readonly ReviewedMod[],
  startedHere: readonly string[],
) {
  return ordered
    .filter(({ kind, mod }) => {
      if (!guestCrops.has(kind) || installed.includes(mod.patch)) return false;
      const id = reviewedT3Id(mod);
      const item = items.find((row) => row.id === id);
      return (
        item &&
        !item.installed &&
        !item.reopenRequired &&
        (!item.disabledReason || item.canAdapt) &&
        (!isPending(item) || startedHere.includes(id))
      );
    })
    .slice(0, 3);
}

// Show only recognized patches that can be reviewed on this installation.
// Opening the Store must never trigger a network sync or install a mod.
export function StoreListings({ children }: { children: ReactNode }) {
  const { catalog, reviewed, failed } = useSourceCatalog(hasT3);
  const gt = useGT();
  // Keep the cancel control in place for a Get started on this page.
  const [startedHere, setStartedHere] = useState<readonly string[]>([]);
  const picks = featuredT3Mods(
    orderedT3Mods(catalog?.mods ?? []),
    catalog?.installedPatches ?? [],
    reviewed.items,
    startedHere,
  );
  const loading =
    hasT3 &&
    ((!catalog && !failed) || (!!catalog?.base && !!catalog.mods?.length && !!reviewed.loading));
  // Never insert Get buttons over a visible app row. If local reads stall,
  // let people browse and keep the late section below the rows for this visit.
  const [appsFirst, setAppsFirst] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the fallback timer as soon as the local catalog is ready or the Store unmounts.
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setAppsFirst(true), 500);
    return () => window.clearTimeout(timer);
  }, [loading]);
  const featured = loading ? (
    <DiscoverSkeleton appsFirst={appsFirst} />
  ) : catalog && picks.length ? (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <AppTile app={t3App} small />
        {gt("Mods for {name}", { name: t3App.name })}
      </h2>
      <ModReopenNotice appId={t3App.id} items={reviewed.items} />
      <ModCollection>
        <div className="grid min-w-0 gap-4 @3xl:grid-cols-2">
          {picks.map(({ mod, kind }) => (
            <div key={mod.name + mod.patch} className="@container">
              <T3ModCard
                actionsDisabled={!!reviewed.error && !reviewed.items.some(isPending)}
                reviewed={{
                  ...reviewed,
                  install: (ids) => {
                    setStartedHere((current) => [...new Set([...current, ...ids])]);
                    return reviewed.install(ids);
                  },
                }}
                kind={kind}
                mod={mod}
                featured
                installed={false}
                onSelect={() => void reviewed.install([reviewedT3Id(mod)])}
              />
            </div>
          ))}
        </div>
      </ModCollection>
    </section>
  ) : null;
  if (loading && !appsFirst) return featured;
  return appsFirst ? (
    <>
      {children}
      {featured}
    </>
  ) : (
    <>
      {featured}
      {children}
    </>
  );
}
export function SourceMods({ query }: { readonly query: string }) {
  const state = useSourceCatalog(true);
  return <SourceList query={query} state={state} active="t3" embedded />;
}
function subscribeNetwork(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

export function T3CatalogStatus({ loading }: { loading: boolean }) {
  const gt = useGT();
  const online = useSyncExternalStore(subscribeNetwork, () => navigator.onLine);
  if (loading) return <ModRowsSkeleton />;
  if (online) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {gt("You appear to be offline.")}
    </p>
  );
}

function NoModResults() {
  const gt = useGT();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {gt("No results found.")}
    </p>
  );
}

const STORE_BROWSER_MOD_APPS: readonly NativeExternalAppId[] = [
  "zen",
  "brave",
  "zed",
  "lapce",
  "codeedit",
  "compositor",
  "rustyfiles",
];

function LocalWebModCard({
  app,
  modId,
  name,
  summary,
  compact,
  requiresApp,
}: {
  readonly app: (typeof editors)[number];
  readonly modId: string;
  readonly name: string;
  readonly summary: string;
  readonly compact: boolean;
  readonly requiresApp?: string | undefined;
}) {
  const gt = useGT();
  const { library } = useLibrary();
  const promoId = app.id + ":" + modId;
  const linked = useContext(StoreShare)?.mod === promoId;
  const readChoice = !!library.installed[app.id] || linked || app.id === "immich";
  const { state, set, error: readError } = useLocalWebMods(app.id, readChoice);
  const installed = state?.some((entry) => entry.id === modId && entry.enabled) ?? false;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  function toggle(enable: boolean) {
    if (pending) return;
    setPending(true);
    setError(undefined);
    const prepare = enable && app.id !== "immich" ? acquire(app, "get") : Promise.resolve();
    void prepare
      .then(() => set(modId, enable))
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : gt("Something went wrong. Try again.")),
      )
      .finally(() => {
        setPending(false);
      });
  }

  return (
    <ModCard
      name={name}
      summary={summary}
      appId={app.id}
      appName={app.name}
      promoId={promoId}
      compact={compact}
      requiresApp={requiresApp}
      installed={installed}
      pending={pending}
      error={error || readError || undefined}
      onGet={() => void toggle(true)}
      onRemove={() => void toggle(false)}
    />
  );
}

export function rankListingMods(query: string, m: ReturnType<typeof useMessages>, active = "all") {
  const candidates = STORE_BROWSER_MOD_APPS.flatMap((appId) => {
    if (active !== "all" && active !== appId) return [];
    const listing = nativeExternalListing(appId);
    const app = editors.find((entry) => entry.id === appId);
    if (!listing || !app || !canGet(app) || !canLaunch(app)) return [];
    return listing.mods.map((mod) => ({
      app,
      modId: mod.id,
      name: m(mod.name),
      summary: m(mod.summary),
    }));
  });
  for (const mod of localWebModListings) {
    if (active !== "all" && active !== mod.appId) continue;
    const app = editors.find((entry) => entry.id === mod.appId);
    if (!app || !canGet(app) || !canLaunch(app)) continue;
    candidates.push({ app, modId: mod.id, name: m(mod.name), summary: m(mod.summary) });
  }
  return rankStore(candidates, query, ({ app, name, summary }) => ({
    modFor: app.id,
    name,
    text: [app.name, app.id, summary].join(" "),
  }));
}

function BrowserModCard({
  appId,
  appName,
  modId,
  name,
  summary,
  compact,
  requiresApp,
}: {
  readonly appId: NativeExternalAppId;
  readonly appName: string;
  readonly modId: string;
  readonly name: string;
  readonly summary: string;
  readonly compact: boolean;
  readonly requiresApp?: string | undefined;
}) {
  const gt = useGT();
  const listing = nativeExternalListing(appId);
  const [installed, setInstalled] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  function toggle(enable: boolean) {
    if (pending) return;
    setPending(true);
    setError(undefined);
    const prepare = enable
      ? nativeExternalInstall(appId).then((status) => {
          if (!status.installed) {
            return Promise.reject(
              new Error(gt("Could not install {name}. Try again.", { name: appName })),
            );
          }
          rememberNativeInstall(appId, status.version ?? listing?.version ?? status.pinnedVersion);
          return undefined;
        })
      : Promise.resolve();
    void prepare
      .then(() => nativeExternalSetMod(appId, modId, enable))
      .then(
        (next) => {
          setInstalled(next.enabledMods.includes(modId));
        },
        (cause: unknown) => {
          setError(cause instanceof Error ? cause.message : gt("Something went wrong. Try again."));
        },
      )
      .finally(() => {
        setPending(false);
      });
  }

  return (
    <ModCard
      name={name}
      summary={summary}
      appId={appId}
      appName={appName}
      promoId={`${appId}:${modId}`}
      compact={compact}
      requiresApp={requiresApp}
      installed={installed}
      pending={pending}
      error={error}
      onGet={() => void toggle(true)}
      onRemove={() => void toggle(false)}
    />
  );
}

function SourceList({
  morePromos,
  empty,
  state,
  query,
  active,
  workspace,
  embedded = false,
  discover = false,
}: {
  readonly morePromos?: ReactNode;
  empty?: ReactNode;
  workspace?: ReactNode;
  embedded?: boolean;
  discover?: boolean;
  state: ReturnType<typeof useSourceCatalog>;
  query: string;
  active: string;
}) {
  const { catalog, busy, library, refresh, offline, syncing, loading, failed, reviewed } = state;
  const gt = useGT();
  const m = useMessages();
  const stages = useGetStages();

  const title = gt("Source patches for {name}", { name: t3App.name });
  const ordered = rankStore(orderedT3Mods(catalog?.mods ?? []), query, ({ mod }) => ({
    modFor: "t3",
    name: mod.name,
    text: title + " " + mod.instructions,
  }));
  const paged = catalog?.nextPage || catalog?.previousPage;
  const editorIds = catalog?.editorPatches;
  const candidates = editors.flatMap<{
    app: (typeof editors)[number];
    name: string;
    summary: string;
    item: ReviewedMod | undefined;
    fallbackId?: string;
  }>((app) => {
    if (!supportsStoreMods(app.id)) return [];
    // Some hosts expose the installable T3 mods before they have a local patch catalog.
    if (app.id === t3App.id && (!discover || catalog?.mods?.length)) return [];
    if (active !== "all" && active !== app.id) return [];
    if (!canLaunch(app) || !canGet(app) || active === "t3") return [];
    const items = reviewed.items.filter((i) => i.appId === app.id);
    if (items.length)
      return items.map((item) => ({ app, name: item.name, summary: item.description, item }));
    if (!editorIds?.includes(app.id)) return [];
    const idea = editorPatchIdea(app.id);
    if (!idea) return [];
    const name = m(idea.name);
    const summary = m(idea.patchSummary);
    return [
      {
        app,
        name,
        summary: summary ?? "",
        item: undefined,
        fallbackId: "capture" in idea ? idea.capture : app.id,
      },
    ];
  });
  const patches = rankStore(candidates, query, ({ app, name, summary }) => ({
    modFor: app.id,
    name,
    text: app.name + " " + summary,
  }));
  const noMatches = !!query && !ordered.length && !failed && !offline;
  // Keep Refresh reachable on an empty store without crowding matches from other sections.
  const fallback = noMatches && !paged && !title.toLowerCase().includes(query);
  const t3Installed = hasT3 && !!library.installed[t3App.id];
  const grouped = active === "all" && !query;
  const t3 =
    !((discover || empty) && noMatches && !loading && !paged) &&
    hasT3 &&
    (active === "all" || active === "t3") ? (
      <section className={fallback && !discover ? "hidden space-y-4 only:block" : "space-y-4"}>
        {(!discover || offline || failed || paged) && (
          <div className="flex items-center gap-2">
            <AppTile app={t3App} small />
            <h2 className="mr-auto text-lg font-semibold tracking-tight">{t3App.name}</h2>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={loading || syncing || !!busy}
              aria-label={gt("Refresh {appName} mods", { appName: T3_APP_NAME })}
              onClick={() => refresh()}
            >
              <RefreshCwIcon className={loading || syncing ? "animate-spin" : ""} />
              <span className="hidden @lg:inline">
                {gt("Refresh {appName} mods", { appName: T3_APP_NAME })}
              </span>
            </Button>
          </div>
        )}
        {!embedded && !offline && !failed && (
          <T3CatalogStatus loading={(loading && !catalog) || syncing} />
        )}
        {!discover && noMatches && !loading && !syncing ? (empty ?? <NoModResults />) : null}
        {!embedded && <ModReopenNotice appId={t3App.id} items={reviewed.items} />}
        {offline ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("Could not refresh team mods. Check your connection and try again.")}
          </p>
        ) : null}
        {failed && (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("Could not load {appName} mods. Refresh to try again.", { appName: T3_APP_NAME })}
          </p>
        )}
        {catalog && (
          <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">
            {ordered.map(({ mod, kind }) => {
              const props = {
                installed: catalog?.installedPatches?.includes(mod.patch) ?? false,
                onSelect: () => void acquire(t3App, "open").then(() => selectSourceMod(mod)),
              };
              const key = mod.name + mod.patch;
              return (
                <T3ModCard
                  grouped={!discover}
                  featured={active !== "all"}
                  reviewed={reviewed}
                  kind={kind}
                  key={key}
                  mod={mod}
                  actionsDisabled={(syncing || !!reviewed.error) && !reviewed.items.some(isPending)}
                  {...props}
                />
              );
            })}
          </div>
        )}
        {catalog && paged ? (
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!catalog.previousPage || syncing || !!busy}
              onClick={() => refresh("previous")}
            >
              {gt("Previous page")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!catalog.nextPage || syncing || !!busy}
              onClick={() => refresh("next")}
            >
              {gt("Next page")}
            </Button>
          </div>
        ) : null}
      </section>
    ) : null;
  const mentions = editors.filter(
    (app) =>
      (active === "all" || active === app.id) &&
      canLaunch(app) &&
      supportsStoreMods(app.id) &&
      matchesAgentMentions(app.id, query),
  );
  const listingMods = rankListingMods(query, m, active);
  const browserMods = listingMods.filter(({ app }) => !hasLocalWebListings(app.id));
  const localMods = listingMods.filter(({ app }) => hasLocalWebListings(app.id));
  function localRows(items: typeof localMods) {
    if (!items.length) return null;
    return (
      <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">
        {items.map(({ app, modId, name, summary }) => (
          <div key={`${app.id}:${modId}`} className="min-w-0">
            <LocalWebModCard
              app={app}
              modId={modId}
              name={name}
              summary={summary}
              compact={active === "all"}
              requiresApp={
                app.id === "immich" ? undefined : appInstalledByMod(app.id, library.installed)?.name
              }
            />
          </div>
        ))}
      </div>
    );
  }
  function browserRows(items: typeof browserMods) {
    if (!items.length) return null;
    return (
      <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">
        {items.map(({ app, modId, name, summary }) => (
          <div key={`${app.id}:${modId}`} className="min-w-0">
            <BrowserModCard
              appId={app.id as NativeExternalAppId}
              appName={app.name}
              modId={modId}
              name={name}
              summary={summary}
              compact={active === "all"}
              requiresApp={appInstalledByMod(app.id, library.installed)?.name}
            />
          </div>
        ))}
      </div>
    );
  }
  function editorRows(items: typeof patches, extras: typeof mentions) {
    if (!items.length && !extras.length) return null;
    return (
      <>
        <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">
          {items.map(({ app, name, summary, item, fallbackId }) => {
            const listing = item && sidebarListing(item);
            const stage = stages.get(app.id)?.stage;
            const needsApp =
              item && !item.installed && appInstalledByMod(app.id, library.installed);
            const blocked = !!reviewed.error && !(item && isPending(item));
            return (
              <div key={item?.id ?? app.id} className="min-w-0">
                <ModCard
                  name={name}
                  appId={app.id}
                  appName={app.name}
                  promoId={listing?.promoId ?? fallbackId}
                  actionsDisabled={blocked}
                  compact={
                    active === "all" ||
                    (!!item && (item.installed || !!item.reopenRequired || isPending(item)))
                  }
                  fallbackGallery={
                    listing?.capture && <ModScreenshot id={listing.capture} name={name} />
                  }
                  summary={listing?.summary || summary}
                  setupNote={
                    item &&
                    (firstSetupNote(item, gt, stage) ??
                      (needsApp && stage ? getStageLabel(gt, app.name, stage) : undefined))
                  }
                  action={
                    item ? (
                      <ReviewedAction item={item} controller={reviewed} />
                    ) : (
                      <Button
                        size="sm-pill"
                        variant="secondary"
                        disabled={!!busy}
                        aria-label={gt("Open {app} for {patch}", { app: app.name, patch: name })}
                        onClick={() => void openEditorMods(app)}
                      >
                        {gt("Open")}
                      </Button>
                    )
                  }
                />
                <fieldset disabled={blocked} className="contents">
                  <ModReopenNotice appId={app.id} items={reviewed.items} />
                </fieldset>
              </div>
            );
          })}
          {extras.map((app) => (
            <AgentMentionsMod compact={active === "all"} key={app.id} appId={app.id} />
          ))}
        </div>
        {!reviewed.error &&
          Array.from(
            new Set(items.filter(({ item }) => item?.canUndo).map(({ app }) => app)),
            (app) => (
              <ReviewedGroupUndo
                key={app.id}
                controller={reviewed}
                appId={app.id}
                appName={app.name}
              />
            ),
          )}
      </>
    );
  }
  if (!grouped) {
    if (!t3 && !patches.length && !mentions.length && !listingMods.length && !workspace) {
      return discover ? null : <div className="hidden only:block">{empty ?? <NoModResults />}</div>;
    }
    const rows = (
      <>
        {workspace}
        {t3}
        {editorRows(patches, mentions)}
        {browserRows(browserMods)}
        {localRows(localMods)}
      </>
    );
    return discover ? <ModSearchResults>{rows}</ModSearchResults> : rows;
  }
  const installedMentions = mentions.filter((app) => library.installed[app.id]);
  const moreMentions = mentions.filter((app) => !library.installed[app.id]);
  const installed = patches.filter(({ app }) => library.installed[app.id]);
  const more = patches.filter(({ app }) => !library.installed[app.id]);
  const installedBrowserMods = browserMods.filter(({ app }) => library.installed[app.id]);
  const moreBrowserMods = browserMods.filter(({ app }) => !library.installed[app.id]);
  const installedLocalMods = localMods.filter(({ app }) => library.installed[app.id]);
  const moreLocalMods = localMods.filter(({ app }) => !library.installed[app.id]);
  return (
    <>
      {workspace ||
      installed.length ||
      installedMentions.length ||
      installedBrowserMods.length ||
      installedLocalMods.length ||
      t3Installed ? (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">{gt("For your apps")}</h2>
          {t3Installed ? t3 : null}
          {editorRows(installed, installedMentions)}
          {browserRows(installedBrowserMods)}
          {localRows(installedLocalMods)}
          {workspace}
        </section>
      ) : null}
      {more.length ||
      moreMentions.length ||
      moreBrowserMods.length ||
      moreLocalMods.length ||
      (hasT3 && !t3Installed) ? (
        <section className="space-y-4">
          {morePromos ? (
            <FeaturedRail title={gt("Discover more mods")} label={gt("Discover more mods")}>
              {morePromos}
            </FeaturedRail>
          ) : (
            <h2 className="text-lg font-semibold tracking-tight">{gt("Discover more mods")}</h2>
          )}
          {!t3Installed ? t3 : null}
          {editorRows(more, moreMentions)}
          {browserRows(moreBrowserMods)}
          {localRows(moreLocalMods)}
        </section>
      ) : null}
    </>
  );
}
function WorkspaceModAction({
  mod,
  mods,
  onRemove,
}: {
  mod: StarterModOption;
  mods: ReturnType<typeof useStarterModInstaller>;
  onRemove?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const blocked = !mods.ready || !mods.resolved || mods.checking || !!mods.error;
  const disabled = blocked || mods.saving;
  const status = modStatus(mods.state, mod.id);
  const name = m(mod.title);
  const activity = mods.activity?.find((entry) => entry.id === mod.id);
  return activity?.phase === "queued" ? (
    <ReviewedProgress label={gt("Queued")} name={name} onCancel={() => mods.cancelQueued(mod.id)} />
  ) : activity?.phase === "saving" ? (
    <ReviewedProgress
      label={activity.status === "installed" ? gt("Installing…") : gt("Updating…")}
      name={name}
    />
  ) : activity?.phase === "failed" && !mods.error ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span role="status" className="text-xs text-destructive">
        {gt("Could not save")}
      </span>
      <StoreActionButton
        installed={false}
        className="min-w-14 shrink-0"
        aria-label={gt("Retry {name}", { name })}
        disabled={disabled}
        onClick={() => void mods.change(mod.id, activity.status)}
      >
        {gt("Retry")}
      </StoreActionButton>
    </div>
  ) : (
    <>
      <ModAction
        name={name}
        pause={status !== "available"}
        installed={status === "installed"}
        {...(onRemove && { onRemove })}
        disabled={status === "available" ? blocked : disabled}
        onChange={(v) => {
          if (status === "available") mods.queueInstall(mod.id);
          else void mods.change(mod.id, v ? "installed" : "paused");
        }}
      />
    </>
  );
}

export function rankStarterMods(
  items: readonly StarterModOption[],
  query: string,
  m: ReturnType<typeof useMessages>,
) {
  return rankStore(items, query, (item) => ({
    modFor: item.appCatalogId,
    name: m(item.title),
    text: firstPartyAppName(item.appCatalogId, m(item.appName)) + " " + m(item.tagline),
  }));
}

function ModSearchResults({ children }: { children: ReactNode }) {
  const gt = useGT();
  return (
    <section>
      <h2 className="text-lg font-semibold tracking-tight">{gt("Mods")}</h2>
      {children}
    </section>
  );
}

export function BuiltInMods({
  discover,
  header,
  empty,
  morePromos,
  sidebar = false,
  children,
  onManage,
  query,
  catalogId,
  store = false,
}: {
  readonly morePromos?: ReactNode;
  readonly children?: ((active: string) => ReactNode) | undefined;
  readonly header?: ReactNode;
  readonly empty?: ReactNode;
  readonly discover?: ReviewedMods;
  readonly sidebar?: boolean;
  readonly store?: boolean;
  readonly catalogId?: string | undefined;
  readonly onManage?: (active: string) => void;
  readonly query: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const mods = useStarterModInstaller({ observe: !store || !catalogId });
  const uninstall = useModUninstall(mods.change);
  const sharing = useContext(StoreShare);
  const [filter, setFilter] = useState(sharing?.filter ?? "all");
  const available = (sidebar ? STARTER_MODS : storeStarterMods).filter(
    (item) =>
      !item.requiresCatalog || (mods.resolved && mods.available?.some((id) => id === item.id)),
  );
  const appName = (item: StarterModOption) => firstPartyAppName(item.appCatalogId, m(item.appName));
  const apps = new Map(available.map((item) => [item.appCatalogId, appName(item)]));
  const sourceState = useSourceCatalog(store && hasSource, discover);
  const sourceApps = new Map<string, (typeof editors)[number]>();
  if (hasSource) {
    if (hasT3) apps.set("t3", t3App.name);
    const catalog = sourceState.catalog;
    for (const app of editors) {
      if (app.id === t3App.id || !supportsStoreMods(app.id)) continue;
      if (
        (matchesAgentMentions(app.id, "") ||
          catalog?.editorPatches?.includes(app.id) ||
          sourceState.reviewed.items.some((i) => i.appId === app.id)) &&
        canLaunch(app) &&
        canGet(app) &&
        editorPatchIdea(app.id)
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      } else if (
        STORE_BROWSER_MOD_APPS.includes(app.id as NativeExternalAppId) &&
        canLaunch(app) &&
        nativeExternalListing(app.id)?.mods.length
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      } else if (hasLocalWebListings(app.id) && canLaunch(app)) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      }
    }
  }
  const active = discover ? "all" : (catalogId ?? (apps.has(filter) ? filter : "all"));
  const catalog = rankStarterMods(discoverMods(active, available), query, m);
  function appIcon(id: string, className: string) {
    if (id === "t3") return <AppTile app={t3App} small />;
    const editor = sourceApps.get(id);
    if (editor) return <AppTile app={editor} small />;
    return <img alt="" src={workspaceAppArtwork(id) ?? brandArt} className={className} />;
  }
  const showSource =
    (hasT3 && (active === "all" || active === "t3")) ||
    (active === "all" ? sourceApps.size > 0 : sourceApps.has(active));
  const manage = onManage && (
    <Button variant="outline" size="sm" onClick={() => onManage(active)}>
      <T>Manage installed mods</T>
    </Button>
  );
  // The Store lists mods under the app they change. Apps without their own artwork share one group.
  const grouped = store && active === "all" && !query && catalog.length > 0;
  const groups = grouped
    ? [
        ...catalog
          .reduce((byApp, mod) => {
            const id = workspaceAppArtwork(mod.appCatalogId) ? mod.appCatalogId : "other";
            byApp.set(id, [...(byApp.get(id) ?? []), mod]);
            return byApp;
          }, new Map<string, (typeof catalog)[number][]>())
          .entries(),
      ].sort(([a], [b]) => (a === "other" ? 1 : b === "other" ? -1 : 0))
    : [];
  const modCard = (mod: (typeof catalog)[number]) => {
    const status = modStatus(mods.state, mod.id);
    const name = m(mod.title);
    return (
      <ModCard
        key={mod.id}
        sidebar={sidebar}
        grouped={grouped && !!workspaceAppArtwork(mod.appCatalogId)}
        appId={mod.appCatalogId}
        promoId={mod.id}
        compact={active === "all" || starterInUse(mods, mod.id)}
        fallbackGallery={<StoreModArt modId={mod.id} name={name} detail />}
        name={name}
        appName={m(mod.appName)}
        summary={m(mod.tagline)}
        installedStatus={
          sidebar &&
          status === "installed" &&
          !mods.activity?.some((entry) => entry.id === mod.id && entry.phase !== "done") && (
            <InstalledMod />
          )
        }
        action={<WorkspaceModAction mod={mod} mods={mods} onRemove={() => void uninstall(mod)} />}
      >
        <ModInformation mod={mod} />
      </ModCard>
    );
  };
  const starterBatch = starterBatchEntries(mods.activity, mods.state, catalog, m);
  const workspace = (
    <section className="space-y-4">
      {!store && onManage ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight">
            <T>Workspace options</T>
          </h2>
          {manage}
        </div>
      ) : null}
      <ModBatchNotice entries={starterBatch} />
      {!catalog.length && !mods.error ? (
        <p role="status" className="text-sm text-muted-foreground">
          {!mods.ready ? (
            gt("Read-only")
          ) : mods.checking || !mods.resolved ? (
            gt("Checking…")
          ) : (
            <T>No mods yet.</T>
          )}
        </p>
      ) : null}
      {mods.error ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          {mods.error === "sign-in-required" ? (
            <T>Sign in to a built-in app to manage its mods.</T>
          ) : (
            <T>Could not check workspace mods.</T>
          )}
          <Button size="sm" variant="outline" onClick={mods.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : null}
      {grouped ? (
        groups.map(([id, mods]) => (
          <div key={id} className="space-y-1">
            <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              {id === "other" ? null : appIcon(id, "size-5 rounded-md")}
              {id === "other" ? gt("Other apps") : apps.get(id)}
            </h3>
            <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">{mods.map(modCard)}</div>
          </div>
        ))
      ) : (
        <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2">{catalog.map(modCard)}</div>
      )}
    </section>
  );
  if (!store)
    return catalog.length || catalogId ? <ModCollection>{workspace}</ModCollection> : null;
  const results = showSource ? (
    <SourceList
      morePromos={active === "all" ? morePromos : null}
      empty={empty}
      query={query}
      state={sourceState}
      discover={!!discover}
      active={active}
      workspace={catalog.length ? workspace : null}
    />
  ) : catalog.length ? (
    discover ? (
      <ModSearchResults>{workspace}</ModSearchResults>
    ) : (
      workspace
    )
  ) : discover ? null : (
    <div className="hidden only:block">{empty ?? <NoModResults />}</div>
  );
  if (discover) {
    const pending =
      (mods.ready && !mods.resolved && !mods.error) || (hasSource && discover.loading);
    return (
      <>
        {results}
        {pending && !sourceState.loading && <ModRowsSkeleton />}
      </>
    );
  }
  return (
    <div className="space-y-6" data-store-filter={active}>
      {!catalogId && (
        <div className="flex flex-wrap items-center justify-between gap-2 group-has-[[data-store-mod]]/store-mods:hidden">
          <Select
            value={active}
            onValueChange={(value) => {
              sharing?.clearMod();
              if (value) setFilter(value);
            }}
          >
            <SelectTrigger aria-label={gt("Filter by app")} size="sm" variant="ghost">
              <SelectValue>
                {active === "all" ? (
                  <T>All apps</T>
                ) : (
                  <span className="flex items-center gap-2">
                    {appIcon(active, "size-5 rounded-md")}
                    {apps.get(active)}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="all">
                <T>All apps</T>
              </SelectItem>
              {[...apps]
                .sort(([, a], [, b]) => a.localeCompare(b))
                .map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    <span className="flex items-center gap-2">
                      {appIcon(id, "size-5 rounded-md")}
                      {name}
                    </span>
                  </SelectItem>
                ))}
            </SelectPopup>
          </Select>
          <div className="flex flex-wrap items-center gap-2">
            <MakeModButton active={active} />
            {manage}
          </div>
        </div>
      )}
      {active === "all" && header && (
        <div className="group-has-[[data-store-mod]]/store-mods:hidden">{header}</div>
      )}
      <ModCollection>
        <div className="space-y-9">
          {results}
          {children?.(active)}
        </div>
      </ModCollection>
    </div>
  );
}
export function StoreMods(props: {
  readonly morePromos?: ReactNode;
  readonly header?: ReactNode;
  readonly empty?: ReactNode;
  readonly onManage: (active: string) => void;
  readonly query: string;
  readonly children?: ((active: string) => ReactNode) | undefined;
}) {
  return (
    <div className="group/store-mods">
      <BuiltInMods store {...props} />
    </div>
  );
}
