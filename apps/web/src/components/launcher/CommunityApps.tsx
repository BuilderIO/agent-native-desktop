import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { StoreInstallCount, communityInstallItem } from "./StoreInstallCount";
import { ReportListing } from "./ReportListing";
import { AppGetProgress, usePendingAppInstall } from "./AppGetProgress";
import { useStoreGet } from "./storeGet";
import { rankStore } from "@t3tools/shared/storeSearch";
import { modIcon } from "./ModArtwork";
import { ScreenshotGallery } from "./StoreGallery";
import type { useStoreDirectory } from "./StoreDirectory";
import { CommunitySkeleton } from "./StoreSkeleton";
import { StoreListingPane } from "./StoreListingPane";
import { DesktopAppActivationPlatform } from "@t3tools/contracts/desktopAppActivation";
import { runBackgroundAction } from "./backgroundAction";
import { BackgroundChat } from "./BackgroundChat";
import { toastManager } from "../ui/toast";
import { useNavigate, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { IconBrandGithub } from "@tabler/icons-react";
import { StarIcon, ArrowUpRightIcon, UploadIcon } from "lucide-react";
import { StoreSectionTitle } from "./StoreTitle";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { StoreActionButton } from "./StoreActionButton";
import { MenuItem } from "../ui/menu";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPopup,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { TrustNote, repoOwner } from "./CommunityTrust";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { canGet, cancellableGet, editors, startImportedApp } from "./library";
import { source, type CommunityListing } from "./sourceClient";
import { formatLauncherError } from "./launcherError";
import { recordStarPromptFriction } from "../GitHubStarPrompt";
import { sessionForThread, startAppInstall } from "./installSession";
import { choices, preferredAppChoice, startSourceAgent } from "./sourceAgent";
import { useAdaptationHost } from "./useAdaptationHost";
import { requestConnectAi } from "~/lib/connectAi";
import {
  deriveOnboardingPlanSummary,
  type OnboardingPlanId,
} from "~/onboarding/simpleOnboarding.logic";

const isPlatform = Schema.is(DesktopAppActivationPlatform);
function Listing({
  app,
  detail,
  compact,
}: {
  app: CommunityListing;
  detail?: boolean;
  compact?: boolean;
}) {
  const owner = app.repo ? repoOwner(app.repo) : undefined;
  const iconSrc = app.icon || modIcon("community-app:" + (app.repo || app.name));
  const tiles = Array.isArray(app.tiles) ? app.tiles.filter(Boolean) : [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <img alt="" src={iconSrc} className="size-12 shrink-0 rounded-xl object-cover" />
        <div className="min-w-0">
          <div className="font-semibold wrap-anywhere">{app.name}</div>
          {app.repo && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {owner && (
                <a
                  className="hover:text-foreground hover:underline wrap-anywhere"
                  href={"https://github.com/" + owner}
                  target="_blank"
                  rel="noreferrer"
                >
                  @{owner}
                </a>
              )}
              {owner && <span aria-hidden="true">·</span>}
              <a
                className="inline-flex items-center gap-1 hover:text-foreground hover:underline wrap-anywhere"
                href={
                  "https://github.com/" + app.repo + (app.revision ? "/tree/" + app.revision : "")
                }
                target="_blank"
                rel="noreferrer"
              >
                {app.repo}
                <ArrowUpRightIcon className="size-3 shrink-0" />
              </a>
              {detail && <StoreInstallCount kind="app" item={communityInstallItem(app.id)} />}
            </div>
          )}
        </div>
      </div>
      {!compact && tiles.length > 0 && (
        <ScreenshotGallery name={app.name} images={tiles} variant="app" />
      )}
      {app.description && (
        <p
          className={
            compact
              ? "line-clamp-2 text-sm text-muted-foreground wrap-anywhere"
              : "max-w-prose leading-relaxed wrap-anywhere whitespace-pre-line"
          }
        >
          {app.description}
        </p>
      )}
    </div>
  );
}

