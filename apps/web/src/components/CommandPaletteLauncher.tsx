import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { agentMentionsListing } from "./launcher/AgentMentionsMod";
import { reviewTarget } from "./launcher/CommunityMods";
import { openWorkspaceApp, useWorkspaceAppEntries } from "@agent-native/shell";
import { firstPartyAppName } from "@agent-native/shell/appNames";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import { createStoreSearch } from "@t3tools/shared/storeSearch";
import { useGT, useMessages } from "gt-react";
import { BlocksIcon, PuzzleIcon } from "lucide-react";
import { requestWorkspaceFocus } from "../lib/workspaceFocus";
import { useNavigateToLauncher } from "../hooks/useNavigateToLauncher";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  ITEM_ICON_CLASS,
} from "./CommandPalette.logic";
import { modStatus, storeStarterMods } from "./mods/modState";
import { useStarterModInstaller } from "./mods/useStarterModInstaller";
import {
  canGet,
  canImportEditor,
  canLaunch,
  editors,
  isLocalApp,
  isWorkspaceApp,
  isLauncherApp,
  setWorkspaceInstalled,
  openLocalApp,
  acquire,
  recordLaunch,
  supportsStoreMods,
  useLibrary,
} from "./launcher/library";
import { useInstalledApps } from "./launcher/useStorePreview";
import { hasSource } from "./launcher/sourceClient";
import { isPending, useReviewedMods } from "./launcher/useReviewedMods";
import { useInstalledLocalWebMods } from "./launcher/LocalWebMods";
import { nativeExternalStatus, isExternalNativeApp } from "./launcher/nativeExternalClient";
import { AppTile } from "./launcher/StoreArt";
import { repo } from "./launcher/ProjectLinks";
import {
  appKey,
  appLabel,
  type LauncherApp,
  rankListingMods,
  STORE_BROWSER_MOD_APPS,
  useDescribeApp,
} from "./launcher/storeCatalogSearch";
import { requestStoreGet } from "./launcher/storeGet";
import { useStoreDirectory } from "./launcher/StoreDirectory";

type Mod = { id: string; name: string; modFor: string; appName: string; text: string };

function useEnabledNativeMods() {
  const { library } = useLibrary();
  const [enabled, setEnabled] = useState<ReadonlySet<string>>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native host owns the enabled mod IDs for each installed editor.
  useEffect(() => {
    let live = true;
    const reads = STORE_BROWSER_MOD_APPS.filter((id) => library.installed[id]).map(async (id) => {
      const state = await nativeExternalStatus(id);
      return state.enabledMods.map((mod) => id + ":" + mod);
    });
    void Promise.allSettled(reads).then((results) => {
      if (live)
        setEnabled(new Set(results.flatMap((r) => (r.status === "fulfilled" ? r.value : []))));
    });
    return () => {
      live = false;
    };
  }, [library.installed]);
  return enabled;
}

function useAvailableMods() {
  const m = useMessages();
  const { library } = useLibrary();
  const reviewed = useReviewedMods(hasSource);
  const native = useEnabledNativeMods();
  const starter = useStarterModInstaller({ observe: true });
  const local = useInstalledLocalWebMods(Object.keys(library.installed));
  const community = useStoreDirectory("modDirectory", hasSource);
  const mods: Mod[] = [];
  for (const item of reviewed.items) {
    if (
      reviewed.error ||
      item.installed ||
      item.reopenRequired ||
      item.connectAI ||
      item.adaptationChat ||
      isPending(item) ||
      (item.disabledReason && !item.canAdapt) ||
      ((item.phase === "failed" || item.phase === "cancelled") && !item.canAdapt)
    )
      continue;
    const app = editors.find((a) => a.id === item.appId);
    if (!app || !canLaunch(app) || !canGet(app) || !supportsStoreMods(app.id)) continue;
    mods.push({
      id: item.id,
      name: item.name,
      modFor: app.id,
      appName: app.name,
      text: app.name + " " + item.description,
    });
  }
  for (const { app, modId, name, summary } of rankListingMods("", m)) {
    if (
      library.installed[app.id] &&
      (isExternalNativeApp(app)
        ? !native || native.has(app.id + ":" + modId)
        : local.loading || local.mods.some((mod) => mod.appId === app.id && mod.id === modId))
    )
      continue;
    mods.push({
      id: app.id + ":" + modId,
      name,
      modFor: app.id,
      appName: app.name,
      text: [app.name, app.id, summary].join(" "),
    });
  }
  if (starter.ready && starter.resolved && !starter.error && !starter.checking) {
    for (const mod of storeStarterMods) {
      if (
        modStatus(starter.state, mod.id) !== "available" ||
        (mod.requiresCatalog && !starter.available?.some((id) => id === mod.id))
      )
        continue;
      const appName = firstPartyAppName(mod.appCatalogId, m(mod.appName));
      mods.push({
        id: mod.id,
        name: m(mod.title),
        modFor: mod.appCatalogId,
        appName,
        text: appName + " " + m(mod.tagline),
      });
    }
  }
  for (const app of editors) {
    const listing = agentMentionsListing(app.id, m);
    if (
      listing &&
      canLaunch(app) &&
      supportsStoreMods(app.id) &&
      !library.installed[app.id]?.mods.includes("agent-mentions")
    ) {
      mods.push({ ...listing, id: app.id + ":agent-mentions", appName: app.name });
    }
  }
  for (const item of community.data?.publicMods ?? []) {
    const app = reviewTarget(item);
    if (!app || !item.repo || !item.revision) continue;
    mods.push({
      id: "community:" + item.digest,
      name: item.listing.title,
      appName: app.name,
      modFor: app.id,
      text: app.name + " " + item.listing.summary,
    });
  }
  return [...new Map(mods.map((mod) => [mod.id, mod])).values()];
}

