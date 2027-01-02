import { isDispatchStarterSetupId, type DispatchStarterSetupFailure } from "@agent-native/shell";
import { firstPartyAppName } from "@agent-native/shell/appNames";
import { StoreHighlights } from "../launcher/StoreHighlights";
import { T, useGT, useMessages } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { localWebModListings } from "../launcher/developerToolsCatalog";
import { editors, useLibrary, type LocalApp } from "../launcher/library";
import { useInstalledHostMods } from "../launcher/LocalWebMods";
import { isUnavailableZenMod, nativeExternalListing } from "../launcher/nativeExternalClient";
import { ModBatchNotice, ModReopenNotice, type ModBatchEntry } from "../launcher/ModReopenNotice";
import { removeWithRecovery } from "../launcher/removalRecovery";
import { ReviewedAction, ReviewedGroupUndo } from "../launcher/ReviewedAction";
import { hasSource } from "../launcher/sourceClient";
import { removeCliMods, useLocalApps } from "../launcher/useLocalApps";
import { useReviewedMods } from "../launcher/useReviewedMods";
import { StoreModArt } from "../launcher/StoreModArt";
import { ModArtwork } from "../launcher/ModArtwork";
import { sidebarListing } from "../launcher/SidebarModCard";
import { ModCard, ModCollection } from "../launcher/ModCard";
import { ModManageMenu } from "../launcher/ModManageMenu";
import { ModGetProgress } from "../launcher/ModGetProgress";
import { ModAppLabel } from "../launcher/ModListing";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { AppFilterPicker } from "../launcher/AppFilterPicker";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { discoverMods, isGuestStarter, modStatus, type ModState } from "./modState";
import { formatWorkspaceModFailure } from "./starterErrorDetail";
import { useStarterModInstaller } from "./useStarterModInstaller";

type Status = ReturnType<typeof modStatus>;

export function ModsPage() {
  const { projects } = useLocalApps();
  return <ModsStore {...useInstalledModsState()} projects={projects ?? []} />;
}

/** Installed mods for the Store's Installed tab, beside the installed apps. */
function focusMods(node: HTMLHeadingElement | null) {
  node?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: "start" });
}

export function InstalledMods({
  initialApp,
  projects,
}: {
  initialApp?: string | undefined;
  projects?: readonly LocalApp[];
}) {
  return (
    <InstalledModsList
      {...useInstalledModsState()}
      initialApp={initialApp}
      projects={projects}
      heading={
        <h2
          ref={initialApp ? focusMods : undefined}
          tabIndex={-1}
          className="scroll-mt-5 text-lg font-semibold tracking-tight outline-none"
        >
          <T>Mods</T>
        </h2>
      }
    />
  );
}

type StarterActivity = ReturnType<typeof useStarterModInstaller>["activity"];

export function starterBatchEntries(
  activity: StarterActivity | undefined,
  state: ModState,
  catalog: readonly StarterModOption[],
  m: ReturnType<typeof useMessages>,
  renderMod: (mod: StarterModOption, phase: StarterActivity[number]["phase"]) => ReactNode,
): ModBatchEntry[] {
  if (!activity?.length) return [];
  const byId = new Map(catalog.map((mod) => [mod.id, mod]));
  return activity.flatMap((entry): ModBatchEntry[] => {
    if (entry.status !== "installed") return [];
    const mod = byId.get(entry.id);
    if (!mod) return [];
    const liveStatus = modStatus(state, entry.id);
    const batchState: ModBatchEntry["state"] =
      entry.phase === "queued"
        ? "pending"
        : entry.phase === "saving"
          ? "installing"
          : entry.phase === "failed"
            ? "attention"
            : liveStatus === "paused"
              ? "paused"
              : liveStatus === "installed"
                ? "installed"
                : "cancelled";
    return [
      { id: entry.id, name: m(mod.title), state: batchState, link: renderMod(mod, entry.phase) },
    ];
  });
}

