import { useGT, useMessages, T } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { Button } from "../ui/button";
import { ModAction } from "./ModListing";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import { modStatus } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import {
  acquire,
  canLaunch,
  designMods,
  editors,
  isNativeApp,
  selectSourceMod,
  t3App,
  toggleMod,
  useLibrary,
} from "./library";
import { hasT3, source } from "./sourceClient";
import { T3ModCard } from "./T3ModCard";
import { ModArt, AppTile } from "./StoreArt";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
export function EditorMods({ app }: { readonly app: ArtcraftApp }) {
  const { library, busy } = useLibrary();
  const install = library.installed[app.id];
  const m = useMessages();
  return (
    <div className="grid gap-5 @md:grid-cols-2 @3xl:grid-cols-3">
      {designMods.map((mod) => {
        const installed = install?.mods.includes(mod.id) ?? false;
        return (
          <article key={mod.id} className="space-y-2">
            <ModArt id={mod.id} />
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">{m(mod.name)}</h3>
              <ModAction
                name={m(mod.name)}
                disabled={!!busy || !canLaunch(app)}
                installed={installed}
                onChange={(v) => {
                  if (!install) void acquire(app, "get", mod.id);
                  else toggleMod(app.id, mod.id, v);
                }}
              />
            </div>
            <p className="text-sm text-muted-foreground">{m(mod.summary)}</p>
          </article>
        );
      })}
    </div>
  );
}
export function SourceMods({ query }: { readonly query: string }) {
  const gt = useGT();
  const { busy } = useLibrary();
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

  const title = gt("Mods for {name}", { name: t3App.name });
  const results =
    catalog && catalog !== "error"
      ? (catalog.mods ?? []).filter((mod) =>
          [title, mod.name, mod.instructions].join(" ").toLowerCase().includes(query),
        )
      : [];
  const paged = catalog && catalog !== "error" && (catalog.nextPage || catalog.previousPage);
  const noMatches = !!query && !results.length && catalog !== "error" && !offline;
  // Keep Refresh reachable on an empty store without crowding matches from other sections.
  const fallback = noMatches && !paged && !title.toLowerCase().includes(query);
  return (
    <section className={fallback ? "hidden space-y-4 only:block" : "space-y-4"}>
      <div className="flex items-center gap-2">
        <AppTile app={t3App} small />
        <h2 className="mr-auto text-lg font-semibold tracking-tight">{title}</h2>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          disabled={loading || syncing || !!busy}
          aria-label={gt("Refresh T3 mods")}
          title={gt("Refresh T3 mods")}
          onClick={() => refresh()}
        >
          <RefreshCwIcon className={loading || syncing ? "animate-spin" : ""} />
        </Button>
      </div>
      {noMatches && !loading && !syncing ? (
        <p role="status" className="text-sm text-muted-foreground">
          {gt("No results found.")}
        </p>
      ) : null}
      {offline ? (
        <p role="status" className="text-sm text-muted-foreground">
          {gt("Could not refresh team mods. Check your GitHub connection and team access.")}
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
          {results.map((mod) => (
            <T3ModCard
              key={mod.name + mod.patch}
              mod={mod}
              installed={catalog?.installedPatches?.includes(mod.patch) ?? false}
              onSelect={() => void acquire(t3App, "open").then(() => selectSourceMod(mod))}
            />
          ))}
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
  );
}
function BuiltInMods({
  onManage,
  query,
}: {
  readonly onManage: () => void;
  readonly query: string;
}) {
  const m = useMessages();
  const mods = useStarterModInstaller({ observe: true });
  const catalog = STARTER_MODS.filter(
    (item) =>
      (!item.requiresCatalog || mods.available?.some((id) => id === item.id)) &&
      [m(item.title), m(item.appName), m(item.tagline)].join(" ").toLowerCase().includes(query),
  );
  if (!catalog.length) return null;
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">
          <T>Workspace mods</T>
        </h2>
        <Button variant="outline" size="sm" onClick={onManage}>
          <T>Manage installed mods</T>
        </Button>
      </div>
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
            <ModPreviewArt modId={mod.id} className="h-32 rounded-xl" />
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">{m(mod.appName)}</p>
                <h3 className="font-semibold">{m(mod.title)}</h3>
              </div>
              <ModAction
                name={m(mod.title)}
                pause={modStatus(mods.state, mod.id) !== "available"}
                installed={modStatus(mods.state, mod.id) === "installed"}
                disabled={
                  !mods.ready || !mods.resolved || mods.saving || mods.checking || !!mods.error
                }
                onChange={(v) => void mods.change(mod.id, v ? "installed" : "paused")}
              />
            </div>
            <p className="text-sm text-muted-foreground">{m(mod.tagline)}</p>
          </article>
        ))}
      </div>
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
  const gt = useGT();
  const { library, busy } = useLibrary();
  const available = editors.filter(
    (app) => app.id !== t3App.id && !isNativeApp(app) && canLaunch(app),
  );
  const [choice, setChoice] = useState(
    () => available.find((app) => library.installed[app.id])?.id ?? available[0]!.id,
  );
  const app = available.find((item) => item.id === choice) ?? available[0]!;
  const installed = library.installed[app.id];
  const m = useMessages();
  return (
    <div className="space-y-9">
      {hasT3 ? <SourceMods query={query} /> : null}
      {!query ||
      designMods.some((mod) =>
        [m(mod.name), m(mod.summary), app.name].join(" ").toLowerCase().includes(query),
      ) ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-lg font-semibold tracking-tight">
              <T>Canvas tools</T>
            </h2>
            <Select
              value={app.id}
              onValueChange={(id) => {
                if (id) setChoice(id);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Choose editor")}>
                <SelectValue>
                  <span className="flex items-center gap-2">
                    <AppTile app={app} small />
                    {app.name}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {available.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {installed ? (
              <Button disabled={!!busy} size="sm" onClick={() => void acquire(app, "open")}>
                <T>Open app</T>
              </Button>
            ) : null}
          </div>
          {!installed ? (
            <p className="text-sm text-muted-foreground">
              {gt("Installing a mod also adds {name} to My Apps.", { name: app.name })}
            </p>
          ) : null}
          <EditorMods app={app} />
        </section>
      ) : null}
      <BuiltInMods onManage={onManage} query={query} />
    </div>
  );
}
