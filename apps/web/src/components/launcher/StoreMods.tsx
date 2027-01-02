import { cn } from "~/lib/utils";
import { useAppFlowyDetailMods } from "./AppFlowySurface";
import { useDBeaverDetailMods } from "./DBeaverSurface";
import { nativeDetailListings } from "./nativeDetailListings";
import { useStoreGet } from "./storeGet";
import { rankListingMods, STORE_NATIVE_MOD_APPS } from "./storeCatalogSearch";
import { useRouter } from "@tanstack/react-router";
import { installImportedMod } from "./ModInstallReview";
import { rankStore } from "@t3tools/shared/storeSearch";
import { firstPartyAppName, T3_APP_NAME } from "@agent-native/shell/appNames";
import { DiscoverSkeleton, ModRowsSkeleton } from "./StoreSkeleton";
import { ModBatchNotice, ModReopenNotice } from "./ModReopenNotice";
import { StoreActionButton } from "./StoreActionButton";
import { workspaceAppArtwork } from "@agent-native/shell";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { useGT, useMessages, T } from "gt-react";
import { ModInformation, starterBatchEntries, useModUninstall } from "../mods/ModsPage";
import { DiscoverGrid, HighlightGrid } from "./FeaturedRail";
import { StoreShare } from "./StoreShare";
import { type ModPromotion, isPromoTile, ModCard, ModCollection, promosFirst } from "./ModCard";
import { EditorRecommendation, editorRecommendations } from "./EditorRecommendations";
import { sidebarListing } from "./SidebarModCard";
import { ModScreenshot } from "./ModScreenshot";
import { RefreshCwIcon } from "lucide-react";
import {
  isValidElement,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../ui/button";
import { ModGetProgress } from "./ModGetProgress";
import { getStageLabel, useGetStages } from "./getProgress";
import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";
import { ModAction } from "./ModListing";
import { guestCrops, StoreModArt } from "./StoreModArt";
import {
  modStatus,
  discoverMods,
  storeStarterMods,
  isGuestStarter,
  starterAvailable,
} from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { formatWorkspaceModFailure } from "../mods/starterErrorDetail";
import { editorPatchIdea } from "./SourceModIdeas";
import {
  canGet,
  canLaunch,
  editors,
  openEditorMods,
  supportsStoreMods,
  t3App,
  useLibrary,
} from "./library";
import { hasLocalWebListings } from "./developerToolsCatalog";
import { hostModActions, useHostMods } from "./hostMods";
import { NativeModCard } from "./NativeMods";
import { isPending, useReviewedMods, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";
import {
  firstSetupNote,
  newerVersionNote,
  ReviewedAction,
  ReviewedGroupUndo,
} from "./ReviewedAction";
import { hasSource, hasT3, source } from "./sourceClient";
import { InstalledMod, orderedT3Mods, reviewedT3Id, reviewedT3Item, T3ModCard } from "./T3ModCard";
import { AppFilterPicker } from "./AppFilterPicker";
import { AppTile } from "./StoreArt";
import { appInstalledByMod } from "./InstallsAppNote";
import { MakeModButton } from "./MakeModButton";
import { nativeExternalDiscoveryMods, type NativeExternalAppId } from "./nativeExternalClient";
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
  return ordered.filter(({ kind, mod }) => {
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
  });
}

// Show only recognized patches that can be reviewed on this installation.
// Opening the Store must never trigger a network sync or install a mod.
export function StoreListings({
  children,
  shuffle,
}: {
  children: ReactNode;
  shuffle: <T>(items: readonly T[]) => readonly T[];
}) {
  const { catalog, reviewed, failed } = useSourceCatalog(hasT3);
  const gt = useGT();
  // Keep the cancel control in place for a Get started on this page.
  const [startedHere, setStartedHere] = useState<readonly string[]>([]);
  const picks = shuffle(
    featuredT3Mods(
      orderedT3Mods(catalog?.mods ?? []),
      catalog?.installedPatches ?? [],
      reviewed.items,
      startedHere,
    ),
  ).toSorted((a, b) => Number(b.rank === 0) - Number(a.rank === 0));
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
  const cards = picks.map(({ mod, kind }, index) => (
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
        featured={index < 2}
        installed={false}
        onSelect={() => void reviewed.install([reviewedT3Id(mod)])}
      />
    </div>
  ));
  const featured = loading ? (
    <DiscoverSkeleton appsFirst={appsFirst} />
  ) : catalog && picks.length ? (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <AppTile app={t3App} small />
        {gt`Mods for ${{ name: t3App.name }}`}
      </h2>
      <ModCollection>
        <ModReopenNotice appId={t3App.id} controller={reviewed} />
        <HighlightGrid>{cards.slice(0, 2)}</HighlightGrid>
        {cards.length > 2 && (
          <DiscoverGrid label={gt`Mods for ${{ name: t3App.name }}`}>{cards.slice(2)}</DiscoverGrid>
        )}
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
      {gt`You appear to be offline.`}
    </p>
  );
}

function NoModResults() {
  const gt = useGT();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {gt`No results found.`}
    </p>
  );
}

