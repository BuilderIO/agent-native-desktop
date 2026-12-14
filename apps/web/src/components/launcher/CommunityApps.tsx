import { StoreListingPane } from "./StoreListingPane";
import { DesktopAppActivationPlatform } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { GitForkIcon, StarIcon, ArrowUpRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { setEditor, startLocalApp } from "./library";
import { source, type AppListing, type CommunityListing } from "./sourceClient";
import { choices, startSourceAgent } from "./sourceAgent";
import { useAdaptationHost } from "./useAdaptationHost";

const isPlatform = Schema.is(DesktopAppActivationPlatform);
function Listing({ app }: { app: AppListing }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <img alt="" src={app.icon} className="size-12 rounded-xl object-cover" />
        <div className="min-w-0">
          <div className="font-semibold wrap-anywhere">{app.name}</div>
          {app.repo && (
            <a
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline wrap-anywhere"
              href={"https://github.com/" + app.repo + "/tree/" + app.revision}
              target="_blank"
              rel="noreferrer"
            >
              {app.repo}
              <ArrowUpRightIcon className="size-3" />
            </a>
          )}
        </div>
      </div>
      <p className="text-sm wrap-anywhere">{app.description}</p>
      <div className="grid grid-cols-2 gap-2">
        {app.tiles.map((tile, i) => (
          <img
            key={i === 0 ? "first" : "second"}
            alt=""
            src={tile}
            className="aspect-video w-full rounded-lg bg-muted object-contain"
          />
        ))}
      </div>
    </div>
  );
}

type CatalogRepo = { repo: string; name: string };
type Task =
  | { action: "githubImport"; app?: CommunityListing; catalog?: CatalogRepo }
  | { action: "communityGenerate" | "githubUpdate"; id: string };
