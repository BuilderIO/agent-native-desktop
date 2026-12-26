import { useAvailableMods } from "./launcher/storeModCatalog";
import { createContext, useContext, type ReactNode } from "react";
import {
  fulfillGuestFrameFocus,
  openWorkspaceApp,
  requestGuestFrameFocus,
  useWorkspaceAppEntries,
} from "@agent-native/shell";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import { createStoreSearch } from "@t3tools/shared/storeSearch";
import { useGT } from "gt-react";
import { BlocksIcon, PuzzleIcon } from "lucide-react";
import { useNavigateToLauncher } from "../hooks/useNavigateToLauncher";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  ITEM_ICON_CLASS,
} from "./CommandPalette.logic";
import {
  canGet,
  canImportEditor,
  canLaunch,
  editors,
  isLocalApp,
  isWorkspaceApp,
  isLauncherApp,
  openLocalApp,
  acquire,
  recordLaunch,
  useLibrary,
} from "./launcher/library";
import { useInstalledApps } from "./launcher/useStorePreview";
import { hasSource } from "./launcher/sourceClient";
import { AppTile } from "./launcher/StoreArt";
import { repo } from "./launcher/ProjectLinks";
import { appKey, appLabel, type LauncherApp, useDescribeApp } from "./launcher/storeCatalogSearch";
import { requestStoreGet } from "./launcher/storeGet";
import { useStoreDirectory } from "./launcher/StoreDirectory";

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
        isLauncherApp(app) && isWorkspaceApp(app) && firstPartyStoreApps.has(app.catalogId ?? ""),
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
    pending = false,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value: "launcher:" + id,
    title,
    icon,
    searchTerms: [],
    run,
    disabled: !!busy || pending,
    titleTrailingContent: (
      <>
        {detail && (
          <span className="max-w-[35%] truncate text-xs text-muted-foreground">{detail}</span>
        )}
        <span className="min-w-10 text-right text-xs font-medium text-muted-foreground">
          {open ? gt`Open` : gt`Get`}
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
        if (!open) {
          const target =
            "appId" in app ? "workspace:" + app.profileId : canImportEditor(app) ? repo(app) : id;
          return get("apps", name, target);
        }
        if (!("appId" in app)) requestGuestFrameFocus(app.id);
        await navigate();
        if ("appId" in app) {
          if (await openWorkspaceApp(app, "fullPage", { persist: false })) recordLaunch(app);
        } else {
          if (isLocalApp(app)) await openLocalApp(app);
          else await acquire(app, "open");
          fulfillGuestFrameFocus(
            app.id,
            document.querySelector<HTMLIFrameElement>(
              `iframe[data-launcher-app-frame][data-editor-id="${CSS.escape(app.id)}"]`,
            ),
            "visible",
          );
        }
      },
      open,
      "appId" in app ? app.workspaceName : undefined,
      getting.includes("appId" in app ? (app.catalogId ?? app.appId) : app.id),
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
      { value: "my-apps", label: gt`My Apps`, items: mine },
      { value: "store-apps", label: gt`Apps & Mods`, items: store },
      { value: "store-mods", label: gt`Mods`, items: matches },
    ].filter((group) => group.items.length);
  }
  return <LauncherSearch value={search}>{children}</LauncherSearch>;
}
