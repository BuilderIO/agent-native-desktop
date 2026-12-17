import { isDispatchStarterSetupId } from "@agent-native/shell";
import { firstPartyAppName } from "@agent-native/shell/appNames";
import { SharingWaitlist } from "../launcher/SharingWaitlist";
import { StoreHighlights } from "../launcher/StoreHighlights";
import { T, useGT, useMessages } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { editors } from "../launcher/library";
import { ModReopenNotice } from "../launcher/ModReopenNotice";
import { ReviewedAction, ReviewedGroupUndo } from "../launcher/ReviewedAction";
import { hasSource } from "../launcher/sourceClient";
import { useReviewedMods } from "../launcher/useReviewedMods";
import { StoreModArt } from "../launcher/StoreModArt";
import { ModArtwork } from "../launcher/ModArtwork";
import { sidebarListing } from "../launcher/SidebarModCard";
import { ModCard } from "../launcher/ModCard";
import { ModManageMenu } from "../launcher/ModManageMenu";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { discoverMods, modStatus, type ModState } from "./modState";
import { useStarterModInstaller } from "./useStarterModInstaller";

type Status = ReturnType<typeof modStatus>;

export function ModsPage() {
  const environmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const signedInEmail = providers?.find((provider) => provider.auth.status === "authenticated")
    ?.auth.email;
  const { state, ready, available, resolved, saving, checking, error, change } =
    useStarterModInstaller({
      observe: true,
    });
  return (
    <ModsStore
      state={state}
      {...(signedInEmail === undefined ? {} : { signedInEmail })}
      catalog={STARTER_MODS.filter(
        (mod) => !mod.requiresCatalog || available?.some((id) => id === mod.id),
      )}
      readOnly={!ready || !resolved || saving || checking || !!error}
      checking={ready && (checking || (!resolved && !error))}
      change={(id, status) => void change(id, status)}
      signInRequired={error === "sign-in-required"}
    />
  );
}

