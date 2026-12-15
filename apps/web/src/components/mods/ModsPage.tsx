import { StoreHighlights } from "../launcher/StoreHighlights";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, PauseIcon, PlayIcon, PuzzleIcon, Share2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { trackDesktopEvent } from "../../lib/analytics";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { editors } from "../launcher/library";
import { ModReopenNotice } from "../launcher/ModReopenNotice";
import { ReviewedAction, ReviewedGroupUndo } from "../launcher/ReviewedAction";
import { hasSource } from "../launcher/sourceClient";
import { useReviewedMods } from "../launcher/useReviewedMods";
import { descriptionFor } from "../launcher/storeDescriptions";
import { StoreModArt } from "../launcher/StoreModArt";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { discoverMods, modStatus, type ModState } from "./modState";
import { useStarterModInstaller } from "./useStarterModInstaller";

type Status = ReturnType<typeof modStatus>;

function updatePendingSignup(email: string, offline: boolean) {
  try {
    const key = "t3:mod-sharing-waitlist:pending";
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(stored) || !stored.every((entry) => typeof entry === "string")) return false;
    const pending = new Set<string>(stored);
    if (offline) pending.add(email);
    else if (!pending.delete(email)) return true;
    if (pending.size) localStorage.setItem(key, JSON.stringify([...pending]));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function ModSharingWaitlist({ signedInEmail }: { signedInEmail: string }) {
  const waitlistRequest = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the pending signup if the account changes or the Store closes.
  useEffect(() => () => waitlistRequest.current?.abort(), []);
  const [waitlistEmail, setWaitlistEmail] = useState(signedInEmail);
  const [waitlistState, setWaitlistState] = useState<
    "idle" | "submitting" | "joined" | "offline" | "error"
  >("idle");
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setWaitlistEmail(signedInEmail);
          setWaitlistState("idle");
        } else {
          waitlistRequest.current?.abort();
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>
        <Share2Icon />
        <T>Share your mod</T>
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Mod sharing coming soon</T>
          </DialogTitle>
          <DialogDescription>
            <T>Get an email when you can share your mods with your team.</T>
          </DialogDescription>
        </DialogHeader>
        {waitlistState === "joined" ? (
          <>
            <p
              role="status"
              className="mx-6 rounded-lg border bg-muted/40 px-3 py-2 text-sm font-medium"
            >
              <CheckIcon aria-hidden="true" className="mr-2 inline size-4 text-primary" />
              <T>You're on the list</T>
            </p>
            <DialogFooter>
              <DialogClose render={<Button />}>
                <T>Done</T>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (waitlistState === "submitting") return;
              const email = waitlistEmail.trim();
              const request = new AbortController();
              waitlistRequest.current = request;
              setWaitlistState("submitting");
              try {
                const response = await fetch("/api/mod-sharing-waitlist", {
                  method: "POST",
                  signal: request.signal,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email }),
                });
                if (request.signal.aborted) return;
                if (!response.ok) {
                  trackDesktopEvent("desktop.mod.waitlist_submitted", { outcome: "error" });
                  setWaitlistState("error");
                  return;
                }
                updatePendingSignup(email, false);
                trackDesktopEvent("desktop.mod.waitlist_submitted", { outcome: "joined" });
                setWaitlistState("joined");
              } catch {
                if (request.signal.aborted) return;
                const savedOffline = updatePendingSignup(email, true);
                trackDesktopEvent("desktop.mod.waitlist_submitted", {
                  outcome: savedOffline ? "offline" : "error",
                });
                setWaitlistState(savedOffline ? "offline" : "error");
              }
            }}
          >
            <div className="space-y-2 px-6">
              <label htmlFor="mod-sharing-waitlist-email" className="text-sm font-medium">
                <T>Email address</T>
              </label>
              <Input
                id="mod-sharing-waitlist-email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                disabled={waitlistState === "submitting"}
                value={waitlistEmail}
                onChange={(event) => {
                  setWaitlistEmail(event.target.value);
                  setWaitlistState("idle");
                }}
              />
              {waitlistState === "offline" ? (
                <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
                  <T>
                    Saved on this device. We couldn't reach the server, so your signup hasn't been
                    sent yet.
                  </T>
                </p>
              ) : waitlistState === "error" ? (
                <p role="alert" className="text-sm text-destructive">
                  <T>Couldn't save your signup. Please try again.</T>
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose render={<Button variant="ghost" type="button" />}>
                <T>Cancel</T>
              </DialogClose>
              <Button type="submit" disabled={waitlistState === "submitting"}>
                {waitlistState === "submitting" ? (
                  <T>Joining…</T>
                ) : waitlistState === "offline" ? (
                  <T>Retry</T>
                ) : (
                  <T>Join waitlist</T>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

export function ModsPage() {
  const environmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const signedInEmail = providers?.find((provider) => provider.auth.status === "authenticated")
    ?.auth.email;
  const gt = useGT();
  const { state, ready, available, resolved, saving, checking, error, refresh, change } =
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
      issue={
        error === "sign-in-required"
          ? gt("Sign in to a built-in app to check your installed mods.")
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
  catalog = STARTER_MODS,
  checking = false,
  change,
  issue,
  retry,
  signedInEmail,
}: {
  readonly state: ModState;
  readonly readOnly?: boolean;
  readonly catalog?: readonly StarterModOption[];
  readonly checking?: boolean;
  readonly change: (id: string, status: Status) => void;
  readonly issue?: string | undefined;
  readonly retry?: (() => void) | undefined;
  readonly signedInEmail?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<"discover" | "installed">("discover");
  const [app, setApp] = useState("all");
  const [detail, setDetail] = useState<StarterModOption | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const showLocal = tab === "installed" && hasSource;
  const reviewed = useReviewedMods(showLocal);
  const local = reviewed.items.filter((item) => item.installed || item.canUndo);
  const apps = new Map(catalog.map((mod) => [mod.appCatalogId, m(mod.appName)]));
  for (const { appId } of local) {
    apps.set(appId, editors.find((editor) => editor.id === appId)?.name ?? appId);
  }
  const filter = apps.has(app) ? app : "all";
  const matching = discoverMods(filter, catalog);
  const localRows = local.filter((item) => filter === "all" || item.appId === filter);
  const featured = matching.filter((mod) => mod.featured);
  const recent = matching.filter((mod) => mod.isNew && !mod.featured);
  const other = matching.filter((mod) => !mod.featured && !mod.isNew);
  const installed = matching.filter((mod) => modStatus(state, mod.id) !== "available");

  const openDetail = (mod: StarterModOption) => {
    setDetail(mod);
    setDetailOpen(true);
  };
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
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight">
                <T>Mod Store</T>
              </h1>
              <p className="text-sm text-muted-foreground">
                <T>Turn on first-party mods for your apps.</T>
              </p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <ModSharingWaitlist key={signedInEmail} signedInEmail={signedInEmail ?? ""} />
              <Select value={filter} onValueChange={(value) => value && setApp(value)}>
                <SelectTrigger aria-label={gt("Filter by app")} size="sm">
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
          <ToggleGroup
            aria-label={gt("Mod Store view")}
            value={[tab]}
            onValueChange={([value]) => {
              if (value === "discover" && !catalog.some((mod) => mod.appCatalogId === app))
                setApp("all");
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
          {showLocal && reviewed.error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
            >
              {gt("Could not check your installed mods.")}
              <Button size="sm" variant="outline" onClick={() => void reviewed.refresh()}>
                <T>Retry</T>
              </Button>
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
                  <T>No mods yet.</T>
                </p>
              )}
            </>
          ) : installed.length > 0 || localRows.length > 0 ? (
            <ul className="divide-y rounded-xl border bg-card">
              {localRows.map((item, index) => (
                <li key={item.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-40 flex-1">
                      <p className="text-sm font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground">{apps.get(item.appId)}</p>
                    </div>
                    {!reviewed.error && (
                      <div className="flex flex-wrap items-center gap-2">
                        {!item.installed && item.phase === "idle" && (
                          <Badge variant="outline">{gt("Not installed")}</Badge>
                        )}
                        <ReviewedAction
                          item={item}
                          controller={reviewed}
                          footer={!item.installed && item.phase === "idle"}
                        />
                      </div>
                    )}
                  </div>
                  {!reviewed.error &&
                    localRows.findIndex((other) => other.appId === item.appId) === index && (
                      <>
                        <ReviewedGroupUndo appId={item.appId} controller={reviewed} />
                        <ModReopenNotice appId={item.appId} />
                      </>
                    )}
                </li>
              ))}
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
              {!issue && !(showLocal && reviewed.error) ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {checking || (showLocal && reviewed.loading) ? (
                    <T>Checking installed mods…</T>
                  ) : filter === "all" ? (
                    <T>No mods installed yet.</T>
                  ) : (
                    <T>No installed mods for this app.</T>
                  )}
                </p>
              ) : null}
              {matching.length > 0 ? (
                <Button variant="outline" onClick={() => setTab("discover")}>
                  <T>Browse mods</T>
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
          <ModPreviewArt modId={mod.id} />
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

export function ModDetail({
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
        <StoreModArt modId={mod.id} name={m(mod.title)} detail />
        <p className="text-sm leading-relaxed">{descriptionFor(mod.id)}</p>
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