type ShowInstaller = (app: (typeof editors)[number]) => void;
type CatalogRepo = { repo: string; name: string };
type Task = { action: "githubImport"; app?: CommunityListing; catalog?: CatalogRepo };
type ChatImportResult = { status: "opened" | "declined" | "failed"; detail?: string };
function githubRepo(url: string) {
  const repo = url
    .trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
  return validRepo(repo) ? repo : "";
}
function validRepo(repo: string) {
  return (
    /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(repo) &&
    !repo.endsWith("/.") &&
    !repo.endsWith("/..")
  );
}

function repositoryKey(repo: string, revision?: string) {
  return "github:" + repo.toLowerCase() + "@" + (revision ?? "HEAD");
}

function AgentSetup({
  task,
  close,
  showInstaller,
  initialUrl,
  signal,
  onSettled,
}: {
  task: Task;
  close: () => void;
  showInstaller?: ShowInstaller | undefined;
  initialUrl?: string;
  /** Only a chat request starts the import automatically. */
  signal?: AbortSignal;
  onSettled?: (result: ChatImportResult) => void;
}) {
  const gt = useGT();
  const host = useAdaptationHost(null);
  const nav = useNavigate();
  const router = useRouter();
  const options = choices(host.config, "app");
  const [plan, setPlan] = useState<OnboardingPlanId>();
  const [picked, setAccount] = useState("");
  const account =
    picked ||
    (plan && host.config
      ? deriveOnboardingPlanSummary(
          plan,
          host.config.providers,
          host.config.settings.providerInstances,
        ).instanceId
      : "");
  const selected =
    options.find((o) => o.selection.instanceId === account) ??
    (!account ? preferredAppChoice(host.config) : undefined);
  const urlHint = useId();
  const [url, setUrl] = useState(initialUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const app = task.app;
  const catalog = task.catalog;
  const repo = app?.repo ?? catalog?.repo ?? githubRepo(url);
  const valid = validRepo(repo);
  const invalidUrl = !!url && !valid;
  const urlError = gt`Enter a GitHub repository URL like ${{ example: "https://github.com/owner/repo" }}.`;
  // Only a plain repository import can use a managed installer. Never change a pinned community revision.
  const managed =
    showInstaller && !app && !catalog && valid
      ? editors.find(
          (entry) =>
            entry.source?.toLowerCase() === "https://github.com/" + repo.toLowerCase() &&
            canGet(entry),
        )
      : undefined;
  function chooseInstaller() {
    if (!managed || !showInstaller || busy) return;
    close();
    showInstaller(managed);
  }
  const title = catalog ? gt`Get ${{ name: catalog.name }}` : gt`Import from GitHub`;
  function fail(message: string) {
    recordStarPromptFriction();
    setError(message);
    setBusy(false);
    onSettled?.({ status: "failed", detail: message });
  }
  function cancelImport() {
    onSettled?.({ status: "declined" });
    close();
  }
  async function run() {
    if (managed) return chooseInstaller();
    if (signal?.aborted || busy || !valid) return;
    // Tool-originated imports are already authorized by their calling agent. A Store
    // selection must first dispatch its own scoped tool in an authenticated chat.
    if (task.action === "githubImport" && !signal) {
      if (options.length && !selected) return;
      setBusy(true);
      const location = router.state.location;
      const name = app?.name ?? catalog?.name ?? repo;
      const install = startAppInstall(
        repositoryKey(repo, app?.revision),
        () => router.state.location === location,
        {
          router,
          ...(catalog && { fromEditor: false }),
          name,
          provider: selected?.selection.instanceId,
          repository: { repo, ...(app && { revision: app.revision }) },
        },
      );
      const thread = await install.thread;
      if (!thread) {
        setBusy(false);
        install.finish("cancelled");
        return;
      }
      close();
      const claimed = await install.run();
      const imported = sessionForThread(thread)?.imported;
      install.finish(
        install.signal.aborted
          ? "cancelled"
          : claimed && imported?.preview
            ? "review"
            : "unverified",
      );
      return;
    }
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      if (!isPlatform(host.platform) || !host.local.ready) {
        fail(gt`This computer's server is not connected yet`);
        return;
      }
      const result = await cancellableGet(
        {
          action: task.action,
          repo,
          ...(app ? { revision: app.revision } : {}),
        },
        signal,
      );
      if (signal?.aborted) return;
      if (result.cancelled || result.communityAppCliRun?.outcome === "cancelled") {
        cancelImport();
        return;
      }
      if (result.communityAppCliRun) {
        const native = result.communityAppCliRun;
        onSettled?.({ status: "opened", detail: JSON.stringify(native) });
        close();
        return;
      }
      const { workspace, prompt, name: importedName } = result;
      const id = result.id;
      if (!workspace || !prompt || !id) {
        fail(gt`Could not prepare the app workspace.`);
        return;
      }
      const threadTitle = !catalog && importedName ? gt`Import ${{ name: importedName }}` : title;
      const ref = await startSourceAgent(
        host,
        host.platform,
        selected,
        workspace,
        prompt,
        threadTitle,
        () => {},
        undefined,
        signal,
      );
      if (signal?.aborted) return;
      onSettled?.({ status: "opened" });
      await nav({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
      if (signal?.aborted) return;
      await startImportedApp(id, importedName, scopedThreadKey(ref), signal);
      close();
    } catch (e) {
      if (!signal?.aborted) fail(formatLauncherError(e, gt`Could not start the agent.`));
    }
  }
  const started = useRef<AbortSignal | undefined>(undefined);
  const autoStart = useEffectEvent(() => {
    if (!valid) onSettled?.({ status: "failed", detail: urlError });
    else if (!selected) onSettled?.({ status: "failed", detail: gt`Connect AI to continue` });
    else void run();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A chat request starts the import once when its dialog mounts, as the Import button would.
  useEffect(() => {
    if (!signal || signal.aborted || started.current === signal) return;
    started.current = signal;
    autoStart();
  }, [signal]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancelImport();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {gt`Use the app’s installer when available. Other repositories open as local web builds without desktop integrations or background services.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {app ? (
            <Listing app={app} detail />
          ) : catalog ? (
            <div className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
              {repoOwner(catalog.repo) && (
                <a
                  className="hover:text-foreground hover:underline wrap-anywhere"
                  href={"https://github.com/" + repoOwner(catalog.repo)}
                  target="_blank"
                  rel="noreferrer"
                >
                  @{repoOwner(catalog.repo)}
                </a>
              )}
              {repoOwner(catalog.repo) && <span aria-hidden="true">·</span>}
              <a
                className="inline-flex items-center gap-1 hover:text-foreground hover:underline wrap-anywhere"
                href={"https://github.com/" + catalog.repo}
                target="_blank"
                rel="noreferrer"
              >
                <span>{catalog.repo}</span>
                <ArrowUpRightIcon className="size-3.5 shrink-0" />
              </a>
            </div>
          ) : (
            <div className="space-y-2">
              <Input
                aria-label={gt`GitHub repository URL`}
                aria-invalid={invalidUrl}
                aria-describedby={urlHint}
                placeholder="https://github.com/owner/repo"
                value={url}
                disabled={busy}
                onChange={(e) => setUrl(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void run();
                  }
                }}
              />
              {invalidUrl ? (
                <p id={urlHint} role="alert" className="text-xs text-destructive">
                  {urlError}
                </p>
              ) : (
                <p id={urlHint} className="text-xs text-muted-foreground">
                  {gt`Public repos work without signing in. Private repos use your GitHub connection.`}
                </p>
              )}
            </div>
          )}
          {!managed && valid && <TrustNote repo={repo} />}
          {managed ? (
            <p className="text-sm">
              {gt`Use the dedicated ${{ name: managed.name }} installer to get its supported runtime and updates.`}
            </p>
          ) : options.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              {gt`Connected agent`}
              <Select
                value={selected?.selection.instanceId ?? ""}
                onValueChange={(v) => {
                  if (v) setAccount(v);
                }}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label={gt`Connected agent`}>
                  <SelectValue>{selected?.name ?? gt`Choose an agent`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {options.map((o) => (
                    <SelectItem key={o.selection.instanceId} value={o.selection.instanceId}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : (
            <p className="text-sm" role="status">
              {plan ? gt`No models are available for this provider.` : gt`Connect AI to continue`}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={cancelImport}>
            {gt`Cancel`}
          </Button>
          {managed ? (
            <Button disabled={busy} onClick={chooseInstaller}>
              {gt`View ${{ name: managed.name }} in Apps & Mods`}
            </Button>
          ) : options.length ? (
            <Button disabled={!valid || busy || !selected} onClick={() => void run()}>
              {busy ? gt`Preparing…` : gt`Import`}
            </Button>
          ) : task.action === "githubImport" && !signal && valid ? (
            <Button disabled={busy} onClick={() => void run()}>
              {gt`Connect AI`}
            </Button>
          ) : (
            <Button
              onClick={() =>
                requestConnectAi({
                  context: gt`Connect AI to continue`,
                  onConnected: (connected, selection, instanceIdWithoutModel) => {
                    setAccount(selection?.instanceId ?? instanceIdWithoutModel ?? "");
                    setPlan(connected);
                  },
                })
              }
            >
              {plan ? <T>Connect another account</T> : gt`Connect AI`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Chat entry to Import from GitHub: the same dialog, prefilled and started once. */
export function ChatGitHubImport({
  signal,
  repo,
  onSettled,
  close,
}: {
  signal: AbortSignal;
  repo: string;
  onSettled: (result: ChatImportResult) => void;
  close: () => void;
}) {
  return (
    <AgentSetup
      task={{ action: "githubImport" }}
      initialUrl={repo}
      signal={signal}
      onSettled={onSettled}
      close={close}
    />
  );
}

export function GitHubGet({
  repo,
  name,
  app,
}: {
  repo: string;
  name: string;
  app?: CommunityListing;
}) {
  return <GitHubImport app={app} catalog={{ repo, name }} />;
}
export function GitHubImport({
  showInstaller,
  disabled,
  app,
  catalog,
  label,
  search,
}: {
  app?: CommunityListing | undefined;
  showInstaller?: ShowInstaller;
  disabled?: boolean;
  catalog?: CatalogRepo;
  label?: string;
  search?: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const name = app?.name ?? catalog?.name;
  const id = catalog && repositoryKey(catalog.repo, app?.revision);
  const pending = usePendingAppInstall(id);
  useStoreGet(
    app ? "community:" + app.id : catalog?.repo,
    !disabled && !pending ? () => setOpen(true) : undefined,
  );
  return (
    <>
      {id && name && pending ? (
        <AppGetProgress appId={id} name={name} label={gt`Preparing…`} onCancel={pending.cancel} />
      ) : name ? (
        <StoreActionButton
          installed={false}
          disabled={disabled}
          aria-label={gt`Get ${{ name }}`}
          onClick={() => setOpen(true)}
        >
          {gt`Get`}
        </StoreActionButton>
      ) : (
        <Button
          variant={search ? "default" : "outline"}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          <IconBrandGithub aria-hidden="true" />
          {label ?? gt`Import`}
        </Button>
      )}
      {open && (
        <AgentSetup
          showInstaller={showInstaller}
          initialUrl={search && githubRepo(search) ? search.trim() : ""}
          task={{
            action: "githubImport",
            ...(app ? { app } : {}),
            ...(catalog ? { catalog } : {}),
          }}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function CommunityApps({
  directory,
  featuredOnly = false,
  query,
  sort,
  empty,
  actions,
}: {
  directory: ReturnType<typeof useStoreDirectory>;
  featuredOnly?: boolean;
  query: string;
  sort: "popular" | "name";
  empty?: ReactNode;
  actions?: ReactNode;
}) {
  const gt = useGT();
  const { data, failure } = directory;
  const apps =
    data && (data.listings ?? []).filter((app) => !featuredOnly || app.featured === true);
  if (featuredOnly && !failure && !apps?.length) return null;
  const rows =
    apps &&
    rankStore(
      apps.toSorted(
        (a, b) => (sort === "popular" ? b.stars - a.stars : 0) || a.name.localeCompare(b.name),
      ),
      query,
      (a) => ({ name: a.name, text: a.repo + " " + a.description }),
    );
  if (query && rows?.length === 0) return empty ?? null;
  return (
    <section className="space-y-3" aria-label={gt`Community apps`}>
      <StoreSectionTitle
        action={!query && (!featuredOnly || !!rows?.length) && actions}
      >{gt`Community apps`}</StoreSectionTitle>
      {failure ??
        (!apps ? (
          <CommunitySkeleton />
        ) : !rows?.length ? (
          <p className="text-sm text-muted-foreground">
            {gt`Import a GitHub repo or create an app, then publish it to Apps & Mods from My Apps.`}
          </p>
        ) : (
          <div className="grid gap-5 @3xl:grid-cols-2">
            {rows.map((app) => (
              <article key={app.id} className="flex min-w-0 flex-col gap-3 rounded-xl border p-4">
                <Listing app={app} compact={!featuredOnly} />
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <StarIcon className="size-3" />
                    {app.stars.toLocaleString()}
                  </span>
                  <ReportListing id={app.id} revision={app.revision} />
                  <div className="ms-auto">
                    <GitHubGet repo={app.repo} name={app.name} app={app} />
                  </div>
                </div>
              </article>
            ))}
          </div>
        ))}
    </section>
  );
}

export { StoreListingPane as AppListingPane };
const githubMessages = {
  changed: "The selected GitHub update changed. Do not modify the app.",
  failed: "The upstream revision was not verified. Leave the saved edition intact.",
  staged:
    "Only the source is staged. The app is not updated yet. Prepare and verify the changes in this workspace before offering them for approval.",
};
export function AppPublishing({
  id,
  disabled,
  onPublish,
  children,
}: {
  id: string;
  disabled: boolean;
  onPublish: (() => void) | undefined;
  children: (actions: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const host = useAdaptationHost(null);
  const target = { appId: "local:" + id, action: "update" as const };
  const [status, setStatus] = useState<Awaited<ReturnType<typeof source>>["github"]>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh upstream metadata when the editor regains focus.
  useEffect(() => {
    if (open) return;
    let live = true;
    const refresh = () =>
      void source({ action: "githubStatus", id }).then(
        ({ github }) => {
          if (live) setStatus(github);
        },
        () => {},
      );
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [id, open]);
  async function update() {
    if (open || !status || !isPlatform(host.platform)) return;
    setOpen(true);
    try {
      const { workspace } = await source({ action: "localWorkspace", id });
      if (!workspace) {
        toastManager.add({ type: "error", title: gt`Could not prepare the app workspace.` });
        setOpen(false);
        return;
      }
      const result = await runBackgroundAction({
        ...target,
        title: gt`Update from GitHub`,
        github: { host, platform: host.platform, workspace },
        async execute(signal) {
          const { github } = await source({ action: "githubStatus", id });
          if (
            signal.aborted ||
            github?.revision !== status?.revision ||
            github?.pending !== status?.pending ||
            github?.update !== status?.update ||
            github?.repo !== status?.repo
          )
            return { status: "unavailable", message: githubMessages.changed };
          const staged = await source({ action: "githubUpdate", id });
          if (staged.cancelled) return { status: "declined", message: gt`Cancelled` };
          const { github: after } = await source({ action: "githubStatus", id });
          const expected = github?.pending ?? github?.update;
          if (
            staged.workspace !== workspace ||
            !staged.prompt ||
            !after?.pending ||
            (expected && after.pending !== expected) ||
            after.revision !== github?.revision
          )
            return { status: "failed", message: githubMessages.failed };
          return {
            status: "ok",
            updateReady: true,
            updateAvailable: true,
            message: githubMessages.staged + " " + staged.prompt,
          };
        },
      });
      if (result.status === "unavailable")
        toastManager.add({ type: "error", title: gt`Could not start the agent.` });
    } catch {
      toastManager.add({ type: "error", title: gt`Could not prepare the app workspace.` });
    }
    setOpen(false);
  }
  return (
    <>
      {children(
        <>
          {(status?.update || status?.pending || status?.retryUpdate) && (
            <MenuItem disabled={disabled || open} onClick={() => void update()}>
              <IconBrandGithub aria-hidden="true" />
              {open ? gt`Updating…` : gt`Update from GitHub`}
            </MenuItem>
          )}
          <BackgroundChat menu {...target} />
          {onPublish && !status?.isPrivate && (
            <MenuItem disabled={disabled} onClick={onPublish}>
              <UploadIcon />
              {gt`Publish app`}
            </MenuItem>
          )}
        </>,
      )}
    </>
  );
}
