import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon, PuzzleIcon, Share2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { usePrimarySettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "../../state/environments";
import { localPreviewAvailable } from "../customApps/customApp.logic";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { LOCAL_TRIAGE_MOD_ID, LocalTriageModActions } from "./LocalTriageModActions";
import { changeModStatus, discoverMods, modStatus, type ModState } from "./modState";

type Status = ReturnType<typeof modStatus>;

export function ModsPage() {
  const environmentId = usePrimaryEnvironmentId();
  const environmentUrl = useEnvironmentHttpBaseUrl(environmentId);
  const enabledStarterMods = usePrimarySettings((s) => s.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((s) => s.pausedStarterMods);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [saving, setSaving] = useState(false);

  return (
    <ModsStore
      state={{ enabledStarterMods, pausedStarterMods }}
      readOnly={environmentId === null || saving}
      localEnvironmentId={
        isElectron && localPreviewAvailable(environmentUrl) ? environmentId : null
      }
      save={(patch) => {
        setSaving(true);
        updateSettings(patch, {
          onFailed: () => setSaving(false),
          onSaved: () => setSaving(false),
        });
      }}
    />
  );
}

export function ModsStore({
  state,
  readOnly = false,
  localEnvironmentId = null,
  save,
}: {
  readonly state: ModState;
  readonly readOnly?: boolean;
  readonly localEnvironmentId?: EnvironmentId | null;
  readonly save: (state: ModState) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<"discover" | "installed">("discover");
  const [detail, setDetail] = useState<StarterModOption | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const matching = discoverMods("all");
  const featured = matching.filter((mod) => mod.featured);
  const recent = matching.filter((mod) => mod.isNew);
  const other = matching.filter((mod) => !mod.featured && !mod.isNew);
  const installed = STARTER_MODS.filter((mod) => modStatus(state, mod.id) !== "available");

  const openDetail = (mod: StarterModOption) => {
    setDetail(mod);
    setDetailOpen(true);
  };
  const change = (mod: StarterModOption, status: Status) =>
    save(changeModStatus(state, mod.id, status));
  const uninstall = async (mod: StarterModOption) => {
    const confirmed = await requestConfirmDialog(
      `${gt("Uninstall {name}?", { name: m(mod.title) })}\n${gt("This removes the saved installation and its pause state. The app uses its defaults. This listing has no active grants, scheduled runs, or records to remove.")}`,
      { variant: "destructive" },
    );
    if (confirmed) change(mod, "available");
  };

  return (
    <main className="flex h-dvh min-h-0 min-w-0 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <PuzzleIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">
          <T>Plugins</T>
        </span>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight">
                <T>Plugin Store</T>
              </h1>
              <p className="text-sm text-muted-foreground">
                <T>Discover and manage first-party plugins for your apps.</T>
              </p>
            </div>
            <Dialog>
              <DialogTrigger render={<Button variant="outline" />}>
                <Share2Icon />
                <T>Share your plugin</T>
              </DialogTrigger>
              <DialogPopup>
                <DialogHeader>
                  <DialogTitle>
                    <T>Coming soon: org sharing</T>
                  </DialogTitle>
                  <DialogDescription>
                    <T>
                      In Phase 2, you can submit a plugin for sharing within your organization.
                      Review its permission manifest and who can install it before submitting.
                    </T>
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose render={<Button />}>
                    <T>Done</T>
                  </DialogClose>
                </DialogFooter>
              </DialogPopup>
            </Dialog>
          </div>
          <ToggleGroup
            aria-label={gt("Plugin Store view")}
            value={[tab]}
            onValueChange={([value]) => {
              if (value === "discover" || value === "installed") setTab(value);
            }}
          >
            <Toggle value="discover">
              <T>Discover</T>
            </Toggle>
            <Toggle value="installed">
              <T>Installed</T>
            </Toggle>
          </ToggleGroup>
          {tab === "discover" ? (
            <>
              {featured.length > 0 ? (
                <ListingSection title={gt("Featured")} mods={featured} open={openDetail} />
              ) : null}
              {recent.length > 0 ? (
                <ListingSection title={gt("New")} mods={recent} open={openDetail} />
              ) : null}
              {other.length > 0 ? (
                <ListingSection title={gt("More plugins")} mods={other} open={openDetail} />
              ) : null}
              {matching.length === 0 ? (
                <p className="rounded-xl border p-6 text-sm text-muted-foreground">
                  <T>No plugins for this app yet.</T>
                </p>
              ) : null}
            </>
          ) : installed.length > 0 ? (
            <ul className="divide-y rounded-xl border bg-card">
              {installed.map((mod) => {
                const paused = modStatus(state, mod.id) === "paused";
                return (
                  <li key={mod.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-40 flex-1">
                      <Button variant="link" size="sm" onClick={() => openDetail(mod)}>
                        {m(mod.title)}
                      </Button>
                      <p className="text-xs text-muted-foreground">{m(mod.appName)}</p>
                    </div>
                    <Badge variant="outline">{paused ? <T>Paused</T> : <T>Installed</T>}</Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={readOnly}
                      onClick={() => change(mod, paused ? "installed" : "paused")}
                    >
                      {paused ? (
                        <>
                          <PlayIcon />
                          <T>Resume</T>
                        </>
                      ) : (
                        <>
                          <PauseIcon />
                          <T>Pause</T>
                        </>
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={readOnly}
                      onClick={() => void uninstall(mod)}
                    >
                      <T>Uninstall</T>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-xl border p-6">
              <p className="text-sm text-muted-foreground">
                <T>No plugins installed yet.</T>
              </p>
              <Button variant="outline" onClick={() => setTab("discover")}>
                <T>Browse plugins</T>
              </Button>
            </div>
          )}
        </div>
      </div>
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetPopup>
          {detail ? (
            <ModDetail
              mod={detail}
              status={modStatus(state, detail.id)}
              readOnly={readOnly}
              change={(status) => change(detail, status)}
              uninstall={() => void uninstall(detail)}
              localActions={
                detail.id === LOCAL_TRIAGE_MOD_ID && localEnvironmentId ? (
                  <LocalTriageModActions
                    environmentId={localEnvironmentId}
                    onOpen={() => setDetailOpen(false)}
                  />
                ) : null
              }
            />
          ) : null}
        </SheetPopup>
      </Sheet>
    </main>
  );
}

function ListingSection({
  title,
  mods,
  open,
}: {
  readonly title: string;
  readonly mods: readonly StarterModOption[];
  readonly open: (mod: StarterModOption) => void;
}) {
  const m = useMessages();
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {mods.map((mod) => (
          <button
            type="button"
            key={mod.id}
            onClick={() => open(mod)}
            className="flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border bg-card text-left shadow-xs transition-colors hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ModPreviewArt
              appCatalogId={mod.appCatalogId}
              appIcon={mod.appIcon}
              appName={m(mod.appName)}
            />
            <div className="space-y-1 p-3">
              <p className="text-xs text-muted-foreground">{m(mod.appName)}</p>
              <h3 className="text-sm font-medium">{m(mod.title)}</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">{m(mod.tagline)}</p>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

function ModDetail({
  mod,
  status,
  readOnly,
  change,
  uninstall,
  localActions,
}: {
  readonly mod: StarterModOption;
  readonly status: Status;
  readonly readOnly: boolean;
  readonly change: (status: Status) => void;
  readonly uninstall: () => void;
  readonly localActions: ReactNode;
}) {
  const m = useMessages();
  return (
    <>
      <SheetHeader>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{m(mod.appName)}</Badge>
          <span className="text-xs text-muted-foreground">{MOD_PUBLISHER}</span>
        </div>
        <SheetTitle>{m(mod.title)}</SheetTitle>
        <SheetDescription>{m(mod.tagline)}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
        <ModPreviewArt
          appCatalogId={mod.appCatalogId}
          appIcon={mod.appIcon}
          appName={m(mod.appName)}
          className="rounded-xl border"
        />
        {localActions}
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
      <div className="flex flex-wrap justify-end gap-2 border-t px-6 py-4">
        {status === "available" ? (
          <Button disabled={readOnly} onClick={() => change("installed")}>
            <T>Install</T>
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={readOnly} onClick={uninstall}>
              <T>Uninstall</T>
            </Button>
            <Button
              disabled={readOnly}
              onClick={() => change(status === "paused" ? "installed" : "paused")}
            >
              {status === "paused" ? <T>Resume</T> : <T>Pause</T>}
            </Button>
          </>
        )}
      </div>
    </>
  );
}