function ListingModCard({
  promotion,
  app,
  modId,
  name,
  summary,
  compact,
  requiresApp,
}: {
  readonly promotion?: ModPromotion | undefined;
  readonly app: (typeof editors)[number];
  readonly modId: string;
  readonly name: string;
  readonly summary: string;
  readonly compact: boolean;
  readonly requiresApp?: string | undefined;
}) {
  const { library } = useLibrary();
  const linked = useContext(StoreShare)?.mod === app.id + ":" + modId;
  const { status, error } = useHostMods(app.id, !!library.installed[app.id] || linked);
  return (
    <NativeModCard
      promotion={promotion}
      appId={app.id}
      appName={app.name}
      compact={compact}
      error={error}
      mod={{
        id: modId,
        name,
        summary,
        requiresApp,
        installed: status?.mods?.some((entry) => entry.id === modId && entry.enabled) ?? false,
        ...hostModActions(app.id, modId),
      }}
    />
  );
}

export function useListingModCards(listingMods: ReturnType<typeof rankListingMods>) {
  const { library } = useLibrary();
  const selected = useContext(StoreShare)?.mod;
  const readNative = (id: string) =>
    listingMods.some(
      ({ app, modId }) =>
        app.id === id && (!!library.installed[id] || selected === id + ":" + modId),
    );
  const appflowy = useAppFlowyDetailMods(readNative("appflowy"));
  const dbeaver = useDBeaverDetailMods(readNative("dbeaver"));
  return (
    { app, modId, name, summary }: (typeof listingMods)[number],
    compact: boolean,
    promotion?: ModPromotion,
  ) => {
    const detail = app.id === "appflowy" ? appflowy : app.id === "dbeaver" ? dbeaver : undefined;
    if (detail) {
      const mod = detail.mods.find((item) => item.id === modId);
      if (!mod)
        return detail.error ? (
          <p role="alert" key={app.id + ":" + modId}>
            {detail.error}
          </p>
        ) : null;
      return (
        <NativeModCard
          key={app.id + ":" + modId}
          appId={app.id}
          appName={app.name}
          compact={compact}
          promotion={promotion}
          mod={mod}
        />
      );
    }
    return (
      <div key={`${app.id}:${modId}`} className="min-w-0">
        <ListingModCard
          promotion={promotion}
          app={app}
          modId={modId}
          name={name}
          summary={summary}
          compact={compact}
          requiresApp={appInstalledByMod(app.id, library.installed)?.name}
        />
      </div>
    );
  };
}

type Spotlights = ReadonlyMap<string, () => ReactNode>;

