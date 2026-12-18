import { ScreenshotGallery } from "./StoreGallery";
import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";
import { IconBrandGithub } from "@tabler/icons-react";
import {
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CodeXmlIcon,
  CopyIcon,
  GlobeIcon,
  LockKeyholeIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ModPatchReview, ModPatchSummary } from "./ModPatchReview";
import { Input } from "../ui/input";
import { submitMod } from "./modPublication";
import { editors, useLibrary } from "./library";
import { sourceBaseline } from "./sourceTurn";
import { formatLauncherError } from "./launcherError";
import { ModCard } from "./ModCard";
import { source, type ProposedMod, type AppListing, type ReviewReceipt } from "./sourceClient";

type Draft = {
  digest: string;
  files?: string[] | undefined;
  destination?: { account: string; name?: string; repo?: string } | undefined;
} & ({ kind: "app"; app: AppListing } | { kind: "mod"; entry: ProposedMod });
type Props = { id: string; workspace?: string; close: () => void; generate?: ReactNode };
export function StoreListingPane(props: Props) {
  return <Listing key={JSON.stringify([props.id, props.workspace])} {...props} />;
}
function Listing({ id, workspace, close, generate }: Props) {
  const gt = useGT();
  const [draft, setDraft] = useState<Draft | null>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState<"submit" | "withdraw" | "edit" | "refresh">();
  const busy = !!operation;
  const { proposalMessage } = useLibrary();
  const selectedChange =
    workspace && proposalMessage
      ? sourceBaseline(proposalMessage, id, workspace)?.selectedChange
      : undefined;

  const load = useStableCallback(() => {
    let live = true;
    void source(
      workspace
        ? {
            action: "modProposal",
            id,
            workspace,
            includeDestination: true,
            ...(selectedChange ? { selectedChange } : {}),
          }
        : { action: "communityPreview", id, includeDestination: true },
    ).then(
      (result) => {
        if (!live) return;
        setOperation(undefined);
        const digest = result.proposalDigest;
        if (digest && result.modDraft)
          setDraft({
            kind: "mod",
            entry: result.modDraft,
            destination: result.destination,
            digest,
          });
        else if (digest && result.listing)
          setDraft({
            kind: "app",
            app: result.listing,
            destination: result.destination,
            files: result.files,
            digest,
          });
        else setDraft(null);
        setReceipt(result.receipt);
        // Already submitted: offering Submit again could upload it twice.
        setError(result.receiptError ?? "");
        setUnconfirmed(!!result.receiptError);
      },
      (e) => {
        if (!live) return;
        setOperation(undefined);
        setUnconfirmed(true);
        setReceipt(undefined);
        const message = formatLauncherError(e, gt("Could not load the listing."));
        if (!workspace && message === "Add listing.json (at most 16 KiB).") {
          setDraft(null);
          setError("");
        } else setError(message);
      },
    );
    return () => {
      live = false;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the local listing and review receipt when this workspace opens.
  useEffect(load, [load]);
  const local = draft?.kind === "app" && !draft.app.repo;
  const createRepo = local && receipt?.status === "approved" && !receipt.repo;
  const isMod = draft?.kind === "mod";
  const publishMod = isMod && receipt?.status === "approved" && !receipt.repo;
  async function saveDetails(data: FormData) {
    if (busy || !workspace || draft?.kind !== "mod") return;
    setOperation("edit");
    setError("");
    try {
      const result = await source({
        action: "modProposal",
        ...(selectedChange ? { selectedChange } : {}),
        includeDestination: true,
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
        setDraft({
          kind: "mod",
          entry: result.modDraft,
          destination: result.destination,
          digest: result.proposalDigest,
        });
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
        if (result.receipt?.status === "withdrawn" && result.receipt.id === receipt.id) load();
        else setError(gt("Could not confirm withdrawal. Try again."));
      }
    } catch (e) {
      setError(formatLauncherError(e, gt("Could not withdraw this mod.")));
    }
    setOperation(undefined);
  }
  const checkLocal = local && receipt?.status === "pending" && !receipt.repo;
  const destination = draft?.destination;
  const canSubmit =
    !!destination &&
    (!(publishMod || createRepo || (draft?.kind === "app" && draft.app.repo)) ||
      !!destination.repo) &&
    !editing &&
    !unconfirmed &&
    (!receipt || receipt.status === "withdrawn" || publishMod || createRepo);
  async function submit(button: HTMLButtonElement) {
    if (!draft || !destination || busy || !canSubmit) return;
    setOperation("submit");
    setError("");
    try {
      const consent = {
        reviewedDigest: draft.digest,
        account: destination.account,
        ...(destination.repo ? { repo: destination.repo } : {}),
        ...((publishMod || createRepo) && receipt ? { receiptId: receipt.id } : {}),
      };
      if (workspace) {
        const next = await submitMod(
          {
            action: publishMod ? "modPublish" : "modSubmit",
            id,
            workspace,
            ...consent,
          },
          button,
        );
        if (next?.status === "approved" && !next.repo) load();
        else if (next) setReceipt(next);
      } else {
        const result = await source({
          action: local && !createRepo ? "communityDraft" : "communityPublish",
          id,
          ...consent,
        });
        if (result.submission) {
          setReceipt({
            id: result.submission.repo,
            status: "pending",
            repo: result.submission.repo,
          });
        } else if (result.receipt?.status === "approved") load();
        else if (result.receipt) setReceipt(result.receipt);
        else setError(gt("Could not confirm submission. Try again."));
      }
    } catch (e) {
      setError(formatLauncherError(e, gt("Submission failed. Try again.")));
    }
    setOperation(undefined);
  }
  const listing = draft?.kind === "mod" ? draft.entry.listing : undefined;
  const app = draft?.kind === "app" ? draft.app : undefined;
  const state = receipt?.status;
  const editable = !!listing && !unconfirmed && (!state || state === "withdrawn");

  const publishing = publishMod || createRepo;
  const repo = receipt?.repo;
  const showRefresh =
    !editing && (checkLocal || (isMod && state) || draft === null || (error && !createRepo));
  const refreshLabel = checkLocal ? gt("Check review status") : gt("Refresh");
  const NoticeIcon = publishing || app?.repo ? GlobeIcon : LockKeyholeIcon;
  const notice = listing
    ? publishMod
      ? gt("Your mod, listing and screenshots go public on GitHub and in the Store.")
      : gt("Only reviewers receive your mod, listing and screenshots.")
    : createRepo
      ? gt(
          "Your app files and listing go public on GitHub before Store review. They stay public if you withdraw.",
        )
      : app?.repo
        ? gt("Only your listing and public GitHub link go to Store reviewers.")
        : gt(
            "Only reviewers receive your app files, listing and screenshots. Publishing makes them public on GitHub.",
          );
  return (
    <section
      aria-label={gt("Store listing")}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <header className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <h2 className="me-auto text-sm font-medium">{gt("Store listing")}</h2>
        {draft && !editing && (
          <Dialog>
            <DialogTrigger render={<Button variant="ghost-muted" size="xs" />}>
              <CodeXmlIcon />
              {gt("View files")}
            </DialogTrigger>
            <DialogPopup className="max-w-2xl">
              <ListingFiles draft={draft} receipt={receipt} />
            </DialogPopup>
          </Dialog>
        )}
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
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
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
              {editing && (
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
          {!draft && (draft === null || error) && generate}
        </div>
      </div>
      {(draft || error || showRefresh) && (!editing || error) && (
        <footer className="max-h-[50%] shrink-0 overflow-y-auto border-t scrollbar-gutter-both">
          <div className="mx-auto flex max-w-3xl flex-col gap-1.5 px-4 py-3">
            {(state || error || showRefresh) && (
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-sm">
                {state && (
                  <span role="status" className="flex items-center gap-2 font-medium">
                    {state === "pending" && <ClockIcon className="size-4" />}
                    {state === "approved" && <CircleCheckIcon className="size-4" />}
                    {state === "pending"
                      ? gt("Submitted for review")
                      : state === "approved"
                        ? repo
                          ? gt("Published")
                          : gt("Approved")
                        : state === "withdrawn"
                          ? gt("Withdrawn")
                          : state === "blocked"
                            ? gt("Blocked by scan")
                            : gt("Rejected")}
                  </span>
                )}
                {error && (
                  <p
                    role="alert"
                    className={
                      state
                        ? "order-last w-full text-destructive wrap-anywhere"
                        : "min-w-0 flex-1 text-destructive wrap-anywhere"
                    }
                  >
                    {error}
                  </p>
                )}
                {!workspace && draft === null && !error && (
                  <p className="min-w-0 flex-1 text-xs leading-4.5 text-muted-foreground">
                    {notice}
                  </p>
                )}
                {showRefresh && (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={busy}
                    aria-label={refreshLabel}
                    title={refreshLabel}
                    onClick={() => {
                      setOperation("refresh");
                      load();
                    }}
                  >
                    {operation === "refresh" ? <Spinner /> : <RefreshCwIcon />}
                  </Button>
                )}
                {isMod && (state === "pending" || state === "approved") && (
                  <Button
                    className="ms-auto"
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busy}
                    onClick={(event) => void withdraw(event.currentTarget)}
                  >
                    {gt("Withdraw")}
                  </Button>
                )}
              </div>
            )}
            {receipt?.reason && <p className="text-sm wrap-anywhere">{receipt.reason}</p>}

            {repo ? (
              <PublishedLink repo={repo} revision={receipt.revision} isMod={isMod} />
            ) : (
              draft &&
              !editing && (
                <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
                  <p className="flex min-w-0 flex-[1_1_15rem] items-start gap-2 text-xs leading-4.5 text-muted-foreground">
                    <NoticeIcon className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0 wrap-anywhere">
                      <span>{notice}</span>
                      {destination && (
                        <span className="mt-1 block select-text font-medium text-foreground">
                          {gt("Store")} · {destination.name} #{destination.account.slice(0, 8)}
                          {destination.repo && (
                            <span className="block">github.com/{destination.repo}</span>
                          )}
                        </span>
                      )}
                    </span>
                  </p>
                  {canSubmit && (
                    <Button
                      size="multiline"
                      disabled={busy}
                      onClick={(event) => void submit(event.currentTarget)}
                    >
                      {operation === "submit" ? (
                        <Spinner />
                      ) : publishing ? (
                        <IconBrandGithub />
                      ) : null}
                      {publishing ? gt("Publish on GitHub") : gt("Submit for review")}
                    </Button>
                  )}
                </div>
              )
            )}
          </div>
        </footer>
      )}
    </section>
  );
}

function PublishedLink({
  repo,
  revision,
  isMod,
}: {
  repo: string;
  revision: string | undefined;
  isMod: boolean;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt("Could not copy") }),
  });
  const url = "https://github.com/" + repo;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="min-w-0 flex-[1_1_12rem] space-y-1 text-xs text-muted-foreground">
        <a
          className="flex w-fit max-w-full items-center gap-1.5 text-foreground hover:underline"
          aria-label={gt("View source on GitHub") + " · " + repo}
          href={revision ? url + "/tree/" + revision : url}
          target="_blank"
          rel="noreferrer"
        >
          <IconBrandGithub className="size-4 shrink-0" />
          <span className="truncate">{repo}</span>
        </a>
        <p>
          {isMod
            ? gt("Install now with Store → Import mod.")
            : gt("Public on GitHub. Awaiting Store approval.")}
        </p>
      </div>
      <Button
        className="ms-auto"
        variant="outline"
        size="sm-multiline"
        aria-label={isCopied ? gt("Copied") : gt("Copy GitHub link")}
        onClick={() => copyToClipboard(url, undefined)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
        {gt("Copy GitHub link")}
      </Button>
    </div>
  );
}

function ListingFiles({ draft, receipt }: { draft: Draft; receipt: ReviewReceipt | undefined }) {
  const gt = useGT();
  const [raw, setRaw] = useState(false);
  const entry = draft.kind === "mod" ? draft.entry : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="me-6">
          {draft.kind === "mod" ? draft.entry.listing.title : draft.app.name}
        </DialogTitle>
        {entry && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <ModPatchSummary patch={entry.mod.patch} />
            <Button size="xs" variant="outline" onClick={() => setRaw(!raw)}>
              {raw ? gt("Changes") : gt("Patch and metadata")}
            </Button>
          </div>
        )}
      </DialogHeader>
      <DialogPanel>
        <p className="mb-2 text-xs text-muted-foreground wrap-anywhere select-text">
          {[
            ...(draft.kind === "mod"
              ? [
                  ...(receipt?.status === "approved"
                    ? ["agent-native.json", "change.patch", "README.md"]
                    : []),
                  "mod.t3mod.json",
                ]
              : [...(draft.files ?? []), "app.yaml", "icon.png"]),
            "listing.json",
            "tile-1.png",
            "tile-2.png",
          ].join(" · ")}
        </p>
        {draft.kind === "app" ? (
          <>
            <p className="text-sm wrap-anywhere select-text">
              {draft.app.repo ?? gt("Saved app.json and public files")} {draft.app.revision}
            </p>
            <FileContents name="app.yaml" text={draft.app.recipe} />
          </>
        ) : raw ? (
          <>
            <FileContents name="change.patch" text={draft.entry.mod.patch} />
            <FileContents
              name={gt("Metadata")}
              text={JSON.stringify(
                {
                  ...draft.entry.mod,
                  patch: undefined,
                  listing: { ...draft.entry.listing, screenshots: undefined },
                },
                null,
                2,
              )}
            />
          </>
        ) : (
          <ModPatchReview patch={draft.entry.mod.patch} />
        )}
        {entry && receipt && (
          <p className="text-xs text-muted-foreground wrap-anywhere select-text">
            {gt("Review ID {id}", { id: receipt.id })}
          </p>
        )}
      </DialogPanel>
    </>
  );
}

function FileContents({ name, text }: { name: string; text: string }) {
  return (
    <div className="space-y-1.5">
      <h3 className="text-sm font-medium">{name}</h3>
      <pre
        tabIndex={0}
        aria-label={name}
        className="max-h-72 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere select-text"
      >
        {text}
      </pre>
    </div>
  );
}
