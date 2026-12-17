import { firstPartyAppName } from "@agent-native/shell/appNames";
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
import { StoreModArt } from "../launcher/StoreModArt";
import { ModArtwork } from "../launcher/ModArtwork";
import { sidebarListing } from "../launcher/SidebarModCard";
import { ModCard } from "../launcher/ModCard";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  STARTER_MODS,
  type StarterModOption,
} from "../onboarding/starterCatalog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
                <T>Installed</T>
              </h1>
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
          {hasSource && reviewed.error ? (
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
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline">
                            {paused ? <T>Paused</T> : <T>Installed</T>}
                          </Badge>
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
              {!issue && !(hasSource && reviewed.error) ? (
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