function AgentSetup({ task, close }: { task: Task; close: () => void }) {
  const gt = useGT();
  const host = useAdaptationHost(null);
  const nav = useNavigate();
  const options = choices(host.config);
  const [account, setAccount] = useState("");
  const selected =
    options.find((o) => o.selection.instanceId === account) ?? (!account ? options[0] : undefined);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const app = task.action === "githubImport" ? task.app : undefined;
  const catalog = task.action === "githubImport" ? task.catalog : undefined;
  const repo =
    app?.repo ??
    catalog?.repo ??
    url
      .trim()
      .replace(/^https:\/\/github\.com\//i, "")
      .replace(/\/$/, "")
      .replace(/\.git$/, "");
  const valid =
    task.action !== "githubImport" ||
    (/^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(repo) &&
      !repo.endsWith("/.") &&
      !repo.endsWith("/.."));
  const title =
    task.action === "githubUpdate"
      ? gt("Update from GitHub")
      : task.action === "communityGenerate"
        ? gt("Generate Store listing")
        : catalog
          ? gt("Get {name}", { name: catalog.name })
          : gt("Import from GitHub");
  async function run() {
    if (!selected || busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      if (!isPlatform(host.platform) || !host.local.ready) {
        setError(gt("This computer's server is not connected yet"));
        setBusy(false);
        return;
      }
      const result = await source(
        task.action === "githubImport"
          ? { action: task.action, repo, ...(app ? { revision: app.revision } : {}) }
          : task,
      );
      const { workspace, prompt } = result;
      const id = task.action === "githubImport" ? result.id : task.id;
      if (!workspace || !prompt || !id) {
        setError(gt("Could not prepare the app workspace."));
        setBusy(false);
        return;
      }
      const ref = await startSourceAgent(
        host,
        host.platform,
        selected,
        workspace,
        prompt,
        title,
        () => {},
      );
      await nav({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
      if (task.action === "githubImport") startLocalApp(id);
      else setEditor("local:" + id, true);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Could not start the agent."));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {task.action === "communityGenerate"
              ? gt(
                  "Your agent will prepare a description, icon, two images and a setup recipe for review.",
                )
              : gt(
                  "Your agent will read the source and prepare a local web build. Review it before saving.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {app ? (
            <Listing app={app} />
          ) : catalog ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">{catalog.repo}</p>
          ) : task.action === "githubImport" ? (
            <div className="space-y-2">
              <Input
                aria-label={gt("GitHub repository URL")}
                placeholder="https://github.com/owner/repo"
                value={url}
                disabled={busy}
                onChange={(e) => setUrl(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void run();
                }}
              />
              <p className="text-xs text-muted-foreground">
                {url && !valid
                  ? gt("Enter a GitHub repository URL.")
                  : gt(
                      "Public repos work without signing in. Private repos use your GitHub connection.",
                    )}
              </p>
            </div>
          ) : null}
          {options.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              {gt("Connected agent")}
              <Select
                value={selected?.selection.instanceId ?? ""}
                onValueChange={(v) => setAccount(v ?? "")}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label={gt("Connected agent")}>
                  <SelectValue>{selected?.name ?? gt("Choose an agent")}</SelectValue>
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
            <p className="text-sm">{gt("Connect ChatGPT or Claude to continue.")}</p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {gt("Cancel")}
          </Button>
          {options.length ? (
            <Button disabled={!valid || busy || !selected} onClick={() => void run()}>
              {busy
                ? gt("Preparing…")
                : task.action === "githubImport"
                  ? gt("Import")
                  : gt("Continue")}
            </Button>
          ) : (
            <Button onClick={() => void nav({ to: "/settings/providers" })}>
              {gt("Connect AI")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
  app,
  catalog,
}: {
  app?: CommunityListing | undefined;
  catalog?: CatalogRepo;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        size={app || catalog ? "sm" : "default"}
        onClick={() => setOpen(true)}
      >
        {app || catalog ? (
          gt("Get")
        ) : (
          <>
            <GitForkIcon />
            {gt("Import from GitHub")}
          </>
        )}
      </Button>
      {open && (
        <AgentSetup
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

export function CommunityApps({ query, sort }: { query: string; sort: "stars" | "name" }) {
  const gt = useGT();
  const [apps, setApps] = useState<CommunityListing[]>();
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load approved entries from the desktop directory when the Store opens.
  useEffect(() => {
    if (failed) return;
    let live = true;
    void source({ action: "communityList" }).then(
      (r) => {
        if (live) setApps(r.listings ?? []);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [failed]);
  const rows = apps
    ?.filter((a) => [a.name, a.repo, a.description].some((v) => v.toLowerCase().includes(query)))
    .sort((a, b) => (sort === "stars" ? b.stars - a.stars : 0) || a.name.localeCompare(b.name));
  if (query && !rows?.length) return null;
  return (
    <section className="space-y-3" aria-label={gt("Community apps")}>
      <h2 className="text-lg font-semibold tracking-tight">{gt("Community apps")}</h2>
      {failed ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          {gt("Could not load Community apps.")}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFailed(false);
            }}
          >
            {gt("Retry")}
          </Button>
        </div>
      ) : !rows?.length ? (
        <p className="text-sm text-muted-foreground">
          {apps
            ? gt("Import a GitHub repo or create an app, then submit it for review from My Apps.")
            : gt("Loading apps…")}
        </p>
      ) : (
        <div className="grid gap-5 @3xl:grid-cols-2">
          {rows.map((app) => (
            <article key={app.id} className="space-y-3 rounded-xl border p-4">
              <Listing app={app} />
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <StarIcon className="size-3" />
                  {app.stars.toLocaleString()}
                </span>
                <GitHubGet repo={app.repo} name={app.name} app={app} />
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function AppListingPane({ id, close }: { id: string; close: () => void }) {
  const gt = useGT();
  const [generate, setGenerate] = useState(false);
  return (
    <>
      <StoreListingPane
        id={id}
        close={close}
        generate={
          <Button variant="outline" onClick={() => setGenerate(true)}>
            {gt("Generate with agent")}
          </Button>
        }
      />
      {generate && (
        <AgentSetup task={{ action: "communityGenerate", id }} close={() => setGenerate(false)} />
      )}
    </>
  );
}
export function AppPublishing({
  id,
  disabled,
  onPublish,
}: {
  id: string;
  disabled: boolean;
  onPublish: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<"update">();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof source>>["github"]>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh upstream metadata when the editor regains focus.
  useEffect(() => {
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
  }, [id]);
  return (
    <>
      {(status?.update || status?.pending) && (
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => setOpen("update")}>
          {gt("Update from GitHub")}
        </Button>
      )}
      {!status?.isPrivate && (
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onPublish}>
          {gt("Publish to App Store")}
        </Button>
      )}

      {open === "update" && (
        <AgentSetup task={{ action: "githubUpdate", id }} close={() => setOpen(undefined)} />
      )}
    </>
  );
}
