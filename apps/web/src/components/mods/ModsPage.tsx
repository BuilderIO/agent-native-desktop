import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  PauseIcon,
  PlayIcon,
  PuzzleIcon,
  Share2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { usePrimarySettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import {
  MOD_COMPATIBILITY,
  MOD_PUBLISHER,
  ONBOARDING_APPS,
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
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { changeModStatus, discoverMods, modStatus, type ModState } from "./modState";

const APP_FILTERS = ONBOARDING_APPS.filter(
  (app) => app.tier === "beta" || STARTER_MODS.some((mod) => mod.appCatalogId === app.catalogId),
);
const BRAIN = STARTER_MODS.find((mod) => mod.appCatalogId === "brain-2");

const RECIPES = [
  {
    id: "recipe-meeting-notes-to-todos",
    title: msg("Meeting notes to To-Dos"),
    apps: msg("Granola, Meeting Notes, Tasks"),
    description: msg(
      "After a meeting in Granola or the built-in meeting recorder, Advisor suggests prioritized To-Dos from your notes. Review the card, choose Yes, and open Tasks beside your notes.",
    ),
    prompt: msg(
      "Help me customize the Meeting notes to To-Dos recipe. After a meeting in Granola or the built-in meeting recorder, suggest prioritized To-Dos in Advisor. Only add them to Tasks after I click Yes, then open Tasks on the right.",
    ),
  },
  {
    id: "recipe-slack-requests-to-todos",
    title: msg("Slack requests to To-Dos"),
    apps: msg("Slack, Tasks"),
    description: msg(
      "Turn requests directed to you into items in a Slack follow-ups list, with a link back to the message. Complete them when you reply that they’re done or mark them off.",
    ),
    prompt: msg(
      "Help me customize the Slack requests to To-Dos recipe. Add requests directed to me to a Slack follow-ups list in Tasks, include a deep link to each Slack message, and complete an item when I reply that it is done or mark it off.",
    ),
  },
  {
    id: "recipe-vip-mail-slack-alerts",
    title: msg("VIP Mail & Slack Alerts"),
    apps: msg("Mail, Slack, Advisor"),
    description: msg(
      "Watch incoming Mail and Slack for urgent messages from people and direct mentions, then surface high-priority items in Advisor.",
    ),
    prompt: msg(
      "Help me customize the VIP Mail & Slack Alerts recipe. Monitor incoming Mail and Slack for urgent human messages and direct mentions, and surface high-priority items in Advisor.",
    ),
  },
  {
    id: "recipe-morning-rollup",
    title: msg("Morning Rollup"),
    apps: msg("Slack, Mail, Tasks, Calendar, Advisor"),
    description: msg(
      "Every morning, get a crisp rollup of high-priority Slack messages, prioritized emails, and today’s key tasks and meetings.",
    ),
    prompt: msg(
      "Help me customize the Morning Rollup recipe. Every morning, show me a crisp rollup of my high-priority Slack messages, prioritized emails, and today's key tasks and meetings. Ask what time I want it and which Slack channels to include.",
    ),
  },
] as const;

type Status = ReturnType<typeof modStatus>;

export function ModsPage() {
  const environmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const signedInEmail = providers?.find((provider) => provider.auth.status === "authenticated")
    ?.auth.email;
  const enabledStarterMods = usePrimarySettings((s) => s.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((s) => s.pausedStarterMods);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const [saving, setSaving] = useState(false);

  return (
    <ModsStore
      state={{ enabledStarterMods, pausedStarterMods }}
      {...(signedInEmail === undefined ? {} : { signedInEmail })}
      readOnly={environmentId === null || saving}
      askAdvisor={(prompt) => {
        if (defaultProjectRef) void handleNewThread(defaultProjectRef, { fresh: true, prompt });
      }}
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
  save,
  askAdvisor,
  signedInEmail,
}: {
  readonly state: ModState;
  readonly readOnly?: boolean;
  readonly save: (state: ModState) => void;
  readonly askAdvisor?: (prompt: string) => void;
  readonly signedInEmail?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<"discover" | "installed" | "recipes">("discover");
  const [app, setApp] = useState("all");
  const [detail, setDetail] = useState<StarterModOption | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [waitlistEmail, setWaitlistEmail] = useState(signedInEmail ?? "");
  const [waitlistState, setWaitlistState] = useState<
    "idle" | "submitting" | "joined" | "offline" | "error"
  >("idle");
  const matching = discoverMods(app);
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
                <T>Discover and manage first-party mods for your apps.</T>
              </p>
            </div>
            <Dialog
              onOpenChange={(open) => {
                if (open) {
                  setWaitlistEmail(signedInEmail ?? "");
                  setWaitlistState("idle");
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
                      className="rounded-lg border bg-muted/40 px-3 py-2 text-sm font-medium"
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
                ) : waitlistState === "offline" ? (
                  <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
                    <T>
                      Saved on this device. We couldn't reach the server, so your signup hasn't been
                      sent yet.
                    </T>
                  </p>
                ) : (
                  <form
                    className="space-y-3"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const email = waitlistEmail.trim();
                      setWaitlistState("submitting");
                      try {
                        const response = await fetch("/api/mod-sharing-waitlist", {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({ email }),
                        });
                        if (!response.ok) {
                          setWaitlistState("error");
                          return;
                        }
                        setWaitlistState("joined");
                      } catch {
                        try {
                          const key = "t3:mod-sharing-waitlist:pending";
                          const pending = JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
                          localStorage.setItem(
                            key,
                            JSON.stringify([...new Set([...pending, email])]),
                          );
                          setWaitlistState("offline");
                        } catch {
                          setWaitlistState("error");
                        }
                      }
                    }}
                  >
                    <label htmlFor="mod-sharing-waitlist-email" className="text-sm font-medium">
                      <T>Email address</T>
                    </label>
                    <Input
                      id="mod-sharing-waitlist-email"
                      type="email"
                      autoComplete="email"
                      required
                      maxLength={254}
                      value={waitlistEmail}
                      onChange={(event) => setWaitlistEmail(event.target.value)}
                    />
                    {waitlistState === "error" ? (
                      <p role="alert" className="text-sm text-destructive">
                        <T>Couldn't save your signup. Please try again.</T>
                      </p>
                    ) : null}
                    <DialogFooter>
                      <DialogClose render={<Button variant="ghost" type="button" />}>
                        <T>Cancel</T>
                      </DialogClose>
                      <Button type="submit" disabled={waitlistState === "submitting"}>
                        {waitlistState === "submitting" ? <T>Joining…</T> : <T>Join waitlist</T>}
                      </Button>
                    </DialogFooter>
                  </form>
                )}
              </DialogPopup>
            </Dialog>
          </div>
          <ToggleGroup
            aria-label={gt("Mod Store view")}
            value={[tab]}
            onValueChange={([value]) => {
              if (value === "discover" || value === "installed" || value === "recipes")
                setTab(value);
            }}
          >
            <Toggle value="discover">
              <T>Discover</T>
            </Toggle>
            <Toggle value="installed">
              <T>Installed</T>
            </Toggle>
            <Toggle value="recipes">
              <T>Recipes</T>
            </Toggle>
          </ToggleGroup>
          {tab === "recipes" ? (
            <section className="space-y-3" aria-label={gt("Cross-app recipes")}>
              <p className="max-w-3xl text-sm text-muted-foreground">
                <T>Connect your apps with ready-to-customize workflows.</T>
              </p>
              <ul className="grid gap-3 lg:grid-cols-2">
                {RECIPES.map((recipe) => {
                  const enabled = state.enabledStarterMods.includes(recipe.id);
                  return (
                    <li
                      key={recipe.id}
                      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 shadow-xs"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <h2 className="text-sm font-semibold">{m(recipe.title)}</h2>
                          {enabled ? (
                            <Badge variant="outline" className="shrink-0">
                              <T>Enabled</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">{m(recipe.apps)}</p>
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          {m(recipe.description)}
                        </p>
                      </div>
                      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                        <Button
                          size="sm"
                          variant={enabled ? "outline" : "default"}
                          disabled={readOnly}
                          onClick={() => {
                            const active = state.enabledStarterMods.filter(
                              (id) => id !== recipe.id,
                            );
                            if (!enabled) active.push(recipe.id);
                            save({ ...state, enabledStarterMods: active });
                          }}
                        >
                          {enabled ? <CheckIcon /> : null}
                          {enabled ? <T>Enabled</T> : <T>Enable</T>}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!askAdvisor}
                          onClick={() => askAdvisor?.(m(recipe.prompt))}
                        >
                          <BotIcon />
                          <T>Ask Advisor</T>
                          <ArrowUpRightIcon />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted-foreground">
                <T>
                  Enabling saves your recipe selection. Automated actions will be available when
                  recipe support ships.
                </T>
              </p>
            </section>
          ) : tab === "discover" ? (
            <>
              <ToggleGroup
                aria-label={gt("Filter mods by app")}
                variant="default"
                size="sm"
                className="max-w-full flex-wrap"
                value={[app]}
                onValueChange={([value]) => {
                  if (value) setApp(value);
                }}
              >
                <Toggle variant="pill" value="all">
                  <T>All</T>
                </Toggle>
                {APP_FILTERS.map((filter) => (
                  <Toggle variant="pill" key={filter.catalogId} value={filter.catalogId}>
                    {m(filter.name)}
                  </Toggle>
                ))}
                {BRAIN ? (
                  <Toggle variant="pill" value={BRAIN.appCatalogId}>
                    {m(BRAIN.appName)}
                  </Toggle>
                ) : null}
              </ToggleGroup>
              {featured.length > 0 ? (
                <ListingSection title={gt("Featured")} mods={featured} open={openDetail} />
              ) : null}
              {recent.length > 0 ? (
                <ListingSection title={gt("New")} mods={recent} open={openDetail} />
              ) : null}
              {other.length > 0 ? (
                <ListingSection title={gt("More mods")} mods={other} open={openDetail} />
              ) : null}
              {matching.length === 0 ? (
                <p className="rounded-xl border p-6 text-sm text-muted-foreground">
                  <T>No mods for this app yet.</T>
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
                <T>No mods installed yet.</T>
              </p>
              <Button variant="outline" onClick={() => setTab("discover")}>
                <T>Browse mods</T>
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
              kind={mod.previewKind}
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
          kind={mod.previewKind}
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
        <p className="text-xs text-muted-foreground">
          <T>
            Catalog preview. Install saves your selection. App behavior and permission grants will
            be available when the mod runtime ships.
          </T>
        </p>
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
