import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "../ui/button";
import {
  supportsCanvasRecipes,
  canMatchTheme,
  designMods,
  toggleDrawer,
  toggleMod,
  useLibrary,
} from "./library";
import { Switch } from "../ui/switch";
import { ModIcon, ModListing } from "./ModListing";
import { ModReopenNotice } from "./ModReopenNotice";
import { ModArt } from "./StoreArt";

const RecipeTools = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).RecipeTools,
}));

function useAppearanceMod() {
  const gt = useGT();
  return {
    id: "independent-theme" as const,
    name: gt("Match launcher theme"),
    summary: gt("Follow the launcher’s light or dark appearance."),
    defaultOn: true,
  };
}

export function T3AppearanceMod() {
  const { library } = useLibrary();
  const { name, id, summary } = useAppearanceMod();
  const installed = !library.installed.t3?.mods.includes(id);
  return (
    <article className="flex items-center gap-3 py-3.5">
      <ModIcon id={id} />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm leading-tight font-semibold tracking-tight">{name}</h3>
        <p className="line-clamp-1 mt-1 text-xs leading-4 text-muted-foreground">{summary}</p>
      </div>
      <Switch
        aria-label={name}
        checked={installed}
        onCheckedChange={(enable) => toggleMod("t3", id, !enable)}
      />
    </article>
  );
}

export function EditorModStore({ tab }: { tab: Parameters<typeof canMatchTheme>[0] }) {
  const gt = useGT();
  const m = useMessages();
  const { library } = useLibrary();
  const { app, url } = tab;
  const [selected, select] = useState<string | null>(null);
  const theme = useAppearanceMod();
  const recipes = supportsCanvasRecipes(app.id);
  const mods = [
    ...(recipes ? designMods : []).map(({ id, name, summary }) => ({
      id,
      name: m(name),
      summary: m(summary),
      defaultOn: false,
    })),
    ...(app.id === "figcraft" && app.web && url.endsWith("//figcraft.artcraft.invalid/")
      ? [
          {
            id: "original-tabs" as const,
            name: gt("Use Agent Native tabs"),
            summary: gt("Open each file in a tab at the top of the launcher."),
            defaultOn: true,
          },
        ]
      : []),
    ...(canMatchTheme(tab) ? [theme] : []),
  ];
  const detail = mods.find((mod) => mod.id === selected);
  const title = gt("{name} mods", { name: app.name });
  function action({ id, name, defaultOn }: (typeof mods)[number]) {
    const installed = !!library.installed[app.id]?.mods.includes(id) !== defaultOn;
    return (
      <Switch
        aria-label={name}
        checked={installed}
        onCheckedChange={(enable) => toggleMod(app.id, id, enable !== defaultOn)}
      />
    );
  }
  return (
    <aside
      aria-label={title}
      className="absolute inset-y-0 right-0 z-40 w-(--launcher-pane) max-w-full shrink-0 overflow-y-auto border-l bg-background text-sm shadow-md md:static md:shadow-none"
    >
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-4 py-3">
        {detail ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Back to mods")}
            onClick={() => select(null)}
          >
            <ChevronLeftIcon />
          </Button>
        ) : null}
        <h2 className="min-w-0 flex-1 truncate font-semibold tracking-tight">{title}</h2>
        <Button variant="ghost" size="icon-xs" aria-label={gt("Close mods")} onClick={toggleDrawer}>
          <XIcon />
        </Button>
      </header>
      <ModReopenNotice appId={app.id} />
      {detail ? (
        <div className="space-y-4 p-4">
          <p className="text-xs font-medium text-muted-foreground">{gt("Built-in options")}</p>
          <div className="flex items-center gap-3">
            <ModIcon id={detail.id} />
            <h3 className="min-w-0 flex-1 font-semibold tracking-tight">{detail.name}</h3>
            {action(detail)}
          </div>
          <p className="leading-relaxed text-muted-foreground">{detail.summary}</p>
          {!detail.defaultOn ? <ModArt id={detail.id} /> : null}
        </div>
      ) : null}
      <div className="flex flex-col px-4 pb-5" hidden={!!detail}>
        {mods.length > 0 ? (
          <h3 className="pt-3 text-xs font-medium text-muted-foreground">
            {gt("Built-in options")}
          </h3>
        ) : null}
        <div className="divide-y divide-border/65">
          {mods.map((mod) => (
            <ModListing
              key={mod.id}
              name={mod.name}
              summary={mod.summary}
              icon={<ModIcon id={mod.id} />}
              action={action(mod)}
              onSelect={() => select(mod.id)}
            />
          ))}
        </div>
        <div
          data-style-controls={app.id}
          className="not-empty:pt-3 has-[[data-style-edit]]:order-first has-[[data-style-edit]]:border-b has-[[data-style-edit]]:py-4"
        />
        {recipes && (
          <details className="group/recipes mt-4 border-t pt-3">
            <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
              <ChevronRightIcon className="size-3.5 group-open/recipes:rotate-90" />
              {gt("Overlay recipes")}
            </summary>
            <div className="pt-3">
              <Suspense fallback={null}>
                <RecipeTools
                  appId={app.id}
                  onEnable={(id: string) => toggleMod(app.id, id, true)}
                />
              </Suspense>
            </div>
          </details>
        )}
      </div>
    </aside>
  );
}