function useInstalledModsState() {
  const {
    state,
    ready,
    available,
    resolved,
    saving,
    checking,
    error,
    errorFailure,
    change,
    activity,
    cancelQueued,
    refresh,
  } = useStarterModInstaller({
    observe: true,
  });
  return {
    state,
    activity,
    cancelQueued,
    catalog: STARTER_MODS.filter(
      (mod) => !mod.requiresCatalog || available?.some((id) => id === mod.id),
    ),
    readOnly: !ready || saving,
    workspaceBlocked: !resolved || checking || !!error,
    checking: ready && (checking || (!resolved && !error)),
    change: (id: string, status: Status) => void change(id, status),
    signInRequired: error === "sign-in-required",
    retryStarterRead: error === "unavailable" ? refresh : undefined,
    starterFailure: error === "unavailable" ? errorFailure : undefined,
  };
}

type InstalledModsProps = {
  readonly projects?: readonly LocalApp[] | undefined;
  readonly state: ModState;
  readonly activity?: StarterActivity | undefined;
  readonly cancelQueued?: (id: string) => void;
  readonly readOnly?: boolean;
  readonly workspaceBlocked?: boolean;
  readonly catalog?: readonly StarterModOption[];
  readonly checking?: boolean;
  readonly change: (id: string, status: Status) => void;
  readonly signInRequired?: boolean;
  readonly retryStarterRead?: (() => void) | undefined;
  readonly starterFailure?: DispatchStarterSetupFailure | undefined;
};

export function ModsStore(props: InstalledModsProps) {
  return (
    <main className="flex h-dvh min-h-0 min-w-0 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <PuzzleIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">
          <T>Mods</T>
        </span>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
          <ModCollection>
            <InstalledModsList
              {...props}
              heading={
                <h1 className="text-2xl font-semibold tracking-tight">
                  <T>Installed</T>
                </h1>
              }
            />
          </ModCollection>
        </div>
      </div>
    </main>
  );
}

