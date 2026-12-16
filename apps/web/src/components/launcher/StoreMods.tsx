import { DiscoverSkeleton } from "./StoreSkeleton";
import { ModReopenNotice } from "./ModReopenNotice";
import { workspaceAppArtwork } from "@agent-native/shell";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { useGT, useMessages, T } from "gt-react";
import { ModDetail, useModUninstall } from "../mods/ModsPage";
import { Sheet, SheetPopup } from "../ui/sheet";
import { RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, InlineButton } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ReviewedProgress } from "./ReviewedProgress";
import { hiddenFromStore, modHiddenFromStore } from "./storeHidden";
import { ModAction, ModListing } from "./ModListing";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { modStatus, discoverMods } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { editorPatchIdea } from "./SourceModIdeas";
import {
  acquire,
  canLaunch,
  editors,
  hasMacTools,
  openEditorMods,
  selectSourceMod,
  t3App,
  useLibrary,
} from "./library";
import { useReviewedMods, type ReviewedMod } from "./useReviewedMods";
import { ReviewedAction, ReviewedGroupUndo } from "./ReviewedAction";
import { hasT3, source } from "./sourceClient";
import { InboxPreview } from "./InboxPreview";
import { orderedT3Mods, reviewedT3Item, T3ModCard } from "./T3ModCard";
import { ModPreviewNote } from "./StoreCapability";
import { AppTile } from "./StoreArt";
type LocalCatalog = Awaited<ReturnType<typeof source>>;
// Window-local artwork and copy only. Never replay cached actions or installation state.
let lastMods: LocalCatalog["mods"];
function remember(result: LocalCatalog) {
  if (result.base) lastMods = result.mods;
  return result;
}
function useSourceCatalog(enabled: boolean) {
  const { busy, library } = useLibrary();
  const [previous] = useState(() => lastMods);
  const [current, setCatalog] = useState<LocalCatalog | "error" | null>(null);
  const installer = useReviewedMods(
    enabled && (!hasT3 || !!(previous || (current && current !== "error" && current.base))),
  );
  const loading = hasT3 && current === null;
  const failed = current === "error";
  // An idle snapshot from a previous visit cannot authorize actions during a read.
  const reviewed = (loading || failed) && !installer.busy ? { ...installer, items: [] } : installer;
  // Resume the installer's own polling independently of a delayed local catalog.
  // Only exact base + patch matches can use that live snapshot.
  const resumed =
    (loading || failed) && reviewed.busy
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
// Show only recognized patches that can be reviewed on this installation.
// Opening the Store must never trigger a network sync or install a mod.
export function StoreListings({ children }: { children: ReactNode }) {
  const { catalog, busy, reviewed, failed } = useSourceCatalog(hasT3);
  const gt = useGT();
  const picks = orderedT3Mods(catalog?.mods ?? [])
    .filter(({ kind }) => guestCrops.has(kind) || kind === "agent-inbox")
    .slice(0, 3);
  const loading =
    hasT3 && ((!catalog && !failed) || (!!catalog?.base && !!picks.length && !!reviewed.loading));
  // Never insert Add buttons over a visible app row. If local reads stall,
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
      {picks.some(({ mod }) => reviewedT3Item(mod, reviewed)) && <ModPreviewNote />}
      <fieldset
        disabled={!!busy || !!reviewed.error}
        className="grid min-w-0 gap-x-9 gap-y-3 @2xl:grid-cols-2 disabled:opacity-60"
      >
        {picks.map(({ mod, kind }) => (
          <div key={mod.name + mod.patch} className="@container">
            <T3ModCard
              reviewed={reviewed}
              kind={kind}
              mod={mod}
              featured={guestCrops.has(kind)}
              installed={catalog.installedPatches?.includes(mod.patch) ?? false}
              onSelect={() => void acquire(t3App, "open").then(() => selectSourceMod(mod))}
            />
          </div>
        ))}
      </fieldset>
      {!reviewed.error && (
        <ReviewedGroupUndo
          controller={reviewed}
          appId={t3App.id}
          hasVisibleMember={() => picks.some(({ mod }) => reviewedT3Item(mod, reviewed)?.canUndo)}
        />
      )}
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
  if (!loading && online) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {loading ? gt("Loading mods…") : gt("You appear to be offline.")}
    </p>
  );
}

