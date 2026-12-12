import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { T, useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CompassIcon,
  ExternalLinkIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  MessageSquarePlusIcon,
  PinIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import styles from "./launcher-art.module.css";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AppTile, FeatureArt } from "./StoreArt";
import { EditorMods, StoreMods } from "./StoreMods";
import {
  acquire,
  canLaunch,
  clearError,
  editors,
  localPackage,
  preferences,
  recordLaunch,
  removeEditor,
  setEditor,
  togglePin,
  useLibrary,
} from "./library";

const brand = "Agent Native";
const publisher = "ArtCraft";

type Props = {
  readonly entries: readonly ShellAppEntry[];
  readonly onOpenApp: (app: ShellAppEntry) => void;
  readonly onOpenMods: () => void;
  readonly onChats: () => void;
  readonly onNewChat: () => void;
  readonly onOpenSettings: () => void;
};
type Page = "home" | "store" | "mods" | "updates";
type App = ArtcraftApp | ShellAppEntry;
const key = (app: App) => ("appId" in app ? app.profileId : app.id);
const label = (app: App) => ("appId" in app ? app.displayName : app.name);
const rank = (app: ShellAppEntry) => ["clips", "design", "mail", "calendar"].indexOf(app.appId);
const match = (app: App, q: string) =>
  [
    label(app),
    ...("appId" in app
      ? [app.workspaceName, app.description]
      : [app.summary, app.category, "ArtCraft"]),
  ]
    .join(" ")
    .toLowerCase()
    .includes(q);