function InstalledModsList({
  state,
  activity,
  cancelQueued,
  readOnly = false,
  workspaceBlocked = false,
  catalog = STARTER_MODS,
  checking = false,
  change,
  signInRequired = false,
  retryStarterRead,
  starterFailure,
  heading,
  projects = [],
  initialApp,
}: InstalledModsProps & { readonly heading: ReactNode; readonly initialApp?: string | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const [app, setApp] = useState(initialApp ?? "all");
  const reviewed = useReviewedMods(hasSource);
  const { library } = useLibrary();
  const host = useInstalledHostMods(Object.keys(library.installed));
  const reviewedUnavailable = hasSource && !!reviewed.error;
  const loadFailed = reviewedUnavailable || host.failed || !!retryStarterRead;
  const local = reviewed.items.filter((item) => item.installed || item.canUndo);
  const appName = (mod: StarterModOption) => firstPartyAppName(mod.appCatalogId, m(mod.appName));
  const installedCatalog = catalog.filter((mod) => modStatus(state, mod.id) !== "available");
  const apps = new Map(installedCatalog.map((mod) => [mod.appCatalogId, appName(mod)]));
  for (const { appId } of [...local, ...host.mods]) {
    apps.set(appId, editors.find((editor) => editor.id === appId)?.name ?? appId);
  }
  const cli = projects.flatMap((project) => {
    if (!project.cliMods?.length) return [];
    apps.set(project.id, project.name);
    return project.cliMods.map((mod) => ({ ...mod, appId: project.id, cli: project.localId }));
  });
  if (initialApp && initialApp !== "all" && !apps.has(initialApp)) {
    const starter = STARTER_MODS.find((mod) => mod.appCatalogId === initialApp);
    const name = starter
      ? appName(starter)
      : editors.find((editor) => editor.id === initialApp)?.name;
    if (name) apps.set(initialApp, name);
  }
  const filter = apps.has(app) ? app : "all";
  const installed = discoverMods(filter, installedCatalog);
  const localRows = [...local, ...cli].filter((item) => filter === "all" || item.appId === filter);
  const hostRows = host.mods.flatMap((mod) => {
    if (filter !== "all" && mod.appId !== filter) return [];
    const listing =
      nativeExternalListing(mod.appId)?.mods.find((item) => item.id === mod.id) ??
      localWebModListings.find((entry) => entry.appId === mod.appId && entry.id === mod.id);
    return [
      {
        ...mod,
        title: listing ? m(listing.name) : mod.name,
        summary: listing ? m(listing.summary) : mod.description,
      },
    ];
  });
  // Built-in app mods live in the signed-in workspace. Without it their state is a local guess.
  const unverified = new Set(
    signInRequired
      ? installed.filter((mod) => isDispatchStarterSetupId(mod.id)).map((m) => m.id)
      : [],
  );

  const uninstall = useModUninstall(change);
  function starterCard(mod: StarterModOption, phase?: StarterActivity[number]["phase"]) {
    const status = modStatus(state, mod.id);
    const paused = status === "paused";
    return (
      <ModCard
        name={m(mod.title)}
        appId={mod.appCatalogId}
        appName={m(mod.appName)}
        summary={m(mod.tagline)}
        promoId={mod.id}
        batchRow={!!phase}
        compact
        fallbackGallery={<StoreModArt modId={mod.id} name={m(mod.title)} detail />}
        action={
          phase === "queued" || phase === "saving" ? (
            <ModGetProgress
              appId={mod.appCatalogId}
              modId={mod.id}
              name={m(mod.title)}
              label={phase === "queued" ? gt`Queued` : gt`Installing…`}
              onCancel={phase === "queued" && cancelQueued ? () => cancelQueued(mod.id) : undefined}
            />
          ) : phase === "failed" ? (
            <span className="text-xs text-destructive">{gt`Needs attention`}</span>
          ) : (
            status !== "available" && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {unverified.has(mod.id) || paused ? (
                  <span className="text-xs text-muted-foreground">
                    {unverified.has(mod.id) ? gt`Not verified` : gt`Paused`}
                  </span>
                ) : null}
                <ModManageMenu
                  installed={!paused && !unverified.has(mod.id)}
                  name={m(mod.title)}
                  disabled={readOnly || (workspaceBlocked && !isGuestStarter(mod.id))}
                  items={[
                    {
                      label: paused ? gt`Resume` : gt`Pause`,
                      onSelect: () => change(mod.id, paused ? "installed" : "paused"),
                    },
                    { label: gt`Uninstall mod`, onSelect: () => void uninstall(mod) },
                  ]}
                />
              </div>
            )
          )
        }
      >
        <ModInformation mod={mod} />
      </ModCard>
    );
  }
  const starterBatch = starterBatchEntries(
    activity,
    state,
    filter === "all" ? catalog : discoverMods(filter, catalog),
    m,
    starterCard,
  );

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {heading}
        <AppFilterPicker
          value={filter}
          apps={apps}
          align="end"
          className="ml-auto w-40 min-w-0"
          onChange={setApp}
        />
      </div>
      <ModBatchNotice entries={starterBatch} />
      {loadFailed ? (
        <Alert variant="error">
          <AlertDescription>
            {gt`Could not check your installed mods.`}
            {retryStarterRead ? ` ${formatWorkspaceModFailure(m, starterFailure)}` : null}
          </AlertDescription>
          <AlertAction>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                retryStarterRead?.();
                if (reviewedUnavailable) void reviewed.refresh();
                if (host.failed) host.retry();
              }}
            >
              <T>Retry</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {installed.length > 0 || localRows.length > 0 || hostRows.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-card">
          {localRows.map((item, index) => (
            <li key={item.appId + ":" + item.id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <ModArtwork id={"cli" in item ? item.id : sidebarListing(item).promoId} small />
                <div className="min-w-28 flex-1">
                  <p className="text-sm font-medium">{item.name}</p>
                  <p className="text-xs text-muted-foreground">
                    <ModAppLabel app={apps.get(item.appId) ?? item.appId} />
                  </p>
                </div>
                {"cli" in item ? (
                  <InstalledModMenu
                    name={item.name}
                    remove={async () => {
                      const result = await removeWithRecovery(
                        { appId: item.appId, modId: item.id },
                        async () =>
                          (await removeCliMods(item.cli, [item.id])) ? "ok" : "declined",
                      );
                      if (result !== "ok" && result !== "declined")
                        throw new Error(gt`Could not remove this mod.`);
                    }}
                  />
                ) : (
                  !reviewed.error && (
                    <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                      {!item.installed && item.phase === "idle" && (
                        <Badge variant="outline">{gt`Not installed`}</Badge>
                      )}
                      <ReviewedAction item={item} controller={reviewed} management />
                    </div>
                  )
                )}
              </div>
              {!("cli" in item) &&
                !reviewed.error &&
                localRows.findIndex((other) => other.appId === item.appId) === index && (
                  <ModReopenNotice
                    appId={item.appId}
                    controller={reviewed}
                    undo={<ReviewedGroupUndo appId={item.appId} controller={reviewed} management />}
                  />
                )}
            </li>
          ))}
          {hostRows.map((mod) => {
            const unavailable =
              mod.appId === "zen" &&
              (Boolean(mod.unavailable) || isUnavailableZenMod(mod.appId, mod.id))
                ? gt`Not working. This mod isn’t available in Zen yet.`
                : mod.unavailable;
            return (
              <li key={mod.appId + ":" + mod.id} className="px-4">
                <ModCard
                  name={mod.title}
                  appId={mod.appId}
                  appName={apps.get(mod.appId) ?? mod.appId}
                  summary={mod.summary}
                  promoId={mod.appId + ":" + mod.id}
                  compact
                  feedback={
                    unavailable ? (
                      <p role="status" className="text-xs wrap-anywhere text-muted-foreground">
                        {unavailable}
                      </p>
                    ) : undefined
                  }
                  action={
                    <InstalledModMenu
                      name={mod.title}
                      installed={!unavailable}
                      remove={() => host.remove(mod.appId, mod.id)}
                    />
                  }
                />
              </li>
            );
          })}
          {installed.map((mod) => (
            <li key={mod.id} className="px-4">
              {starterCard(mod)}
            </li>
          ))}
        </ul>
      ) : loadFailed ? null : (
        <div className="flex flex-col items-start gap-3 rounded-xl border p-6">
          <p className="text-sm text-muted-foreground" role="status">
            {checking || (hasSource && (reviewed.loading || host.loading)) ? (
              <T>Checking installed mods…</T>
            ) : (
              <T>No mods installed yet.</T>
            )}
          </p>
        </div>
      )}
    </section>
  );
}