function SourceList({
  spotlights,
  highlighted = [],
  empty,
  state,
  query,
  active,
  workspace,
  embedded = false,
  discover = false,
}: {
  readonly spotlights?: Spotlights | undefined;
  readonly highlighted?: readonly string[];
  empty?: ReactNode;
  workspace?: ReactNode;
  embedded?: boolean;
  discover?: boolean;
  state: ReturnType<typeof useSourceCatalog>;
  query: string;
  active: string;
}) {
  const { catalog, busy, library, refresh, offline, syncing, loading, failed, reviewed } = state;
  const router = useRouter();
  const gt = useGT();
  const m = useMessages();
  const stages = useGetStages();

  const title = gt`Source patches for ${{ name: t3App.name }}`;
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
    if (!supportsStoreMods(app.id) || nativeDetailListings.some((mod) => mod.appId === app.id))
      return [];
    // Some hosts expose the installable T3 mods before they have a local patch catalog.
    if (app.id === t3App.id && (!discover || catalog?.mods?.length)) return [];
    if (active !== "all" && active !== app.id) return [];
    if (!canLaunch(app) || !canGet(app) || active === "t3") return [];
    const items = reviewed.items.filter((i) => i.appId === app.id && !i.retired);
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
  const editorId = ({ item, fallbackId }: (typeof candidates)[number]) =>
    item ? sidebarListing(item).promoId : (fallbackId ?? "");
  const patches = rankStore(
    candidates.filter((row) => !highlighted.includes(editorId(row))),
    query,
    ({ app, name, summary }) => ({
      modFor: app.id,
      name,
      text: app.name + " " + summary,
    }),
  );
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
              aria-label={gt`Refresh ${{ appName: T3_APP_NAME }} mods`}
              onClick={() => refresh()}
            >
              <RefreshCwIcon className={loading || syncing ? "animate-spin" : ""} />
              <span className="hidden @lg:inline">
                {gt`Refresh ${{ appName: T3_APP_NAME }} mods`}
              </span>
            </Button>
          </div>
        )}
        {!embedded && !offline && !failed && (
          <T3CatalogStatus loading={(loading && !catalog) || syncing} />
        )}
        {!discover && noMatches && !loading && !syncing ? (empty ?? <NoModResults />) : null}
        {!embedded && <ModReopenNotice appId={t3App.id} controller={reviewed} />}
        {offline ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt`Could not refresh team mods. Check your connection and try again.`}
          </p>
        ) : null}
        {failed && (
          <p role="status" className="text-sm text-muted-foreground">
            {gt`Could not load ${{ appName: T3_APP_NAME }} mods. Refresh to try again.`}
          </p>
        )}
        {catalog && (
          <div
            className={cn(
              "grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2",
              active === "all" && "@5xl:grid-cols-3",
            )}
          >
            {ordered.map(({ mod, kind }) => {
              const props = {
                installed: catalog?.installedPatches?.includes(mod.patch) ?? false,
                onSelect: () =>
                  void installImportedMod(
                    { mod, title: mod.name, digest: reviewedT3Id(mod) },
                    router,
                  ),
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
              {gt`Previous page`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!catalog.nextPage || syncing || !!busy}
              onClick={() => refresh("next")}
            >
              {gt`Next page`}
            </Button>
          </div>
        ) : null}
      </section>
    ) : null;
  const recommendations = editors.flatMap((app) =>
    (active === "all" || active === app.id) && canLaunch(app) && supportsStoreMods(app.id)
      ? editorRecommendations(app.id, query, m).map((choice) => ({ app, choice }))
      : [],
  );
  const listingId = ({ app, modId }: { app: { id: string }; modId: string }) =>
    app.id + ":" + modId;
  const listingMods = rankListingMods(query, m, active).filter(
    (row) => !highlighted.includes(listingId(row)),
  );
  const selected = useContext(StoreShare)?.mod;
  const listingCard = useListingModCards(listingMods);
  function withArt<T>(items: readonly T[], id: (row: T) => string, render: (row: T) => ReactNode) {
    if (active !== "all")
      return promosFirst(
        items.map((row) => {
          const node = render(row);
          return {
            key: (isValidElement(node) && node.key) || id(row),
            promo: isPromoTile({ promoId: id(row) }),
            node,
          };
        }),
      );
    if (!spotlights?.size || items.length < 6) return items.map(render);
    const available = new Set(items.map(id));
    const picks = [...spotlights.keys()].filter((key) => available.has(key));
    const count = Math.min(Math.floor(picks.length / 2), Math.ceil(items.length / 12));
    if (!count) return items.map(render);
    const chosen = picks.slice(0, count * 2);
    // The selected listing renders detail in a portal. Keep its tile mounted for focus on Back.
    const rows = items
      .filter((row) => !chosen.includes(id(row)) || id(row) === selected)
      .map(render);
    const stride = rows.length / (count + 1);
    for (let i = count - 1; i >= 0; i--) {
      const pair = chosen.slice(i * 2, i * 2 + 2);
      rows.splice(
        2 * Math.floor(((i + 1) * stride) / 2),
        0,
        <div key={pair.join("/")} className="col-span-full py-2">
          <HighlightGrid>{pair.map((key) => spotlights.get(key)!())}</HighlightGrid>
        </div>,
      );
    }
    return rows;
  }
  function listingRows(items: typeof listingMods) {
    if (!items.length) return null;
    return (
      <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
        {withArt(items, listingId, (row) => listingCard(row, active === "all"))}
      </div>
    );
  }
  function editorRows(items: typeof patches, extras: typeof recommendations) {
    if (!items.length && !extras.length) return null;
    const noticeFor = new Map<string, (typeof items)[number]>();
    for (const row of items) {
      const current = noticeFor.get(row.app.id);
      if (!current || (!current.item?.canUndo && row.item?.canUndo)) noticeFor.set(row.app.id, row);
    }
    return (
      <>
        <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {withArt(items, editorId, (row) => {
            const { app, name, summary, item, fallbackId } = row;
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
                    active === "all" || (!!item && (item.installed || !!item.reopenRequired))
                  }
                  fallbackGallery={
                    listing?.capture && <ModScreenshot id={listing.capture} name={name} />
                  }
                  summary={listing?.summary || summary}
                  setupNote={
                    item &&
                    (firstSetupNote(item, gt, stage) ??
                      newerVersionNote(item, gt) ??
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
                        aria-label={gt`Open ${{ app: app.name }} for ${{ patch: name }}`}
                        onClick={() => void openEditorMods(app, undefined, router)}
                      >
                        {gt`Open`}
                      </Button>
                    )
                  }
                />
                {noticeFor.get(app.id) === row && (
                  <fieldset disabled={blocked} className="contents">
                    <ModReopenNotice
                      appId={app.id}
                      appName={app.name}
                      controller={reviewed}
                      undo={
                        item?.canUndo &&
                        !reviewed.error && (
                          <ReviewedGroupUndo
                            controller={reviewed}
                            appId={app.id}
                            appName={app.name}
                          />
                        )
                      }
                    />
                  </fieldset>
                )}
              </div>
            );
          })}
          {extras.map(({ app, choice }) => (
            <EditorRecommendation
              choice={choice}
              compact={active === "all" || items.length > 0}
              key={app.id + ":" + choice.mod.id}
              appId={app.id}
            />
          ))}
        </div>
      </>
    );
  }
  if (!grouped) {
    if (!t3 && !patches.length && !recommendations.length && !listingMods.length && !workspace) {
      return discover ? null : <div className="hidden only:block">{empty ?? <NoModResults />}</div>;
    }
    const rows = (
      <>
        {workspace}
        {t3}
        {editorRows(patches, recommendations)}
        {listingRows(listingMods)}
      </>
    );
    return discover ? <ModSearchResults>{rows}</ModSearchResults> : rows;
  }
  const installedRecommendations = recommendations.filter(({ app }) => library.installed[app.id]);
  const moreRecommendations = recommendations.filter(({ app }) => !library.installed[app.id]);
  const installed = patches.filter(({ app }) => library.installed[app.id]);
  const more = patches.filter(({ app }) => !library.installed[app.id]);
  const installedListings = listingMods.filter(({ app }) => library.installed[app.id]);
  const moreListings = listingMods.filter(({ app }) => !library.installed[app.id]);
  return (
    <>
      {workspace ||
      installed.length ||
      installedRecommendations.length ||
      installedListings.length ||
      t3Installed ? (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">{gt`For your apps`}</h2>
          {t3Installed ? t3 : null}
          {editorRows(installed, installedRecommendations)}
          {listingRows(installedListings)}
          {workspace}
        </section>
      ) : null}
      {more.length ||
      moreRecommendations.length ||
      moreListings.length ||
      (hasT3 && !t3Installed) ? (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">{gt`Discover more mods`}</h2>
          {!t3Installed ? t3 : null}
          {editorRows(more, moreRecommendations)}
          {listingRows(moreListings)}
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
  const blocked = !mods.ready || !starterAvailable(mod.id, mods);
  const disabled = blocked || mods.saving;
  const status = modStatus(mods.state, mod.id);
  const name = m(mod.title);
  const activity = mods.activity?.find((entry) => entry.id === mod.id);
  useStoreGet(
    mod.id,
    !blocked && !activity && status === "available" ? () => mods.queueInstall(mod.id) : undefined,
  );
  return activity?.phase === "queued" ? (
    <ModGetProgress
      appId={mod.appCatalogId}
      modId={mod.id}
      label={gt`Queued`}
      name={name}
      onCancel={() => mods.cancelQueued(mod.id)}
    />
  ) : activity?.phase === "saving" ? (
    <ModGetProgress
      appId={mod.appCatalogId}
      modId={mod.id}
      label={activity.status === "installed" ? gt`Installing…` : gt`Updating…`}
      name={name}
    />
  ) : activity?.phase === "failed" &&
    activity.status !== "installed" &&
    (!mods.error || isGuestStarter(mod.id)) ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span role="status" className="text-xs text-destructive">
        {gt`Could not save`}
      </span>
      <StoreActionButton
        installed={false}
        aria-label={gt`Retry ${{ name }}`}
        disabled={disabled}
        onClick={() => void mods.change(mod.id, activity.status)}
      >
        {gt`Retry`}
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
      <h2 className="text-lg font-semibold tracking-tight">{gt`Mods`}</h2>
      {children}
    </section>
  );
}

export type ModListPosition = { filter: string; height: number };

export function BuiltInMods({
  restore,
  discover,
  header,
  empty,
  spotlights,
  highlighted = [],
  sidebar = false,
  children,
  onManage,
  query,
  catalogId,
  store = false,
}: {
  readonly restore?: ModListPosition | undefined;
  readonly spotlights?: Spotlights | undefined;
  readonly highlighted?: readonly string[];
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
  const [filter, setFilter] = useState(restore?.filter ?? sharing?.filter ?? "all");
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
        (editorRecommendations(app.id).length ||
          catalog?.editorPatches?.includes(app.id) ||
          sourceState.reviewed.items.some((i) => i.appId === app.id && !i.retired)) &&
        canLaunch(app) &&
        canGet(app) &&
        editorPatchIdea(app.id)
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      } else if (
        STORE_NATIVE_MOD_APPS.includes(app.id as NativeExternalAppId) &&
        canLaunch(app) &&
        nativeExternalDiscoveryMods(app.id).length
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      } else if (
        (hasLocalWebListings(app.id) || nativeDetailListings.some((mod) => mod.appId === app.id)) &&
        canGet(app) &&
        canLaunch(app)
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      }
    }
  }
  const active = discover ? "all" : (catalogId ?? (apps.has(filter) ? filter : "all"));
  // A selected promo uses its normal listing to render detail and run Get.
  const promoted =
    active === "all" && !query ? highlighted.filter((id) => id !== sharing?.mod) : [];
  const catalog = rankStarterMods(discoverMods(active, available), query, m).filter(
    (mod) => !promoted.includes(mod.id),
  );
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
  const compact = (mod: (typeof catalog)[number]) =>
    active === "all" || (sidebar && modStatus(mods.state, mod.id) !== "available");
  const modCard = (mod: (typeof catalog)[number], batchRow = false) => {
    const status = modStatus(mods.state, mod.id);
    const name = m(mod.title);
    return (
      <ModCard
        key={mod.id}
        batchRow={batchRow}
        sidebar={sidebar}
        grouped={grouped && !!workspaceAppArtwork(mod.appCatalogId)}
        appId={mod.appCatalogId}
        promoId={mod.id}
        compact={compact(mod)}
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
  const starterBatch = starterBatchEntries(mods.activity, mods.state, catalog, m, (mod) =>
    modCard(mod, true),
  );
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
            gt`Read-only`
          ) : mods.checking || !mods.resolved ? (
            gt`Checking…`
          ) : (
            <T>No mods yet.</T>
          )}
        </p>
      ) : null}
      {mods.error && (!catalog.length || catalog.some((mod) => !isGuestStarter(mod.id))) ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          <span className="min-w-0 flex-1">
            {mods.error === "sign-in-required" ? (
              <T>Sign in to the app to manage its mods.</T>
            ) : (
              <>
                <T>Could not check workspace mods.</T>{" "}
                {formatWorkspaceModFailure(m, mods.errorFailure)}
              </>
            )}
          </span>
          <Button size="sm" variant="outline" disabled={mods.checking} onClick={mods.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : null}
      {grouped ? (
        groups.map(([id, mods]) => (
          <div key={id} className="space-y-1">
            <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              {id === "other" ? null : appIcon(id, "size-5 rounded-md")}
              {id === "other" ? gt`Other apps` : apps.get(id)}
            </h3>
            <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
              {mods.map((mod) => modCard(mod))}
            </div>
          </div>
        ))
      ) : (
        <div className="grid min-w-0 gap-x-6 gap-y-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {active === "all"
            ? catalog.map((mod) => modCard(mod))
            : promosFirst(
                catalog.map((mod) => ({
                  key: mod.id,
                  promo: isPromoTile({ promoId: mod.id, compact: compact(mod) }),
                  node: modCard(mod),
                })),
              )}
        </div>
      )}
    </section>
  );
  if (!store)
    return catalog.length || catalogId ? <ModCollection>{workspace}</ModCollection> : null;
  const results = showSource ? (
    <SourceList
      spotlights={active === "all" && !query ? spotlights : undefined}
      highlighted={promoted}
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
  // Cancelling Get can remove pending rows before the local catalog returns.
  // Keep the scroll range until the live rows replace them.
  const minHeight =
    hasSource && sourceState.loading && restore?.filter === filter ? restore.height : undefined;
  return (
    <div
      className="space-y-6 data-restoring:[overflow-anchor:none]"
      data-store-filter={active}
      data-restoring={minHeight ? "" : undefined}
      style={{ minHeight }}
    >
      {!catalogId && (
        <div className="flex flex-wrap items-center justify-between gap-2 group-has-[[data-store-mod]]/store-mods:hidden">
          <AppFilterPicker
            value={active}
            apps={apps}
            variant="ghost"
            icon={(id) => appIcon(id, "size-5 rounded-md")}
            onChange={(value) => {
              sharing?.clearMod();
              setFilter(value);
            }}
          />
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
  readonly restore?: ModListPosition | undefined;
  readonly spotlights?: Spotlights | undefined;
  readonly highlighted?: readonly string[];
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