function Title({
  children,
  action,
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold tracking-tight">{children}</h2>
      {action}
    </div>
  );
}
function AppAction({
  app,
  featured = false,
}: {
  readonly app: ArtcraftApp;
  readonly featured?: boolean;
}) {
  const { library, busy } = useLibrary();
  const installed = library.installed[app.id];
  const gt = useGT();
  if (!canLaunch(app))
    return (
      <a
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:underline"
        target="_blank"
        rel="noreferrer"
        href={app.source}
      >
        <T>Source</T>
        <ExternalLinkIcon className="size-3" />
      </a>
    );
  const action = installed ? gt("Open") : gt("Get");
  return (
    <Button
      size={featured ? "lg" : "sm-pill"}
      variant={featured ? "secondary" : installed ? "outline" : "default"}
      disabled={!!busy}
      aria-label={gt("{action} {name}", { action, name: app.name })}
      onClick={() => void acquire(app, installed ? "open" : "get")}
    >
      {busy === app.id ? gt("Preparing…") : action}
    </Button>
  );
}
function Updates() {
  const { library, busy, tabs } = useLibrary();
  const gt = useGT();
  const installed = editors.filter((app) => library.installed[app.id] && localPackage(app));
  return (
    <div className="space-y-5">
      <p className="max-w-xl text-sm text-muted-foreground">
        <T>
          When you open an app, Agent Native checks the versions approved in this catalog. Unused
          apps stay idle. No agent credits are spent.
        </T>
      </p>
      {installed.length === 0 ? (
        <div className="rounded-xl border p-6 text-sm text-muted-foreground">
          <T>Downloaded apps will appear here. Hosted apps update on their own.</T>
        </div>
      ) : null}
      {installed.map((app) => {
        const saved = library.installed[app.id]!;
        const running = tabs.find((t) => t.app.id === app.id);
        return (
          <section key={app.id} className="flex flex-wrap items-center gap-3 border-b pb-5">
            <AppTile app={app} />
            <div className="min-w-40 flex-1">
              <h3 className="font-semibold">
                {app.name}{" "}
                <span className="text-xs font-normal text-muted-foreground">{saved.version}</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                {running && running.version !== saved.version
                  ? gt("Reopen to finish updating")
                  : gt("Last checked {time}", { time: new Date(saved.checkedAt).toLocaleString() })}
              </p>
            </div>
            <Select
              value={saved.schedule}
              onValueChange={(schedule) => {
                if (schedule === "weekly" || schedule === "daily" || schedule === "manual")
                  preferences(app.id, { schedule });
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={gt("Check for {name} updates", { name: app.name })}
              >
                <SelectValue>
                  {saved.schedule === "weekly"
                    ? gt("Weekly")
                    : saved.schedule === "daily"
                      ? gt("Daily")
                      : gt("Manually")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="weekly">
                  <T>Weekly</T>
                </SelectItem>
                <SelectItem value="daily">
                  <T>Daily</T>
                </SelectItem>
                <SelectItem value="manual">
                  <T>Manually</T>
                </SelectItem>
              </SelectPopup>
            </Select>
            <Button
              variant="outline"
              size="sm"
              disabled={!!busy}
              onClick={() => void acquire(app, "check")}
            >
              {busy === app.id ? <T>Checking…</T> : <T>Check now</T>}
            </Button>
          </section>
        );
      })}
    </div>
  );
}
function Detail({ app, back }: { readonly app: ArtcraftApp; readonly back: () => void }) {
  const { busy, library, tabs } = useLibrary();
  const gt = useGT();
  const installed = library.installed[app.id];
  const running = tabs.some((t) => t.app.id === app.id);
  const pinned = library.pins.includes(app.id);
  async function remove() {
    if (
      await requestConfirmDialog(
        gt("Remove {name} and disable its mods on this device?", { name: app.name }),
        { variant: "destructive" },
      )
    )
      await removeEditor(app);
  }
  return (
    <div className="space-y-7">
      <Button variant="ghost" size="sm" onClick={back}>
        <ChevronLeftIcon />
        <T>Back</T>
      </Button>
      <div className="flex flex-wrap items-center gap-4">
        <AppTile app={app} />
        <div className="min-w-44 flex-1">
          <h1 className="text-2xl font-bold tracking-tight">{app.name}</h1>
          <p className="text-sm text-muted-foreground">{app.summary}</p>
        </div>
        {installed ? (
          <Button
            variant="outline"
            size="sm"
            aria-pressed={pinned}
            onClick={() => togglePin(app.id)}
          >
            <PinIcon />
            {pinned ? <T>Unpin</T> : <T>Pin</T>}
          </Button>
        ) : null}
        <AppAction app={app} />
      </div>
      <div className="flex flex-wrap items-center gap-3 border-y py-4 text-xs text-muted-foreground">
        <span>{app.category}</span>
        <span>·</span>
        <span>
          {localPackage(app)
            ? gt("Desktop download · {version}", {
                version: installed?.version ?? app.web!.version,
              })
            : app.url
              ? gt("Hosted app")
              : app.web
                ? gt("Requires Agent Native desktop")
                : gt("Source only")}
        </span>
        <a
          className="ml-auto inline-flex items-center gap-1 hover:underline"
          href={app.source}
          rel="noreferrer"
          target="_blank"
        >
          <T>View source</T>
          <ExternalLinkIcon className="size-3" />
        </a>
      </div>
      {canLaunch(app) ? (
        <section className="space-y-4">
          <Title>{gt("Mods for {name}", { name: app.name })}</Title>
          {!installed ? (
            <p className="text-sm text-muted-foreground">
              <T>Choose a mod to install the app with it enabled.</T>
            </p>
          ) : null}
          <EditorMods app={app} />
        </section>
      ) : null}
      {installed ? (
        running ? (
          <p className="text-sm text-muted-foreground">
            <T>Close the editor before removing it.</T>
          </p>
        ) : (
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={!!busy}
            onClick={() => void remove()}
          >
            <T>Remove app</T>
          </Button>
        )
      ) : null}
    </div>
  );
}
export function LauncherHome({
  entries,
  onOpenApp,
  onOpenMods,
  onChats,
  onNewChat,
  onOpenSettings,
}: Props) {
  const gt = useGT();
  const { library, busy, error, tabs } = useLibrary();
  const [page, setPage] = useState<Page>("home");
  const [detail, setDetail] = useState<ArtcraftApp | null>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const builtin = entries
    .filter((a) => a.appId !== "browser")
    .sort((a, b) => (rank(a) < 0 ? 10 : rank(a)) - (rank(b) < 0 ? 10 : rank(b)));
  const installed = editors.filter((a) => library.installed[a.id]);
  const mine: App[] = [...installed, ...builtin];
  const pinned = library.pins.flatMap((id) => mine.filter((a) => key(a) === id));
  const recent = library.recent.flatMap((id) => mine.filter((a) => key(a) === id));
  const mainApps = [...pinned, ...mine.filter((a) => !library.pins.includes(key(a)))].slice(0, 8);
  const pages = {
    home: gt("My Apps"),
    store: gt("App Store"),
    mods: gt("Mod Store"),
    updates: gt("Updates"),
  };
  function go(next: Page) {
    setPage(next);
    setSearch("");
    setDetail(null);
    clearError();
  }
  function open(app: App) {
    if ("appId" in app) {
      recordLaunch(key(app));
      onOpenApp(app);
    } else if (library.installed[app.id]) void acquire(app, "open");
    else setDetail(app);
  }
  function nav(id: Page, icon: ReactNode) {
    return navItem(pages[id], icon, () => go(id), id === page && !detail);
  }
  function navItem(title: string, icon: ReactNode, action: () => void, selected = false) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-current={selected ? "page" : undefined}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors hover:bg-hover max-sm:justify-center [&_svg]:size-4",
                selected && styles.navActive,
              )}
              aria-label={title}
              onClick={action}
            />
          }
        >
          {icon}
          <span className="max-sm:hidden">{title}</span>
        </TooltipTrigger>
        <TooltipPopup side="right">{title}</TooltipPopup>
      </Tooltip>
    );
  }
  function row(app: App) {
    return (
      <div
        key={key(app)}
        className="flex min-w-0 items-center gap-2 border-b border-border/65 py-3"
      >
        <button
          onClick={() => ("appId" in app ? open(app) : setDetail(app))}
          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <AppTile app={app} />
          <span className="min-w-0">
            <span className="block truncate font-semibold tracking-tight group-hover:underline">
              {label(app)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {"appId" in app ? app.workspaceName : app.category}
            </span>
          </span>
        </button>
        {"appId" in app ? (
          <Button
            size="sm-pill"
            variant="outline"
            onClick={() => open(app)}
            aria-label={gt("Open {name}", { name: label(app) })}
          >
            <T>Open</T>
          </Button>
        ) : (
          <AppAction app={app} />
        )}
      </div>
    );
  }
  function list(items: readonly App[]) {
    return (
      <div className="grid min-w-0 gap-x-7 @lg:grid-cols-2 @4xl:grid-cols-3">
        {items.filter((app) => match(app, query)).map(row)}
      </div>
    );
  }
  const feature = editors.find((app) => app.id === "figcraft")!;
  const hero = (
    <div
      className={cn(
        "relative isolate flex min-h-52 items-center overflow-hidden rounded-2xl p-7 text-white @xl:min-h-60 @xl:p-9",
        styles.hero,
      )}
    >
      <FeatureArt />
      <div className="relative max-w-72 space-y-3 @xl:w-[45%]">
        <span className={cn("text-2xs font-semibold uppercase", styles.kicker)}>
          <T>Featured</T> · {publisher}
        </span>
        <h2 className="text-4xl leading-tight font-bold tracking-tighter @xl:text-5xl">FigCraft</h2>
        <p className={cn("max-w-64 text-sm leading-relaxed", styles.heroDescription)}>
          {feature.summary}
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {canLaunch(feature) ? <AppAction app={feature} featured /> : null}
          <button
            className="flex items-center gap-1 text-sm font-medium hover:underline"
            onClick={() => setDetail(feature)}
          >
            <T>View app</T>
            <ChevronRightIcon className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
  return (
    <div
      className="flex size-full min-h-0 min-w-0 bg-background text-foreground"
      data-testid="launcher-home"
    >
      <aside className="flex w-14 shrink-0 flex-col gap-1 overflow-y-auto border-r bg-sidebar/80 px-1.5 py-5 sm:w-48 sm:px-3 lg:w-56">
        <div className="mb-5 flex items-center justify-center gap-2 sm:justify-start sm:px-2">
          <img alt={brand} src={brandArt} className="w-8 dark:invert" />
        </div>
        {navItem(gt("New chat"), <MessageSquarePlusIcon />, onNewChat)}
        {navItem(gt("Chats"), <MessagesSquareIcon />, onChats)}
        <div className="mx-2 my-2 border-t" />
        {nav("home", <LayoutGridIcon />)}
        {nav("store", <CompassIcon />)}
        {nav("mods", <PuzzleIcon />)}
        {nav("updates", <RefreshCwIcon />)}
        {tabs.length ? (
          <div className="mt-5 space-y-1 border-t pt-4">
            <div className="mb-2 px-3 text-xs font-medium text-muted-foreground max-sm:hidden">
              <T>Open now</T>
            </div>
            {tabs.map((t) => (
              <Tooltip key={t.app.id}>
                <TooltipTrigger
                  render={
                    <button
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-hover"
                      aria-label={t.app.name}
                      onClick={() => setEditor(t.app.id)}
                    />
                  }
                >
                  <AppTile app={t.app} small />
                  <span className="truncate max-sm:hidden">{t.app.name}</span>
                </TooltipTrigger>
                <TooltipPopup side="right">{t.app.name}</TooltipPopup>
              </Tooltip>
            ))}
          </div>
        ) : null}
        <div className="mt-auto flex flex-col gap-1 pt-5">
          <Button
            variant="ghost"
            className="sm:justify-start"
            onClick={onOpenSettings}
            aria-label={gt("Settings")}
          >
            <SettingsIcon />
            <span className="max-sm:hidden">
              <T>Settings</T>
            </span>
          </Button>
        </div>
      </aside>
      <main
        key={detail?.id ?? page}
        className="@container min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both"
      >
        <div className="mx-auto max-w-[1160px] space-y-6 px-4 pt-5 pb-12 @xl:px-8 @3xl:px-10 @3xl:pt-7">
          {detail ? null : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className={cn("font-bold", styles.title)}>{pages[page]}</h1>
              {page !== "updates" ? (
                <div className="w-52 max-w-full">
                  <Input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.currentTarget.value)}
                    placeholder={page === "mods" ? gt("Search mods") : gt("Search apps")}
                    aria-label={gt("Search")}
                  />
                </div>
              ) : null}
            </div>
          )}
          {error ? (
            <div
              className="flex items-center gap-2 rounded-lg border p-3 text-sm break-all text-destructive"
              role="alert"
            >
              <CircleAlertIcon className="size-4 shrink-0" />
              <span className="flex-1">{error}</span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Dismiss")}
                onClick={clearError}
              >
                <XIcon />
              </Button>
            </div>
          ) : null}
          {busy ? (
            <div role="status" className="rounded-lg bg-muted px-4 py-2 text-sm">
              {gt("Preparing {app}…", { app: editors.find((a) => a.id === busy)?.name ?? busy })}
            </div>
          ) : null}
          {detail ? (
            <Detail app={detail} back={() => setDetail(null)} />
          ) : page === "updates" ? (
            <Updates />
          ) : page === "mods" ? (
            <StoreMods onManage={onOpenMods} query={query} />
          ) : query ? (
            <>
              {list([...builtin, ...editors])}
              {![...builtin, ...editors].some((a) => match(a, query)) ? (
                <p className="text-muted-foreground">
                  <T>No apps found.</T>
                </p>
              ) : null}
            </>
          ) : page === "home" ? (
            <>
              {mainApps.length ? (
                <div className="grid grid-cols-2 gap-3 @lg:grid-cols-4">
                  {mainApps.map((app) => (
                    <button
                      key={key(app)}
                      className={cn(
                        "flex min-w-0 flex-col items-center gap-3 rounded-2xl border border-border/70 bg-card px-3 py-5 shadow-xs transition-colors hover:bg-accent/40",
                        styles.appCard,
                      )}
                      onClick={() => open(app)}
                    >
                      <AppTile app={app} />
                      <span className="flex max-w-full items-center gap-1 truncate text-sm font-medium">
                        {library.pins.includes(key(app)) ? <PinIcon className="size-3" /> : null}
                        {label(app)}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
              {recent.length ? (
                <section>
                  <Title>
                    <T>Recently opened</T>
                  </Title>
                  {list(recent.slice(0, 6))}
                </section>
              ) : null}
              {mine.length > mainApps.length ? (
                <section>
                  <Title>
                    <T>More apps</T>
                  </Title>
                  {list(mine.filter((a) => !mainApps.includes(a)))}
                </section>
              ) : null}
              {!library.installed.figcraft ? hero : null}
              <section>
                <Title
                  action={
                    <Button variant="link" size="sm" onClick={() => go("store")}>
                      <T>See all</T>
                      <ChevronRightIcon />
                    </Button>
                  }
                >
                  <T>Explore apps</T>
                </Title>
                {list(
                  editors
                    .filter((a) => !library.installed[a.id] && canLaunch(a) && a.id !== "figcraft")
                    .slice(0, 6),
                )}
              </section>
            </>
          ) : (
            <>
              {hero}
              {builtin.length ? (
                <section>
                  <Title>
                    <T>In your workspace</T>
                  </Title>
                  {list(builtin)}
                </section>
              ) : null}
              <section>
                <Title>
                  <T>Creative tools</T>
                </Title>
                {list(editors.filter(canLaunch))}
              </section>
              {editors.some((a) => !canLaunch(a)) ? (
                <section>
                  <Title>
                    <T>More open-source projects</T>
                  </Title>
                  <p className="mt-1 text-xs text-muted-foreground">
                    <T>Source links only. These projects cannot launch here yet.</T>
                  </p>
                  {list(editors.filter((a) => !canLaunch(a)))}
                </section>
              ) : null}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