const LauncherSearch = createContext<(query: string) => CommandPaletteGroup[]>(() => []);
export function useLauncherSearch() {
  return useContext(LauncherSearch);
}
export function LauncherPaletteCatalog({ children }: { children: ReactNode }) {
  const gt = useGT();
  const navigate = useNavigateToLauncher();
  const { installedApps } = useInstalledApps(true);
  const { busy, getting } = useLibrary();
  const entries = useWorkspaceAppEntries();
  const describeApp = useDescribeApp();
  const mods = useAvailableMods();
  const community = useStoreDirectory("communityList", hasSource);
  const installed: LauncherApp[] = [
    ...new Map(installedApps.map((app) => [appKey(app), app])).values(),
  ];
  const owned = new Set(installed.map(appKey));
  const available: LauncherApp[] = [
    ...entries.filter(
      (app) =>
        isLauncherApp(app) &&
        (!isWorkspaceApp(app) || firstPartyStoreApps.has(app.catalogId ?? "")),
    ),
    ...editors.filter((app) => canLaunch(app) && (canGet(app) || canImportEditor(app))),
  ].filter((app) => !owned.has(appKey(app)));
  const get = async (tab: "apps" | "mods", title: string, id: string) => {
    await navigate("store");
    requestStoreGet(tab, title, id);
  };
  const row = (
    id: string,
    title: string,
    icon: React.ReactNode,
    run: CommandPaletteActionItem["run"],
    open = false,
    detail?: string,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value: "launcher:" + id,
    title,
    icon,
    searchTerms: [],
    run,
    disabled: !!busy || (id.startsWith("app:") && getting.includes(id.slice(4))),
    titleTrailingContent: (
      <>
        {detail && (
          <span className="max-w-[35%] truncate text-xs text-muted-foreground">{detail}</span>
        )}
        <span className="min-w-10 text-right text-xs font-medium text-muted-foreground">
          {open ? gt("Open") : gt("Get")}
        </span>
      </>
    ),
  });
  function appRow(app: LauncherApp) {
    const id = appKey(app);
    const name = appLabel(app);
    const open = owned.has(id);
    return row(
      "app:" + id,
      name,
      <AppTile app={app} small />,
      async () => {
        if (!open && !("appId" in app))
          return get("apps", name, canImportEditor(app) ? repo(app) : id);
        await navigate();
        if ("appId" in app) {
          if (!open && !setWorkspaceInstalled(app, true)) return;
          if (await openWorkspaceApp(app, "fullPage", { persist: false })) recordLaunch(app);
        } else {
          if (isLocalApp(app)) await openLocalApp(app);
          else await acquire(app, "open");
          requestWorkspaceFocus({
            area: "launcher-app",
            selector: `iframe[data-launcher-app-frame][data-editor-id="${CSS.escape(app.id)}"]`,
          });
        }
      },
      open,
      "appId" in app ? app.workspaceName : undefined,
    );
  }
  const searchInstalled = createStoreSearch(installed, describeApp);
  const searchStore = createStoreSearch(available, describeApp);
  const searchMods = createStoreSearch(mods, (mod) => mod);
  const catalogNames = new Set(
    [...installed, ...available].map((app) => appLabel(app).toLowerCase()),
  );
  const searchCommunity = createStoreSearch(community.data?.listings ?? [], (app) => ({
    name: app.name,
    text: app.repo + " " + app.description,
  }));
  function search(query: string) {
    if (!query) return [];
    const mine = searchInstalled(query).map(appRow);
    const store = searchStore(query).slice(0, 6).map(appRow);
    const names = new Set(catalogNames);
    for (const app of searchCommunity(query)) {
      if (store.length >= 6) break;
      if (names.has(app.name.toLowerCase())) continue;
      names.add(app.name.toLowerCase());
      store.push(
        row("community:" + app.id, app.name, <BlocksIcon className={ITEM_ICON_CLASS} />, () =>
          get("apps", app.name, "community:" + app.id),
        ),
      );
    }
    const matches = searchMods(query)
      .slice(0, 8)
      .map((mod) =>
        row(
          "mod:" + mod.id,
          mod.name,
          <PuzzleIcon className={ITEM_ICON_CLASS} />,
          () => get("mods", mod.name, mod.id),
          false,
          mod.name.includes(mod.appName) ? undefined : mod.appName,
        ),
      );
    return [
      { value: "my-apps", label: gt("My Apps"), items: mine },
      { value: "store-apps", label: gt("Store"), items: store },
      { value: "store-mods", label: gt("Mods"), items: matches },
    ].filter((group) => group.items.length);
  }
  return <LauncherSearch value={search}>{children}</LauncherSearch>;
}
