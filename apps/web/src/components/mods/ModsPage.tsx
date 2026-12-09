import { T, useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon, PuzzleIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  STARTER_PROMPTS,
  type StarterModOption,
  type StarterPrompt,
} from "../onboarding/starterCatalog";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { discoverMods, modStatus, type ModState } from "./modState";
import { useStarterModInstaller } from "./useStarterModInstaller";

type Status = ReturnType<typeof modStatus>;

export function ModsPage() {
  const gt = useGT();
  const { state, ready, saving, checking, error, refresh, change } = useStarterModInstaller({
    observe: true,
  });
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();

  const openPrompt = async (prompt: StarterPrompt) => {
    if (!defaultProjectRef) return;
    try {
      if (await handleNewThread(defaultProjectRef, { fresh: true, prompt: prompt.prompt })) return;
    } catch {
      // The draft was not opened. Leave the listing available to retry.
    }
    toastManager.add({ type: "error", title: gt("Could not open the chat draft") });
  };

  return (
    <ModsStore
      state={state}
      readOnly={!ready || saving || checking}
      checking={checking}
      change={(id, status) => void change(id, status)}
      openPrompt={defaultProjectRef ? (prompt) => void openPrompt(prompt) : undefined}
      issue={
        error === "sign-in-required"
          ? gt("Sign in to a Labs app to check your installed mods.")
          : error === "unavailable"
            ? gt("Could not check your installed mods.")
            : undefined
      }
      retry={ready && !saving && !checking ? refresh : undefined}
    />
  );
}

export function ModsStore({
  state,
  readOnly = false,
  checking = false,
  change,
  openPrompt,
  issue,
  retry,
}: {
  readonly state: ModState;
  readonly readOnly?: boolean;
  readonly checking?: boolean;
  readonly change: (id: string, status: Status) => void;
  readonly openPrompt?: ((prompt: StarterPrompt) => void) | undefined;
  readonly issue?: string | undefined;
  readonly retry?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<"discover" | "installed">("discover");
  const [detail, setDetail] = useState<StarterModOption | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const matching = discoverMods("all");
  const featured = matching.filter((mod) => mod.featured);
  const recent = matching.filter((mod) => mod.isNew && !mod.featured);
  const other = matching.filter((mod) => !mod.featured && !mod.isNew);
  const installed = STARTER_MODS.filter((mod) => modStatus(state, mod.id) !== "available");

  const openDetail = (mod: StarterModOption) => {
    setDetail(mod);
    setDetailOpen(true);
  };
  const uninstall = async (mod: StarterModOption) => {
    const confirmed = await requestConfirmDialog(gt("Uninstall {name}?", { name: m(mod.title) }), {
      variant: "destructive",
    });
    if (confirmed) change(mod.id, "available");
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
          {issue ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
              role="status"
            >
              <span>{issue}</span>
              {retry ? (
                <Button size="sm" variant="outline" onClick={retry}>
                  <T>Retry</T>
                </Button>
              ) : null}
            </div>
          ) : null}
          {tab === "discover" ? (
            <>
              {matching.length > 0 ? (
                <DiscoverGrid
                  mods={[...featured, ...recent, ...other]}
                  state={state}
                  readOnly={readOnly}
                  open={openDetail}
                  change={change}
                />
              ) : (
                <p className="rounded-xl border p-6 text-sm text-muted-foreground">
                  <T>No plugins yet.</T>
                </p>
              )}
              {openPrompt ? (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold">
                    <T>Chat templates</T>
                  </h2>
                  <ul className="divide-y rounded-xl border bg-card">
                    {STARTER_PROMPTS.map((prompt) => (
                      <li key={prompt.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-40 flex-1 space-y-1">
                          <p className="text-xs text-muted-foreground">{m(prompt.appName)}</p>
                          <h3 className="text-sm font-medium">{m(prompt.title)}</h3>
                          <p className="text-xs text-muted-foreground">{m(prompt.tagline)}</p>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => openPrompt(prompt)}>
                          <T>Open chat draft</T>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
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
                      onClick={() => change(mod.id, paused ? "installed" : "paused")}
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
              {!issue ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {checking ? <T>Checking installed plugins…</T> : <T>No plugins installed yet.</T>}
                </p>
              ) : null}
              {matching.length > 0 ? (
                <Button variant="outline" onClick={() => setTab("discover")}>
                  <T>Browse plugins</T>
                </Button>
              ) : null}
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
              change={(status) => change(detail.id, status)}
              uninstall={() => void uninstall(detail)}
            />
          ) : null}
        </SheetPopup>
      </Sheet>
    </main>
  );
}

function DiscoverGrid({
  mods,
  state,
  readOnly,
  open,
  change,
}: {
  readonly mods: readonly StarterModOption[];
  readonly state: ModState;
  readonly readOnly: boolean;
  readonly open: (mod: StarterModOption) => void;
  readonly change: (id: string, status: Status) => void;
}) {
  const m = useMessages();
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {mods.map((mod) => (
        <li key={mod.id} className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs">
          <ModPreviewArt
            modId={mod.id}
            appCatalogId={mod.appCatalogId}
            appIcon={mod.appIcon}
            appName={m(mod.appName)}
            className="h-24 grayscale"
          />
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 p-3">
            <p className="col-span-full text-xs text-muted-foreground">{m(mod.appName)}</p>
            <h3 className="text-sm">
              <InlineButton
                className="[--inline-button-text-align:start] [--inline-button-white-space:normal]"
                onClick={() => open(mod)}
              >
                {m(mod.title)}
              </InlineButton>
            </h3>
            <Switch
              size="sm"
              aria-label={m(mod.title)}
              checked={modStatus(state, mod.id) === "installed"}
              disabled={readOnly}
              onCheckedChange={(checked) => change(mod.id, checked ? "installed" : "paused")}
            />
            <p className="col-span-full text-xs leading-relaxed text-muted-foreground">
              {m(mod.tagline)}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ModDetail({
  mod,
  status,
  readOnly,
  change,
  uninstall,
}: {
  readonly mod: StarterModOption;
  readonly status: Status;
  readonly readOnly: boolean;
  readonly change: (status: Status) => void;
  readonly uninstall: () => void;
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
          modId={mod.id}
          appCatalogId={mod.appCatalogId}
          appIcon={mod.appIcon}
          appName={m(mod.appName)}
          className="rounded-xl border"
        />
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