export function ModsStore({
  state,
  readOnly = false,
  catalog = STARTER_MODS,
  checking = false,
  change,
  signInRequired = false,
  signedInEmail,
}: {
  readonly state: ModState;
  readonly readOnly?: boolean;
  readonly catalog?: readonly StarterModOption[];
  readonly checking?: boolean;
  readonly change: (id: string, status: Status) => void;
  readonly signInRequired?: boolean;
  readonly signedInEmail?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [app, setApp] = useState("all");
  const reviewed = useReviewedMods(hasSource);
  const local = reviewed.items.filter((item) => item.installed || item.canUndo);
  const appName = (mod: StarterModOption) => firstPartyAppName(mod.appCatalogId, m(mod.appName));
  const apps = new Map(catalog.map((mod) => [mod.appCatalogId, appName(mod)]));
  for (const { appId } of local) {
    apps.set(appId, editors.find((editor) => editor.id === appId)?.name ?? appId);
  }
  const filter = apps.has(app) ? app : "all";
  const matching = discoverMods(filter, catalog);
  const localRows = local.filter((item) => filter === "all" || item.appId === filter);
  const installed = matching.filter((mod) => modStatus(state, mod.id) !== "available");
  // Built-in app mods live in the signed-in workspace. Without it their state is a local guess.
  const unverified = new Set(
    signInRequired
      ? installed.filter((mod) => isDispatchStarterSetupId(mod.id)).map((m) => m.id)
      : [],
  );

  const uninstall = useModUninstall(change);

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
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              <T>Installed</T>
            </h1>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              <SharingWaitlist kind="mod" key={signedInEmail} signedInEmail={signedInEmail ?? ""} />
              <Select value={filter} onValueChange={(value) => value && setApp(value)}>
                <SelectTrigger aria-label={gt("Filter by app")} size="sm" className="w-40 min-w-0">
                  <SelectValue>{apps.get(filter) ?? <T>All apps</T>}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="all">
                    <T>All apps</T>
                  </SelectItem>
                  {[...apps]
                    .sort(([, a], [, b]) => a.localeCompare(b))
                    .map(([id, name]) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          {hasSource && reviewed.error ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
              role="alert"
            >
              <span>{gt("Could not check your installed mods.")}</span>
              <Button size="sm" variant="outline" onClick={() => void reviewed.refresh()}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null}
          {installed.length > 0 || localRows.length > 0 ? (
            <ul className="divide-y rounded-xl border bg-card">
              {localRows.map((item, index) => (
                <li key={item.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <ModArtwork id={sidebarListing(item).promoId} small />
                    <div className="min-w-40 flex-1">
                      <p className="text-sm font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground">{apps.get(item.appId)}</p>
                    </div>
                    {!reviewed.error && (
                      <div className="flex flex-wrap items-center gap-2">
                        {!item.installed && item.phase === "idle" && (
                          <Badge variant="outline">{gt("Not installed")}</Badge>
                        )}
                        <ReviewedAction item={item} controller={reviewed} management />
                      </div>
                    )}
                  </div>
                  {!reviewed.error &&
                    localRows.findIndex((other) => other.appId === item.appId) === index && (
                      <>
                        <ReviewedGroupUndo appId={item.appId} controller={reviewed} management />
                        <ModReopenNotice appId={item.appId} />
                      </>
                    )}
                </li>
              ))}
              {installed.map((mod) => {
                const paused = modStatus(state, mod.id) === "paused";
                return (
                  <li key={mod.id} className="px-4">
                    <ModCard
                      name={m(mod.title)}
                      summary={appName(mod)}
                      promoId={mod.id}
                      compact
                      fallbackGallery={<StoreModArt modId={mod.id} name={m(mod.title)} detail />}
                      action={
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {unverified.has(mod.id) || paused ? (
                            <span className="text-xs text-muted-foreground">
                              {unverified.has(mod.id) ? gt("Not verified") : gt("Paused")}
                            </span>
                          ) : null}
                          <ModManageMenu
                            name={m(mod.title)}
                            disabled={readOnly}
                            items={[
                              {
                                label: paused ? gt("Resume") : gt("Pause"),
                                onSelect: () => change(mod.id, paused ? "installed" : "paused"),
                              },
                              { label: gt("Uninstall"), onSelect: () => void uninstall(mod) },
                            ]}
                          />
                        </div>
                      }
                    >
                      <ModInformation mod={mod} />
                    </ModCard>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-xl border p-6">
              {!(hasSource && reviewed.error) ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {checking || (hasSource && reviewed.loading) ? (
                    <T>Checking installed mods…</T>
                  ) : filter === "all" ? (
                    <T>No mods installed yet.</T>
                  ) : (
                    <T>No installed mods for this app.</T>
                  )}
                </p>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

export function useModUninstall(change: (id: string, status: Status) => void) {
  const gt = useGT();
  const m = useMessages();
  return async (mod: StarterModOption) => {
    const confirmed = await requestConfirmDialog(gt("Uninstall {name}?", { name: m(mod.title) }), {
      variant: "destructive",
    });
    if (confirmed) change(mod.id, "available");
  };
}

export function ModInformation({ mod }: { mod: StarterModOption }) {
  const m = useMessages();
  return (
    <div className="space-y-5">
      {" "}
      <p className="text-xs text-muted-foreground">{MOD_PUBLISHER}</p>
      <StoreHighlights id={mod.id} />
      <section className="space-y-1">
        <h3 className="text-sm font-semibold">
          <T>Compatible app versions</T>
        </h3>
        <p className="text-sm text-muted-foreground">{m(MOD_COMPATIBILITY)}</p>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">
          <T>Requested permissions</T>
        </h3>
        <dl className="grid gap-3 rounded-xl border p-3 text-sm">
          <div>
            <dt className="font-medium">
              <T>Data access</T>
            </dt>
            <dd className="text-muted-foreground">{m(mod.permissions.data)}</dd>
          </div>
          <div>
            <dt className="font-medium">
              <T>Allowed actions</T>
            </dt>
            <dd className="text-muted-foreground">{m(mod.permissions.actions)}</dd>
          </div>
          <div>
            <dt className="font-medium">
              <T>Triggers</T>
            </dt>
            <dd className="text-muted-foreground">{m(mod.permissions.triggers)}</dd>
          </div>
          <div>
            <dt className="font-medium">
              <T>Network destinations</T>
            </dt>
            <dd className="text-muted-foreground">
              <T>No external destinations requested.</T>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
