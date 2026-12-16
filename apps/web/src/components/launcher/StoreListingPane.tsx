import { ScreenshotGallery } from "./StoreGallery";
import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";
import { CircleCheckIcon, XIcon } from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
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
  const [draft, setDraft] = useState<Draft>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [linked, setLinked] = useState(false);
  const [operation, setOperation] = useState<"submit" | "withdraw">();
  const busy = !!operation;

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
        else setError(gt("Ask your agent to prepare a Store listing."));
        setReceipt(result.receipt);
        // Already submitted: offering Submit again could upload it twice.
        if (result.receiptError) {
          setError(result.receiptError);
          setUnconfirmed(true);
        }
      },
      (e) => {
        if (live) setError(e instanceof Error ? e.message : gt("Could not load the listing."));
      },
    );
    return () => {
      live = false;
    };
  }, [id, workspace, gt]);
  const local = draft?.kind === "app" && !draft.app.repo;
  const createRepo = local && receipt?.status === "approved";
  const publishMod = draft?.kind === "mod" && receipt?.status === "approved" && !receipt.repo;
  async function withdraw(button: HTMLButtonElement) {
    if (busy || draft?.kind !== "mod" || !receipt) return;
    setOperation("withdraw");
    try {
      const confirmed = await requestConfirmDialog(
        receipt.repo
          ? gt(
              "Withdraw this mod from the Store? Your GitHub repository will stay public. Installed copies will keep working.",
            )
          : gt("Withdraw this mod from review? You can submit it again later."),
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
      setError(e instanceof Error ? e.message : gt("Could not withdraw this mod."));
    }
    setOperation(undefined);
  }
  async function submit() {
    if (!draft || busy) return;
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
      setError(e instanceof Error ? e.message : gt("Submission failed. Try again."));
    }
    setOperation(undefined);
  }
  const listing = draft?.kind === "mod" ? draft.entry.listing : undefined;
  const app = draft?.kind === "app" ? draft.app : undefined;
  const state = receipt?.status;
  const checkLocal = local && state === "pending" && !linked;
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
          {draft ? (
            <>
              <div className="flex items-center gap-4">
                {app ? (
                  <img src={app.icon} alt="" className="size-16 rounded-2xl object-cover" />
                ) : (
                  <span className="grid size-16 shrink-0 place-items-center rounded-2xl bg-muted text-4xl">
                    {listing?.extras.icon}
                  </span>
                )}
                <div className="min-w-0">
                  <h3 className="text-xl font-semibold tracking-tight wrap-anywhere">
                    {app?.name ?? listing?.title}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">
                    {app?.description ?? listing?.summary}
                  </p>
                </div>
              </div>
              {listing ? (
                <ScreenshotGallery
                  name={listing.title}
                  images={listing.screenshots}
                  variant="mod"
                />
              ) : (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3">
                  {app?.tiles.map((src, i) => (
                    <img
                      key={i === 0 ? "first" : "second"}
                      src={src}
                      alt=""
                      className="aspect-video w-full rounded-xl border bg-muted object-contain"
                    />
                  ))}
                </div>
              )}
            </>
          ) : !error ? (
            <p role="status">{gt("Loading listing…")}</p>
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
                {draft?.kind === "mod" && (state === "pending" || state === "approved") && (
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
                      ? null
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
          {!draft && error && generate}
        </div>
      </div>
      <footer className="flex max-h-[65%] shrink-0 flex-wrap items-center justify-between gap-3 overflow-y-auto border-t px-4 py-3">
        <div className="flex-1 text-xs text-muted-foreground">
          {publishMod
            ? gt(
                "Publishing makes your mod, listing and screenshots public on GitHub and in the Store.",
              )
            : workspace
              ? receipt?.repo
                ? null
                : gt("Review is private. Publishing requires a public GitHub repository.")
              : createRepo
                ? gt(
                    "This creates a public GitHub repository from the approved app and submits its link for Store review.",
                  )
                : gt("Refine in chat. Submissions go to private review.")}
        </div>
        {draft && (
          <details className="min-w-0 max-w-full text-xs">
            <summary className="cursor-pointer">{gt("What will be shared")}</summary>
            <pre className="mt-2 max-h-[min(11rem,18dvh)] max-w-lg overflow-auto whitespace-pre-wrap wrap-anywhere">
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
                : [app?.repo ?? gt("Saved app.json and public files"), app?.revision, app?.recipe]
                    .filter(Boolean)
                    .join("\n")}
            </pre>
          </details>
        )}
        {(error || (state && workspace)) && !createRepo && !checkLocal && (
          <Button variant="outline" disabled={busy} onClick={refresh}>
            {gt("Refresh")}
          </Button>
        )}
        {draft &&
          !unconfirmed &&
          (!state || state === "withdrawn" || publishMod || createRepo || checkLocal) && (
            <Button disabled={busy} onClick={() => void submit()}>
              {operation === "submit"
                ? gt("Submitting…")
                : publishMod
                  ? gt("Publish on GitHub")
                  : createRepo
                    ? gt("Create public GitHub repo")
                    : checkLocal
                      ? gt("Check review status")
                      : workspace
                        ? gt("Submit for review")
                        : gt("Publish draft")}
            </Button>
          )}
      </footer>
    </section>
  );
}
