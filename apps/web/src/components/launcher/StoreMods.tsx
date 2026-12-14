import { useGT, useMessages, T } from "gt-react";
import { ModDetail, useModUninstall } from "../mods/ModsPage";
import { Sheet, SheetPopup } from "../ui/sheet";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, InlineButton } from "../ui/button";
import { ModAction } from "./ModListing";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { modStatus, discoverMods } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { editorPatchIdea } from "./SourceModIdeas";
import {
  acquire,
  canLaunch,
  editors,
  openEditorMods,
  selectSourceMod,
  t3App,
  useLibrary,
} from "./library";
import { hasT3, source } from "./sourceClient";
import { InboxPreview } from "./InboxPreview";
import { orderedT3Mods, T3ModCard } from "./T3ModCard";
import { AppTile } from "./StoreArt";
export function SourceMods({
  query,
  includeEditors = false,
}: {
  readonly query: string;
  readonly includeEditors?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const { busy, library } = useLibrary();
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof source>> | "error" | null>(null);
  const loading = catalog === null;
  const [syncing, setSyncing] = useState(false);
  const [offline, setOffline] = useState(false);
  function refresh(page?: "next" | "previous") {
    if (syncing || busy || loading) return;
    if (catalog === "error") {
      setCatalog(null);
      return;
    }
    setSyncing(true);
    setOffline(false);
    void source({ action: "sync", ...(page && { page }) }).then(
      (result) => {
        setCatalog(result);
        setSyncing(false);
      },
      () => {
        setOffline(true);
        setSyncing(false);
      },
    );
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The store can stay mounted behind the native editor while saved mods change.
  useEffect(() => {
    function invalidate() {
      setCatalog(null);
    }
    window.addEventListener("launcher-mods-changed", invalidate);
    window.addEventListener("launcher-source-updated", invalidate);
    return () => {
      window.removeEventListener("launcher-mods-changed", invalidate);
      window.removeEventListener("launcher-source-updated", invalidate);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Local catalog reads never sync over the network.
  useEffect(() => {
    if (!loading) return;
    let current = true;
    void source({ action: "catalog" }).then(
      (result) => {
        if (current) setCatalog(result);
      },
      () => {
        if (current) setCatalog("error");
      },
    );
    return () => {
      current = false;
    };
  }, [loading]);

  const title = gt("Source patches for {name}", { name: t3App.name });
  const results =
    catalog && catalog !== "error"
      ? (catalog.mods ?? []).filter((mod) =>
          [title, mod.name, mod.instructions].join(" ").toLowerCase().includes(query),
        )
      : [];
  const paged = catalog && catalog !== "error" && (catalog.nextPage || catalog.previousPage);
  const ordered = orderedT3Mods(results);
  const paired = ordered.filter(({ kind }) => guestCrops.has(kind)).length > 1;
  const editorIds =
    includeEditors && catalog && catalog !== "error" ? catalog.editorPatches : undefined;
  const patches = editors.flatMap((app) => {
    if (!editorIds?.includes(app.id) || !canLaunch(app)) return [];
    const idea = editorPatchIdea(app.id);
    if (!idea) return [];
    const name = m(idea.name);
    const summary = m(idea.patchSummary);
    if (![app.name, name, summary].join(" ").toLowerCase().includes(query)) return [];
    return [{ app, name, summary }];
  });
  const noMatches = !!query && !results.length && catalog !== "error" && !offline;
  // Keep Refresh reachable on an empty store without crowding matches from other sections.
  const fallback = noMatches && !paged && !title.toLowerCase().includes(query);
  return (
    <>
      <section className={fallback ? "hidden space-y-4 only:block" : "space-y-4"}>
        <div className="flex items-center gap-2">
          <AppTile app={t3App} small />
          <h2 className="mr-auto text-lg font-semibold tracking-tight">{title}</h2>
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
        {noMatches && !loading && !syncing ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("No results found.")}
          </p>
        ) : null}
        {offline ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt("Could not refresh team mods. Check your connection and try again.")}
          </p>
        ) : null}
        {catalog === "error" ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Could not load T3 mods. Refresh to try again.</T>
          </p>
        ) : (
          <fieldset
            disabled={!!busy || syncing}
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
                    <T3ModCard kind={kind} mod={mod} featured {...props} />
                  </div>
                );
              }
              return <T3ModCard kind={kind} key={key} mod={mod} {...props} />;
            })}
          </fieldset>
        )}
        {catalog && catalog !== "error" && paged ? (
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
      {patches.length ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">{gt("Editor source patches")}</h2>
          <div className="grid gap-x-9 @2xl:grid-cols-2">
            {patches.map(({ app, name, summary }) => (
              <article key={app.id} className="flex min-w-0 items-center gap-3 py-3">
                <AppTile app={app} small />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">{app.name}</p>
                  <h3 className="text-sm font-semibold">{name}</h3>
                  <p className="mt-1 text-xs leading-4 text-muted-foreground">{summary}</p>
                </div>
                <Button
                  size="sm-pill"
                  variant="secondary"
                  disabled={!!busy}
                  aria-label={gt("Open {app} for {patch}", { app: app.name, patch: name })}
                  onClick={() => void openEditorMods(app)}
                >
                  {app.url || library.installed[app.id] ? gt("Open") : gt("Get app")}
                </Button>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
export function BuiltInMods({
  onManage,
  query,
  catalogId,
}: {
  readonly catalogId?: string | undefined;
  readonly onManage: () => void;
  readonly query: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const mods = useStarterModInstaller({ observe: true });
  const uninstall = useModUninstall(mods.change);
  const [preview, setPreview] = useState<string | null>(null);
  const disabled = !mods.ready || !mods.resolved || mods.saving || mods.checking || !!mods.error;
  const catalog = discoverMods(catalogId ?? "all").filter(
    (item) =>
      (!item.requiresCatalog || (mods.resolved && mods.available?.some((id) => id === item.id))) &&
      [m(item.title), m(item.appName), m(item.tagline)].join(" ").toLowerCase().includes(query),
  );
  const detail = catalog.find((mod) => mod.id === preview);
  if (!catalog.length && !catalogId) return null;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">
          <T>Workspace options</T>
        </h2>
        <Button variant="outline" size="sm" onClick={onManage}>
          <T>Manage installed mods</T>
        </Button>
      </div>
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
      <div className="grid gap-5 @md:grid-cols-2 @3xl:grid-cols-3">
        {catalog.map((mod) => (
          <article key={mod.id} className="min-w-0 space-y-2">
            <button
              type="button"
              onClick={() => setPreview(mod.id)}
              className="block w-full rounded-xl"
              aria-label={gt("View {name}", { name: m(mod.title) })}
            >
              <StoreModArt modId={mod.id} name={m(mod.title)} />
            </button>
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">{m(mod.appName)}</p>
                <h3 className="font-semibold">
                  <InlineButton
                    onClick={() => setPreview(mod.id)}
                    className="text-left [--inline-button-white-space:normal]"
                  >
                    {m(mod.title)}
                  </InlineButton>
                </h3>
              </div>
              {catalogId && modStatus(mods.state, mod.id) === "available" ? (
                <Button
                  variant="secondary"
                  size="sm-pill"
                  aria-label={gt("Preview {name}", { name: m(mod.title) })}
                  onClick={() => setPreview(mod.id)}
                >
                  {gt("Preview")}
                </Button>
              ) : (
                <ModAction
                  name={m(mod.title)}
                  pause={modStatus(mods.state, mod.id) !== "available"}
                  installed={modStatus(mods.state, mod.id) === "installed"}
                  disabled={disabled}
                  onChange={(v) => void mods.change(mod.id, v ? "installed" : "paused")}
                />
              )}
            </div>
            <p className="text-sm text-muted-foreground">{m(mod.tagline)}</p>
          </article>
        ))}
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
}
export function StoreMods({
  onManage,
  query,
}: {
  readonly onManage: () => void;
  readonly query: string;
}) {
  return (
    <div className="space-y-9">
      {hasT3 ? <SourceMods includeEditors query={query} /> : null}
      <BuiltInMods onManage={onManage} query={query} />
    </div>
  );
}