function InstalledModMenu({
  name,
  installed = true,
  remove,
}: {
  name: string;
  installed?: boolean;
  remove: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function uninstall() {
    setPending(true);
    setFailed(false);
    await remove().catch(() => setFailed(true));
    setPending(false);
  }
  return (
    <>
      {failed && (
        <span role="alert" className="text-sm text-destructive">
          {gt`Something went wrong. Try again.`}
        </span>
      )}
      <ModManageMenu
        installed={installed}
        name={name}
        disabled={pending}
        items={[{ label: gt`Uninstall mod`, onSelect: () => void uninstall() }]}
      />
    </>
  );
}

export function useModUninstall(change: (id: string, status: Status) => void) {
  const gt = useGT();
  const m = useMessages();
  return async (mod: StarterModOption) => {
    const confirmed = await requestConfirmDialog(
      gt`Uninstall ${{ name: m(mod.title) }} from ${{ app: firstPartyAppName(mod.appCatalogId, m(mod.appName)) }}?` +
        "\n" +
        gt`This removes the mod from your workspace and stops it from running.`,
      { variant: "destructive", confirmLabel: gt`Uninstall mod` },
    );
    if (confirmed) change(mod.id, "available");
  };
}

export function ModInformation({ mod }: { mod: StarterModOption }) {
  const m = useMessages();
  return (
    <div className="space-y-5">
      <p className="text-xs text-muted-foreground">{MOD_PUBLISHER}</p>
      <StoreHighlights id={mod.id} />
      <section className="space-y-1">
        <h3 className="text-sm font-semibold">
          <T>Compatible app versions</T>
        </h3>
        <p className="text-sm text-muted-foreground">{m(MOD_COMPATIBILITY)}</p>
      </section>
    </div>
  );
}
