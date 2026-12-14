import { DesktopAppActivationPlatform } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { GitForkIcon, StarIcon, ArrowUpRightIcon, CircleCheckIcon } from "lucide-react";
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

type Task =
  | { action: "githubImport"; app?: CommunityListing }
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
  const repo =
    app?.repo ??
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

export function GitHubImport({ app }: { app?: CommunityListing }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size={app ? "sm" : "default"} onClick={() => setOpen(true)}>
        {app ? (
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
          task={app ? { action: "githubImport", app } : { action: "githubImport" }}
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
                <GitHubImport app={app} />
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function PublishDialog({ id, close }: { id: string; close: () => void }) {
  const gt = useGT();
  const [draft, setDraft] = useState<AppListing>();
  const [slug, setSlug] = useState("");
  const [generate, setGenerate] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the exact listing files from the saved app's workspace for review.
  useEffect(() => {
    let live = true;
    void source({ action: "communityPreview", id }).then(
      ({ listing }) => {
        if (!live) return;
        if (!listing) {
          setError(gt("Prepare the listing with your agent first."));
          return;
        }
        setDraft(listing);
        setSlug(
          listing.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, ""),
        );
      },
      (e) => {
        if (live) setError(e instanceof Error ? e.message : gt("Could not load Store assets."));
      },
    );
    return () => {
      live = false;
    };
  }, [id, gt]);
  async function submit() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const { submission } = await source({
        action: "communityPublish",
        id,
        ...(draft.repo ? {} : { slug }),
      });
      if (!submission) {
        setError(gt("Submission failed. Try again."));
        setBusy(false);
        return;
      }
      setPending(submission.repo);
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Submission failed. Try again."));
    }
    setBusy(false);
  }
  if (generate) return <AgentSetup task={{ action: "communityGenerate", id }} close={close} />;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {pending ? gt("Submitted for review") : gt("Publish to App Store")}
          </DialogTitle>
          <DialogDescription>
            {pending
              ? gt("Your app will appear in Community apps after approval.")
              : gt("Review what people will see in Community apps.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {pending ? (
            <p className="flex items-center gap-2 text-sm">
              <CircleCheckIcon className="size-4" />
              {pending}
            </p>
          ) : draft ? (
            <>
              <Listing app={draft} />
              <details className="text-xs text-muted-foreground">
                <summary>{gt("Setup recipe")}</summary>
                <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap">
                  {draft.recipe}
                </pre>
              </details>
              {draft.repo ? (
                <p className="text-sm text-muted-foreground">
                  {gt(
                    "Only this listing and the linked public revision will be submitted. Local edits stay on this device.",
                  )}
                </p>
              ) : (
                <>
                  <label className="grid gap-2 text-sm">
                    {gt("New public GitHub repository")}
                    <Input
                      value={slug}
                      disabled={busy}
                      onChange={(e) => setSlug(e.currentTarget.value)}
                    />
                  </label>
                  <p className="text-sm text-muted-foreground">
                    {gt(
                      "This immediately publishes your saved app.json, public folder and listing assets to GitHub. Only the Store listing waits for approval.",
                    )}
                  </p>
                </>
              )}
            </>
          ) : !error ? (
            gt("Loading…")
          ) : null}
          {error && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {pending ? gt("Done") : gt("Cancel")}
          </Button>
          {!pending && (error || draft) ? (
            <Button variant="outline" disabled={busy} onClick={() => setGenerate(true)}>
              {draft ? gt("Regenerate") : gt("Generate listing")}
            </Button>
          ) : null}
          {!pending && draft ? (
            <Button
              disabled={busy || (!draft.repo && !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(slug))}
              onClick={() => void submit()}
            >
              {busy
                ? gt("Submitting…")
                : draft.repo
                  ? gt("Submit for review")
                  : gt("Publish and submit")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function AppPublishing({ id, disabled }: { id: string; disabled: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState<"publish" | "update">();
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
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setOpen("publish")}>
          {gt("Publish to App Store")}
        </Button>
      )}
      {open === "publish" && <PublishDialog id={id} close={() => setOpen(undefined)} />}
      {open === "update" && (
        <AgentSetup task={{ action: "githubUpdate", id }} close={() => setOpen(undefined)} />
      )}
    </>
  );
}