function SourceList({
  state,
  query,
  active,
  workspace,
  embedded = false,
}: {
  workspace?: ReactNode;
  embedded?: boolean;
  state: ReturnType<typeof useSourceCatalog>;
  query: string;
  active: string;
}) {
  const { catalog, busy, library, refresh, offline, syncing, loading, failed, reviewed } = state;
  const gt = useGT();
  const m = useMessages();

  const title = gt("Source patches for {name}", { name: t3App.name });
  const results = (catalog?.mods ?? []).filter((mod) =>
    [title, mod.name, mod.instructions].join(" ").toLowerCase().includes(query),
  );
  const paged = catalog?.nextPage || catalog?.previousPage;
  const ordered = orderedT3Mods(results);
  const showT3Preview =
    !embedded &&
    (active === "all" || active === "t3") &&
    ordered.some(({ mod }) => reviewedT3Item(mod, reviewed));
  const paired = ordered.filter(({ kind }) => guestCrops.has(kind)).length > 1;
  const editorIds = catalog?.editorPatches;
  const patches = editors.flatMap<{
    app: (typeof editors)[number];
    name: string;
    summary: string;
    item: ReviewedMod | undefined;
  }>((app) => {
    if (app.id === t3App.id) return [];
    if (active !== "all" && active !== app.id) return [];
    if (!canLaunch(app) || active === "t3") return [];
    const items = reviewed.items.filter((i) => i.appId === app.id);
    if (items.length)
      return items
        .filter((i) => [app.name, i.name, i.description].join(" ").toLowerCase().includes(query))
        .map((item) => ({ app, name: item.name, summary: item.description, item }));
    if (!editorIds?.includes(app.id)) return [];
    const idea = editorPatchIdea(app.id);
    if (!idea) return [];
    const name = m(idea.name);
    const summary = m(idea.patchSummary);
    if (![app.name, name, summary].join(" ").toLowerCase().includes(query)) return [];
    return [{ app, name, summary: summary ?? "", item: undefined }];
  });
  const noMatches = !!query && !results.length && !failed && !offline;
  // Keep Refresh reachable on an empty store without crowding matches from other sections.
  const fallback = noMatches && !paged && !title.toLowerCase().includes(query);
  const t3Installed = hasT3 && !!library.installed[t3App.id];
  const grouped = active === "all" && !query;
  const t3 =
    hasT3 && (active === "all" || active === "t3") ? (
      <section className={fallback ? "hidden space-y-4 only:block" : "space-y-4"}>
        <div className="flex items-center gap-2">
          <AppTile app={t3App} small />
          <h2 className="mr-auto text-lg font-semibold tracking-tight">{t3App.name}</h2>
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={loading || syncing || !!busy}
            aria-label={gt("Refresh T3 mods")}
            title={gt("Refresh T3 mods")}
            onClick={() => refresh()}
          >
            <RefreshCwIcon className={loading || syncing ? "animate-spin" : ""} />
            <span className="hidden @lg:inline">{gt("Refresh T3 mods")}</span>
          </Button>
        </div>
        {!t3Installed &&
        !reviewed.items.some((item) => item.appId === t3App.id) &&
        results.length ? (
          <p className="text-sm text-muted-foreground">
            {gt("Get downloads T3 and opens the selected mod for review.")}
          </p>
        ) : null}
        {!embedded && !offline && !failed && (
          <T3CatalogStatus loading={(loading && !catalog) || syncing} />
        )}
        {noMatches && !loading && !syncing ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("No results found.")}
          </p>
        ) : null}
        {!embedded && <ModReopenNotice appId={t3App.id} items={reviewed.items} />}
        {showT3Preview && <ModPreviewNote />}
        {offline ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("Could not refresh team mods. Check your connection and try again.")}
          </p>
        ) : null}
        {failed && (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Could not load T3 mods. Refresh to try again.</T>
          </p>
        )}
        {catalog && (
          <fieldset
            disabled={!!busy || syncing || !!reviewed.error}
            className="grid min-w-0 gap-x-9 @2xl:grid-cols-2 disabled:opacity-60"
          >
            {ordered.map(({ mod, kind }) => {
              const props = {
                installed: catalog?.installedPatches?.includes(mod.patch) ?? false,
                onSelect: () => void acquire(t3App, "open").then(() => selectSourceMod(mod)),
              };
              const key = mod.name + mod.patch;
              if (kind === "inbox" || kind === "sidebar") {
                return <InboxPreview key={key} kind={kind} {...props} />;
              }
              if (guestCrops.has(kind)) {
                return (
                  <div key={key} className={paired ? "@container" : "@container col-span-full"}>
                    <T3ModCard reviewed={reviewed} kind={kind} mod={mod} featured {...props} />
                  </div>
                );
              }
              return <T3ModCard reviewed={reviewed} kind={kind} key={key} mod={mod} {...props} />;
            })}
          </fieldset>
        )}
        {!embedded && !reviewed.error && (
          <ReviewedGroupUndo
            controller={reviewed}
            appId={t3App.id}
            hasVisibleMember={() =>
              ordered.some(({ mod }) => reviewedT3Item(mod, reviewed)?.canUndo)
            }
          />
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
  function editorRows(items: typeof patches) {
    if (!items.length) return null;
    return (
      <>
        {!showT3Preview && items.some(({ item }) => item) && <ModPreviewNote />}
        <fieldset disabled={!!reviewed.error} className="grid min-w-0 gap-x-9 @2xl:grid-cols-2">
          {items.map(({ app, name, summary, item }) => (
            <article key={item?.id ?? app.id} className="min-w-0 space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <AppTile app={app} small />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">{app.name}</p>
                  <h3 className="text-sm font-semibold wrap-anywhere">{name}</h3>
                  <p className="line-clamp-1 mt-1 text-xs leading-4 text-muted-foreground">
                    {summary}
                  </p>
                </div>
                {item ? (
                  <ReviewedAction item={item} controller={reviewed} />
                ) : (
                  <Button
                    size="sm-pill"
                    variant="secondary"
                    disabled={!!busy}
                    aria-label={gt("Open {app} for {patch}", { app: app.name, patch: name })}
                    onClick={() => void openEditorMods(app)}
                  >
                    {app.url || library.installed[app.id]
                      ? gt("Open")
                      : gt("Get {app}", { app: app.name })}
                  </Button>
                )}
              </div>
              <ModReopenNotice appId={app.id} />
            </article>
          ))}
        </fieldset>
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
  if (!grouped)
    return (
      <>
        {workspace}
        {t3}
        {editorRows(patches)}
        {!t3 && !patches.length && !workspace ? (
          <p role="status" className="hidden text-sm text-muted-foreground only:block">
            {gt("No results found.")}
          </p>
        ) : null}
      </>
    );
  const installed = patches.filter(({ app }) => library.installed[app.id]);
  const more = patches.filter(({ app }) => !library.installed[app.id]);
  return (
    <>
      {workspace || installed.length || t3Installed ? (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">{gt("For your apps")}</h2>
          {t3Installed ? t3 : null}
          {editorRows(installed)}
          {workspace}
        </section>
      ) : null}
      {more.length || (hasT3 && !t3Installed) ? (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">{gt("Discover more mods")}</h2>
          {!t3Installed ? t3 : null}
          {editorRows(more)}
        </section>
      ) : null}
    </>
  );
}
export function BuiltInMods({
  children,
  onManage,
  query,
  catalogId,
  store = false,
}: {
  readonly children?: ((active: string) => ReactNode) | undefined;
  readonly store?: boolean;
  readonly catalogId?: string | undefined;
  readonly onManage?: () => void;
  readonly query: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const mods = useStarterModInstaller({ observe: true });
  const uninstall = useModUninstall(mods.change);
  const [preview, setPreview] = useState<string | null>(null);
  const blocked = !mods.ready || !mods.resolved || mods.checking || !!mods.error;
  const disabled = blocked || mods.saving;
  const [filter, setFilter] = useState("all");
  const available = discoverMods("all").filter(
    (item) =>
      (!store || !modHiddenFromStore(item)) &&
      (!item.requiresCatalog || (mods.resolved && mods.available?.some((id) => id === item.id))),
  );
  const apps = new Map(
    available
      .filter((item) => !store || !hiddenFromStore(item.appCatalogId))
      .map((item) => [item.appCatalogId, m(item.appName)]),
  );
  const sourceState = useSourceCatalog(store && hasMacTools);
  const sourceApps = new Map<string, (typeof editors)[number]>();
  if (hasMacTools) {
    if (hasT3) apps.set("t3", t3App.name);
    const catalog = sourceState.catalog;
    for (const app of editors) {
      if (app.id === t3App.id) continue;
      if (
        (catalog?.editorPatches?.includes(app.id) ||
          sourceState.reviewed.items.some((i) => i.appId === app.id)) &&
        canLaunch(app) &&
        editorPatchIdea(app.id)
      ) {
        apps.set(app.id, app.name);
        sourceApps.set(app.id, app);
      }
    }
  }
  const active = catalogId ?? (apps.has(filter) ? filter : "all");
  const catalog = discoverMods(active, available).filter((item) =>
    [m(item.title), m(item.appName), m(item.tagline)].join(" ").toLowerCase().includes(query),
  );
  const detail = catalog.find((mod) => mod.id === preview);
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
    <Button variant="outline" size="sm" onClick={onManage}>
      <T>Manage installed mods</T>
    </Button>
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
      {mods.error &&
      !(
        mods.error === "sign-in-required" &&
        !mods.activity?.length &&
        !mods.errorDuringSave &&
        store &&
        showSource &&
        active === "all"
      ) ? (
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
      <div
        className={
          store ? "grid gap-x-9 @2xl:grid-cols-2" : "grid gap-5 @md:grid-cols-2 @3xl:grid-cols-3"
        }
      >
        {catalog.map((mod) => {
          const status = modStatus(mods.state, mod.id);
          const name = m(mod.title);
          const activity = mods.activity?.find((entry) => entry.id === mod.id);
          const action =
            activity?.phase === "queued" ? (
              <ReviewedProgress
                label={gt("Queued")}
                name={name}
                onCancel={() => mods.cancelQueued(mod.id)}
              />
            ) : activity?.phase === "saving" ? (
              <ReviewedProgress
                label={activity.status === "installed" ? gt("Installing…") : gt("Updating…")}
                name={name}
              />
            ) : activity?.phase === "failed" && !mods.error ? (
              <div className="flex items-center gap-2">
                <span role="status" className="text-xs text-muted-foreground">
                  {gt("Could not save")}
                </span>
                <Button
                  size="sm-pill"
                  variant="outline"
                  aria-label={gt("Retry {name}", { name })}
                  disabled={disabled}
                  onClick={() => void mods.change(mod.id, activity.status)}
                >
                  {gt("Retry")}
                </Button>
              </div>
            ) : catalogId && status === "available" ? (
              <Button
                variant="secondary"
                size="sm-pill"
                aria-label={gt("Preview {name}", { name: m(mod.title) })}
                onClick={() => setPreview(mod.id)}
              >
                {gt("Preview")}
              </Button>
            ) : (
              <>
                {activity?.phase === "done" &&
                  activity.status === status &&
                  status !== "available" && (
                    <span role="status" className="text-xs text-muted-foreground">
                      {status === "installed" ? gt("Installed") : gt("Paused")}
                    </span>
                  )}
                <ModAction
                  name={name}
                  pause={status !== "available"}
                  installed={status === "installed"}
                  disabled={store && status === "available" ? blocked : disabled}
                  onChange={(v) => {
                    if (store && status === "available") mods.queueInstall(mod.id);
                    else void mods.change(mod.id, v ? "installed" : "paused");
                  }}
                />
              </>
            );
          if (store)
            return (
              <ModListing
                key={mod.id}
                name={m(mod.title)}
                summary={gt("{app} · {tagline}", { app: m(mod.appName), tagline: m(mod.tagline) })}
                icon={appIcon(mod.appCatalogId, "size-11 rounded-xl shadow-xs")}
                action={action}
                onSelect={() => setPreview(mod.id)}
              />
            );
          return (
            <article key={mod.id} className="min-w-0 space-y-2">
              <button
                type="button"
                onClick={() => setPreview(mod.id)}
                className="relative block w-full rounded-xl"
                aria-label={gt("View {name}", { name: m(mod.title) })}
              >
                <StoreModArt modId={mod.id} name={m(mod.title)} />
                <img
                  alt=""
                  src={workspaceAppArtwork(mod.appCatalogId) ?? brandArt}
                  className="absolute right-2 bottom-2 size-10 rounded-xl bg-background p-0.5 shadow-md"
                />
              </button>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">
                    {gt("Requires {app}", { app: m(mod.appName) })}
                  </p>
                  <h3 className="font-semibold">
                    <InlineButton
                      onClick={() => setPreview(mod.id)}
                      className="text-left [--inline-button-white-space:normal]"
                    >
                      {m(mod.title)}
                    </InlineButton>
                  </h3>
                </div>
                {action}
              </div>
              <p className="text-sm text-muted-foreground">{m(mod.tagline)}</p>
            </article>
          );
        })}
      </div>
      <Sheet
        open={!!detail}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        <SheetPopup>
          {detail ? (
            <ModDetail
              mod={detail}
              status={modStatus(mods.state, detail.id)}
              readOnly={disabled}
              change={(status) => void mods.change(detail.id, status)}
              uninstall={() => void uninstall(detail)}
            />
          ) : null}
        </SheetPopup>
      </Sheet>
    </section>
  );
  if (!store) return catalog.length || catalogId ? workspace : null;
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <Select value={active} onValueChange={(value) => value && setFilter(value)}>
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
        {manage}
      </div>
      <div className="space-y-9">
        {showSource ? (
          <SourceList
            query={query}
            state={sourceState}
            active={active}
            workspace={catalog.length ? workspace : null}
          />
        ) : catalog.length ? (
          workspace
        ) : (
          <p role="status" className="hidden text-sm text-muted-foreground only:block">
            {gt("No results found.")}
          </p>
        )}
        {children?.(active)}
      </div>
    </div>
  );
}
export function StoreMods({
  children,
  onManage,
  query,
}: {
  readonly onManage: () => void;
  readonly query: string;
  readonly children?: ((active: string) => ReactNode) | undefined;
}) {
  return (
    <BuiltInMods store onManage={onManage} query={query}>
      {children}
    </BuiltInMods>
  );
}
