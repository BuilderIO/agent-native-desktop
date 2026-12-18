import { ScreenshotGallery } from "./StoreGallery";
import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";
import { CircleCheckIcon, XIcon } from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { editors } from "./library";
import { formatLauncherError } from "./launcherError";
import { ModCard } from "./ModCard";
import { source, type ProposedMod, type AppListing, type ReviewReceipt } from "./sourceClient";

type Draft = { digest: string } & (
  | { kind: "app"; app: AppListing }
  | { kind: "mod"; entry: ProposedMod }
);
type Props = { id: string; workspace?: string; close: () => void; generate?: ReactNode };
export function StoreListingPane(props: Props) {
  const [key, reload] = useState(0);
  return (
    <Listing
      key={JSON.stringify([props.id, props.workspace, key])}
      {...props}
      refresh={() => reload((n) => n + 1)}
    />
  );
}
function Listing({ id, workspace, close, generate, refresh }: Props & { refresh: () => void }) {
  const gt = useGT();
  const [draft, setDraft] = useState<Draft | null>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [linked, setLinked] = useState(false);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState<"submit" | "withdraw" | "edit">();
  const busy = !!operation;
  const [detailsOpen, setDetailsOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the reviewed snapshot on mount and manual refresh, ignoring closed panes.
  useEffect(() => {
    let live = true;
    void source(
      workspace ? { action: "modProposal", id, workspace } : { action: "communityPreview", id },
    ).then(
      (result) => {
        if (!live) return;
        const digest = result.proposalDigest;
        if (digest && result.modDraft) setDraft({ kind: "mod", entry: result.modDraft, digest });
        else if (digest && result.listing) setDraft({ kind: "app", app: result.listing, digest });
        else setDraft(null);
        setReceipt(result.receipt);
        // Already submitted: offering Submit again could upload it twice.
        if (result.receiptError) {
          setError(result.receiptError);
          setUnconfirmed(true);
        }
      },
      (e) => {
        if (!live) return;
        const message = formatLauncherError(e, gt("Could not load the listing."));
        if (!workspace && message === "Add listing.json (at most 16 KiB).") setDraft(null);
        else setError(message);
      },
    );
    return () => {
      live = false;
    };
  }, [id, workspace, gt]);
  const local = draft?.kind === "app" && !draft.app.repo;
  const createRepo = local && receipt?.status === "approved";
  const isMod = draft?.kind === "mod";
  const publishMod = isMod && receipt?.status === "approved" && !receipt.repo;
  async function saveDetails(data: FormData) {
    if (busy || !workspace || draft?.kind !== "mod") return;
    setOperation("edit");
    setError("");
    try {
      const result = await source({
        action: "modProposal",
        id,
        workspace,
        reviewedDigest: draft.digest,
        listingEdit: {
          title: String(data.get("title")).trim(),
          icon: String(data.get("icon")).trim(),
          summary: String(data.get("summary")).trim(),
        },
      });
      if (result.proposalDigest && result.modDraft) {
        setDraft({ kind: "mod", entry: result.modDraft, digest: result.proposalDigest });
        setReceipt(result.receipt);
        setError(result.receiptError ?? "");
        setUnconfirmed(!!result.receiptError);
        setEditing(false);
      } else setError(gt("Could not save the listing."));
    } catch (e) {
      setError(formatLauncherError(e, gt("Could not save the listing.")));
    }
    setOperation(undefined);
  }
  async function withdraw(button: HTMLButtonElement) {
    if (busy || draft?.kind !== "mod" || !receipt) return;
    setOperation("withdraw");
    try {
      const confirmed = await requestConfirmDialog(
        receipt.repo
          ? isMod
            ? gt(
                "Withdraw this mod from the Store? Your GitHub repository will stay public. Installed copies will keep working.",
              )
            : gt(
                "Withdraw this app from the Store? Your GitHub repository will stay public. Installed copies will keep working.",
              )
          : isMod
            ? gt("Withdraw this mod from review? You can submit it again later.")
            : gt("Withdraw this app from review? You can submit it again later."),
        { variant: "destructive" },
      );
      if (confirmed && button.isConnected) {
        setError("");
        const result = await source({
          action: "modWithdraw",
          reviewedDigest: draft.digest,
          receiptId: receipt.id,
        });
        if (result.receipt?.status === "withdrawn" && result.receipt.id === receipt.id)
          setReceipt(result.receipt);
        else setError(gt("Could not confirm withdrawal. Try again."));
      }
    } catch (e) {
      setError(
        formatLauncherError(
          e,
          isMod ? gt("Could not withdraw this mod.") : gt("Could not withdraw this app."),
        ),
      );
    }
    setOperation(undefined);
  }
  const checkLocal = local && receipt?.status === "pending" && !linked;
  const canSubmit =
    !editing &&
    !unconfirmed &&
    (!receipt || receipt.status === "withdrawn" || publishMod || createRepo || checkLocal);
  async function submit() {
    if (!draft || busy || !canSubmit) return;
    setOperation("submit");
    setError("");
    try {
      const reviewedDigest = draft.digest;
      const result = await source(
        workspace
          ? { action: publishMod ? "modPublish" : "modSubmit", id, workspace, reviewedDigest }
          : {
              action: local && !createRepo ? "communityDraft" : "communityPublish",
              id,
              reviewedDigest,
            },
      );
      if (result.submission) {
        setLinked(true);
        setReceipt({
          id: result.submission.repo,
          status: "pending",
          reason: gt("Your public repository is linked. The listing is awaiting approval."),
        });
      } else if (result.receipt) setReceipt(result.receipt);
      else setError(gt("Could not confirm submission. Try again."));
    } catch (e) {
      setError(formatLauncherError(e, gt("Submission failed. Try again.")));
    }
    setOperation(undefined);
  }
  const listing = draft?.kind === "mod" ? draft.entry.listing : undefined;
  const app = draft?.kind === "app" ? draft.app : undefined;
  const state = receipt?.status;
  const editable = !!listing && !unconfirmed && (!state || state === "withdrawn");

  return (
    <section
      aria-label={gt("Store listing")}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <header className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <h2 className="text-sm font-medium">{gt("Store listing")}</h2>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-label={gt("Close listing")}
          onClick={close}
        >
          <XIcon />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
          {!workspace && draft !== undefined && !app?.repo && !receipt?.repo && (
            <p className="text-sm text-muted-foreground">
              {gt(
                "Publishing after review creates a public GitHub repository. It stays public if you withdraw the app.",
              )}
            </p>
          )}
          {draft ? (
            <>
              {editing && editable ? (
                <form
                  className="grid gap-3 text-sm"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveDetails(new FormData(event.currentTarget));
                  }}
                >
                  <div className="flex gap-3">
                    <label className="grid w-20 gap-1">
                      {gt("Icon")}
                      <Input
                        name="icon"
                        required
                        maxLength={16}
                        disabled={busy}
                        defaultValue={listing.extras.icon}
                      />
                    </label>
                    <label className="grid min-w-0 flex-1 gap-1">
                      {gt("Name")}
                      <Input
                        name="title"
                        required
                        maxLength={80}
                        disabled={busy}
                        defaultValue={listing.title}
                      />
                    </label>
                  </div>
                  <label className="grid gap-1">
                    {gt("Description")}
                    <Input
                      name="summary"
                      required
                      maxLength={500}
                      disabled={busy}
                      defaultValue={listing.summary}
                    />
                  </label>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditing(false);
                        setError("");
                      }}
                    >
                      {gt("Cancel")}
                    </Button>
                    <Button type="submit" disabled={busy}>
                      {gt("Save details")}
                    </Button>
                  </div>
                </form>
              ) : listing ? (
                <ModCard
                  detailOnly
                  name={listing.title}
                  appName={editors.find((entry) => entry.id === id)?.name}
                  summary={listing.summary}
                  icon={listing.extras.icon}
                  fallbackGallery={
                    <ScreenshotGallery name={listing.title} images={listing.screenshots} />
                  }
                  action={
                    editable && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => setEditing(true)}
                      >
                        {gt("Edit details")}
                      </Button>
                    )
                  }
                />
              ) : app ? (
                <>
                  <div className="flex items-center gap-4">
                    <img src={app.icon} alt="" className="size-16 rounded-2xl object-cover" />
                    <div className="min-w-0">
                      <h3 className="text-xl font-semibold tracking-tight wrap-anywhere">
                        {app.name}
                      </h3>
                    </div>
                  </div>
                  <ScreenshotGallery name={app.name} images={app.tiles} variant="app" />
                  <p className="max-w-prose leading-relaxed wrap-anywhere whitespace-pre-line">
                    {app.description}
                  </p>
                </>
              ) : null}
              {editing && listing && (
                <ScreenshotGallery name={listing.title} images={listing.screenshots} />
              )}
              {editable && (
                <p className="text-sm text-muted-foreground">
                  {gt("Use this chat to refine the name, icon or screenshots.")}
                </p>
              )}
            </>
          ) : !error ? (
            <p role="status">
              {draft === null
                ? gt("Ask your agent to prepare a Store listing.")
                : gt("Loading listing…")}
            </p>
          ) : null}
          {state && (
            <div role="status" className="space-y-2 rounded-xl border p-4 text-sm">
              <div className="flex items-center gap-2 font-medium">
                {(state === "pending" || state === "approved") && (
                  <CircleCheckIcon className="size-4" />
                )}
                <span>
                  {state === "pending"
                    ? gt("Submitted for review")
                    : state === "approved"
                      ? receipt.repo
                        ? gt("Published")
                        : gt("Approved")
                      : state === "withdrawn"
                        ? gt("Withdrawn")
                        : state === "blocked"
                          ? gt("Blocked by scan")
                          : gt("Rejected")}
                </span>
                {isMod && (state === "pending" || state === "approved") && (
                  <Button
                    className="ml-auto"
                    size="sm"
                    variant="ghost-destructive"
                    disabled={busy}
                    onClick={(event) => void withdraw(event.currentTarget)}
                  >
                    {gt("Withdraw")}
                  </Button>
                )}
              </div>
              <p>
                {receipt?.reason ??
                  (state === "pending"
                    ? workspace
                      ? gt("Your mod is private. You can publish it on GitHub after approval.")
                      : gt("Your draft is private until it passes review.")
                    : null)}
              </p>
              {receipt.repo && receipt.revision && (
                <a
                  className="inline-block text-xs underline wrap-anywhere"
                  href={"https://github.com/" + receipt.repo + "/tree/" + receipt.revision}
                  target="_blank"
                  rel="noreferrer"
                >
                  {gt("View source on GitHub")} · {receipt.repo}
                </a>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {error}
            </p>
          )}
          {!draft && (draft === null || error) && generate}
        </div>
      </div>
      <footer className="flex max-h-[65%] shrink-0 flex-wrap items-center justify-between gap-3 overflow-y-auto border-t px-4 py-3">
        <div className="min-w-0 flex-[1_1_16rem] space-y-1 text-xs leading-relaxed text-muted-foreground">
          {listing ? (
            <>
              <p className="font-medium text-foreground">
                {publishMod || receipt?.repo
                  ? gt("Public on GitHub and in the Store")
                  : gt("Only reviewers can see this submission")}
              </p>
              <p>
                {gt(
                  "{count, plural, one {Your mod, listing summary and {count} screenshot} other {Your mod, listing summary and {count} screenshots}}",
                  { count: listing.screenshots.length },
                )}
              </p>
              {isMod && (publishMod || (receipt?.repo && receipt.revision)) && (
                <p className="wrap-anywhere">
                  {receipt?.repo && receipt.revision
                    ? gt(
                        "Anyone can install your mod right now from its GitHub URL, using Import mod in the Store: {url}",
                        { url: "https://github.com/" + receipt.repo + "/tree/" + receipt.revision },
                      )
                    : gt(
                        "Once it is on GitHub, anyone can install your mod from its GitHub URL, using Import mod in the Store.",
                      )}
                </p>
              )}
            </>
          ) : (
            !workspace &&
            (createRepo
              ? gt(
                  "This creates a public GitHub repository from the approved app and submits its link for Store review.",
                )
              : gt("Refine in chat. Submissions go to private review."))
          )}
          {draft && !editing && (
            <details onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
              <summary className="w-fit cursor-pointer text-foreground">{gt("Details")}</summary>
              {detailsOpen && (
                <>
                  {listing && receipt && (
                    <p className="mt-2 wrap-anywhere">{gt("Review ID {id}", { id: receipt.id })}</p>
                  )}
                  <pre className="mt-2 max-h-[min(11rem,18dvh)] overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap wrap-anywhere">
                    {draft.kind === "mod"
                      ? JSON.stringify(
                          {
                            ...draft.entry.mod,
                            patch: undefined,
                            listing: { ...listing, screenshots: undefined },
                          },
                          null,
                          2,
                        ) +
                        "\n" +
                        draft.entry.mod.patch
                      : [
                          app?.repo ?? gt("Saved app.json and public files"),
                          app?.revision,
                          app?.recipe,
                        ]
                          .filter(Boolean)
                          .join("\n")}
                  </pre>
                </>
              )}
            </details>
          )}
        </div>
        {(draft === null || error || (state && workspace)) && !createRepo && !checkLocal && (
          <Button variant="outline" disabled={busy} onClick={refresh}>
            {gt("Refresh")}
          </Button>
        )}
        {draft && canSubmit && (
          <Button disabled={busy} onClick={() => void submit()}>
            {operation === "submit"
              ? gt("Submitting…")
              : publishMod
                ? gt("Publish on GitHub")
                : createRepo
                  ? gt("Create public GitHub repo")
                  : checkLocal
                    ? gt("Check review status")
                    : gt("Submit for review")}
          </Button>
        )}
      </footer>
    </section>
  );
}
