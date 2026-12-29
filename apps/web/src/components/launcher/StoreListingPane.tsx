import { SharedModArtwork } from "./ModArtwork";
import { Tabs } from "@base-ui/react/tabs";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { IconBrandGithub } from "@tabler/icons-react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClockIcon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  LockKeyholeIcon,
  Maximize2Icon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { BoundedFileView, ModPatchReview, ModPatchSummary, isLargePatch } from "./ModPatchReview";
import { Input } from "../ui/input";
import { currentWorkspaceAppMode, useWorkspaceApp } from "@agent-native/shell";
import { openSyncAccount } from "./personalLibrary";
import { submitPublication } from "./publication";
import { runAdvancedAction } from "./customModAdvanced";
import { editors, rememberShownListing, showCustomMods, useLibrary } from "./library";
import { sourceBaseline } from "./sourceTurn";
import { formatLauncherError } from "./launcherError";
import { ModCard } from "./ModCard";
import {
  source,
  type AppListing,
  type CanonicalModBundlePreview,
  type IncompleteMod,
  type ProposedMod,
  type ReviewReceipt,
} from "./sourceClient";

type Draft = {
  digest: string;
  files?: string[] | undefined;
  bundle?: CanonicalModBundlePreview | undefined;
  includedChanges?: Awaited<ReturnType<typeof source>>["includedChanges"];
  destination?: { account: string; name?: string; repo?: string; path?: string } | undefined;
} & ({ kind: "app"; app: AppListing } | { kind: "mod"; entry: ProposedMod });
type Props = { preparing?: boolean; id: string; workspace?: string; close: () => void };
export function StoreListingPane(props: Props) {
  return <Listing key={JSON.stringify([props.id, props.workspace])} {...props} />;
}
function Listing({ id, workspace, close, preparing }: Props) {
  const gt = useGT();
  const [draft, setDraft] = useState<Draft | null>();
  const [combinedDigest, setCombinedDigest] = useState<string>();
  const [updatePending, setUpdatePending] = useState(false);
  const [incomplete, setIncomplete] = useState<IncompleteMod>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  const [error, setError] = useState("");
  const [publicationIssue, setPublicationIssue] = useState<"store" | "github" | "unavailable">();
  const [editingAt, setEditingAt] = useState<number>();
  const editing = editingAt !== undefined;
  const [operation, setOperation] = useState<
    "submit" | "export" | "withdraw" | "edit" | "refresh"
  >();
  const busy = !!operation;
  const { proposalMessage, proposalRevision } = useLibrary();
  // Save returns the updated listing. Only catch up if a new revision arrived during the edit.
  const revision = workspace ? proposalRevision : 0;
  const signingIn = useWorkspaceApp()?.catalogId === "dispatch" && publicationIssue === "store";
  const refresh = editingAt ?? (signingIn ? undefined : revision);
  // A write owns the visible listing until it finishes. Coalesce any overlapping
  // reads into one refresh afterward, including a read already in flight.
  const reads = useRef<symbol | "working" | "deferred" | null>(null);
  const selectedChange =
    workspace && proposalMessage
      ? sourceBaseline(proposalMessage, id, workspace)?.selectedChange
      : undefined;

  function applyReviewStatus(result: Awaited<ReturnType<typeof source>>) {
    setReceipt(result.receipt);
    setError(result.receiptError ?? "");
    // Avoid a duplicate submission until the account and any earlier receipt are known.
    setPublicationIssue(result.signInRequired ?? (result.receiptError ? "unavailable" : undefined));
  }

  const load = useStableCallback(() => {
    if (reads.current === "working" || reads.current === "deferred") {
      reads.current = "deferred";
      return;
    }
    const read = Symbol();
    reads.current = read;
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
        if (read !== reads.current) return;
        reads.current = null;
        setOperation((current) => (current === "refresh" ? undefined : current));
        if (workspace && result.proposalStamp)
          rememberShownListing(workspace, result.proposalStamp);
        const digest = result.proposalDigest;
        setUpdatePending(!!workspace && !!result.updatePending);
        setIncomplete(result.incompleteMod);
        if (digest && result.modDraft)
          setDraft({
            kind: "mod",
            entry: result.modDraft,
            bundle: result.modBundle,
            includedChanges: result.includedChanges,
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
        applyReviewStatus(result);
      },
      (e) => {
        if (read !== reads.current) return;
        reads.current = null;
        setOperation((current) => (current === "refresh" ? undefined : current));
        setPublicationIssue("unavailable");
        setReceipt(undefined);
        setIncomplete(undefined);
        setUpdatePending(false);
        if (workspace) setDraft(null);
        const message = formatLauncherError(e, gt`Could not load the listing.`);
        if (!workspace && message === "Add listing.json (at most 16 KiB).") {
          setDraft(null);
          setError("");
        } else setError(message);
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing this pane invalidates its in-flight read and any deferred refresh.
  useEffect(
    () => () => {
      reads.current = null;
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the mounted listing on return from sign-in as well as on open and revision changes.
  useEffect(() => {
    if (refresh !== undefined) load();
  }, [load, refresh]);
  function begin(action: "submit" | "export" | "withdraw") {
    reads.current = reads.current ? "deferred" : "working";
    setOperation(action);
  }
  function finish() {
    const deferred = reads.current === "deferred";
    reads.current = null;
    setOperation(deferred ? "refresh" : undefined);
    if (deferred) load();
  }
  const local = draft?.kind === "app" && !draft.app.repo;
  const createRepo = local && receipt?.status === "approved" && !receipt.repo;
  const appName = editors.find((entry) => entry.id === id)?.name ?? id;
  const isMod = draft?.kind === "mod";
  const needsConsent = !!draft?.includedChanges && combinedDigest !== draft.digest;
  const publishMod = isMod && !receipt?.repo;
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
        if (result.proposalStamp) rememberShownListing(workspace, result.proposalStamp);
        setDraft({
          kind: "mod",
          entry: result.modDraft,
          bundle: result.modBundle,
          destination: result.destination,
          digest: result.proposalDigest,
          includedChanges: draft.includedChanges,
        });
        applyReviewStatus(result);
        setEditingAt(undefined);
      } else setError(gt`Could not save the listing.`);
    } catch (e) {
      setError(formatLauncherError(e, gt`Could not save the listing.`));
    }
    setOperation(undefined);
  }
  async function exportZip() {
    if (busy || needsConsent || !workspace || draft?.kind !== "mod") return;
    begin("export");
    setError("");
    try {
      const result = await source({
        action: "modExportZip",
        id,
        workspace,
        reviewedDigest: draft.digest,
        ...(draft.destination?.repo ? { repo: draft.destination.repo } : {}),
        ...(selectedChange ? { selectedChange } : {}),
      });
      if (result.exported) {
        const filename = draft.bundle?.id ? `${draft.bundle.id}.zip` : gt`Mod ZIP`;
        toastManager.add({
          type: "success",
          title: gt`Exported ${{ name: filename }}`,
          description: gt`Contains mod.json, changes.patch and README.md. Nothing was uploaded.`,
        });
      }
    } catch (e) {
      setError(formatLauncherError(e, gt`Could not export the mod ZIP.`));
    }
    finish();
  }
  async function withdraw(button: HTMLButtonElement) {
    if (busy || editing || draft?.kind !== "mod" || !receipt) return;
    begin("withdraw");
    try {
      const confirmed = await requestConfirmDialog(
        receipt.repo
          ? gt`Withdraw this mod from Apps & Mods? Your GitHub repository will stay public. Installed copies will keep working.`
          : gt`Withdraw this mod from Apps & Mods? You can publish it again later.`,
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
        else setError(gt`Could not confirm withdrawal. Try again.`);
      }
    } catch (e) {
      setError(formatLauncherError(e, gt`Could not withdraw this mod.`));
    }
    finish();
  }
  const checkLocal = local && receipt?.status === "pending" && !receipt.repo;
  const destination = draft?.destination;
  const modPath = destination?.path ?? draft?.bundle?.path;
  const canSubmit =
    !!destination &&
    (!(publishMod || createRepo || (draft?.kind === "app" && draft.app.repo)) ||
      !!destination.repo) &&
    !editing &&
    !publicationIssue &&
    (!receipt ||
      receipt.status === "withdrawn" ||
      (isMod && receipt.status === "approved" && !receipt.repo) ||
      createRepo);
  async function submit(button: HTMLButtonElement) {
    if (!draft || !destination || preparing || busy || needsConsent || !canSubmit) return;
    begin("submit");
    setError("");
    try {
      const consent = {
        reviewedDigest: draft.digest,
        account: destination.account,
        ...(destination.repo ? { repo: destination.repo } : {}),
        ...(isMod && modPath ? { modPath } : {}),
        ...(((isMod && receipt?.status === "approved") || createRepo) && receipt
          ? { receiptId: receipt.id }
          : {}),
      };
      const next = await submitPublication(
        workspace
          ? {
              action: "modPublish",
              id,
              workspace,
              ...(selectedChange ? { selectedChange } : {}),
              ...consent,
            }
          : {
              action: local && !createRepo ? "communityDraft" : "communityPublish",
              id,
              ...consent,
            },
        button,
      );
      if (!isMod && next?.status === "approved" && !next.repo) load();
      else if (next && reads.current === "working") setReceipt(next);
    } catch (e) {
      setError(formatLauncherError(e, gt`Publication failed. Try again.`));
    }
    finish();
  }
  const listing = draft?.kind === "mod" ? draft.entry.listing : incomplete?.listing;
  const app = draft?.kind === "app" ? draft.app : undefined;
  const state = receipt?.status;
  const editable = isMod && !!listing && !receipt?.repo && state !== "pending";

  const publishing = publishMod || createRepo;
  const repo = receipt?.repo;
  const publishedPath = receipt?.path ?? modPath;
  const showRefresh =
    !editing &&
    (publicationIssue === "store" ||
      publicationIssue === "github" ||
      checkLocal ||
      (isMod && state) ||
      draft === null ||
      (error && !createRepo));
  const refreshLabel = checkLocal ? gt`Check review status` : gt`Refresh`;
  const NoticeIcon = publishing || app?.repo ? GlobeIcon : LockKeyholeIcon;
  const notice = listing
    ? gt`Publishing makes your mod public on GitHub and lists it in Apps & Mods after basic checks.`
    : createRepo
      ? gt`Your app files and listing go public on GitHub and are listed in Apps & Mods. They stay public if you withdraw.`
      : app?.repo
        ? gt`Your listing and public GitHub link are listed in Apps & Mods after basic checks.`
        : gt`Only reviewers receive your app files, listing and screenshots. Publishing makes them public on GitHub and lists them in Apps & Mods.`;
  return (
    <section
      aria-label={gt`Listing`}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <header className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <h2 className="me-auto text-sm font-medium">{gt`Listing`}</h2>
        {draft && !editing && (
          <Dialog>
            <DialogTrigger render={<Button variant="ghost-muted" size="xs" />}>
              <CodeXmlIcon />
              {gt`View files`}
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
          aria-label={gt`Close listing`}
          onClick={close}
        >
          <XIcon />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          {draft || incomplete ? (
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
                      {gt`Icon`}
                      <Input
                        name="icon"
                        required
                        maxLength={16}
                        disabled={busy}
                        defaultValue={listing.extras.icon}
                      />
                    </label>
                    <label className="grid min-w-0 flex-1 gap-1">
                      {gt`Name`}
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
                    {gt`Description`}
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
                        setEditingAt(undefined);
                        setError("");
                        // A read may have been interrupted, even without a new revision.
                        if (editingAt === revision) load();
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                    <Button type="submit" disabled={busy}>
                      {gt`Save details`}
                    </Button>
                  </div>
                </form>
              ) : listing ? (
                <>
                  <ModCard
                    detailOnly
                    name={listing.title}
                    appName={editors.find((entry) => entry.id === id)?.name}
                    summary={listing.summary}
                    icon={
                      <SharedModArtwork
                        id={"community:" + (draft?.digest ?? id)}
                        glyph={listing.extras.icon}
                      />
                    }
                    fallbackGallery={
                      <AuthorScreenshots name={listing.title} images={listing.screenshots} />
                    }
                    action={
                      editable && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            reads.current = null;
                            setEditingAt(revision);
                          }}
                        >
                          {gt`Edit details`}
                        </Button>
                      )
                    }
                  />
                  {!!listing.tags?.length && (
                    <p className="text-xs text-muted-foreground">{listing.tags.join(" · ")}</p>
                  )}
                  {draft?.kind === "mod" && (
                    <section aria-label={gt`Changes included`} className="space-y-2 border-t pt-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <h3 className="font-medium text-foreground">{gt`Changes included`}</h3>
                        <ModPatchSummary patch={draft.entry.mod.patch} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {gt`Check the files for private details before sharing.`}
                      </p>
                      <ModPatchReview patch={draft.entry.mod.patch} />
                    </section>
                  )}
                </>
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
                  <AuthorScreenshots name={app.name} images={app.tiles} />
                  <p className="max-w-prose leading-relaxed wrap-anywhere whitespace-pre-line">
                    {app.description}
                  </p>
                </>
              ) : null}
              {editing && listing && (
                <AuthorScreenshots name={listing.title} images={listing.screenshots} canAdd />
              )}
              {editing && (
                <p className="text-sm text-muted-foreground">
                  {gt`Use this chat to refine the name, icon or screenshots.`}
                </p>
              )}
            </>
          ) : updatePending ? (
            <div className="space-y-3">
              <p
                role="status"
                className="text-sm"
              >{gt`Update ${{ name: appName }} before publishing. You can review and keep your changes first.`}</p>
              <Button
                disabled={busy}
                onClick={() => {
                  close();
                  if (!runAdvancedAction(id, "review")) showCustomMods();
                }}
              >
                {gt`Update ${{ name: appName }}`}
              </Button>
            </div>
          ) : !error ? (
            <p role="status">
              {draft === null ? gt`Ask your agent to prepare a listing.` : gt`Loading listing…`}
            </p>
          ) : null}
        </div>
      </div>
      {(draft || error || showRefresh) && (!editing || error) && (
        <footer className="max-h-[50%] shrink-0 overflow-y-auto border-t scrollbar-gutter-both">
          <div className="mx-auto flex max-w-3xl flex-col gap-1.5 px-4 py-3">
            {(state || error || showRefresh) && (
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-sm">
                {incomplete && (
                  <>
                    <span role="status" className="min-w-0 flex-1 text-muted-foreground">
                      {incomplete.missingScreenshots.length === 2
                        ? gt`Add both screenshots before publishing.`
                        : gt`Add screenshot ${{ number: incomplete.missingScreenshots[0] }} before publishing.`}
                    </span>
                    <Button size="sm" variant="outline" onClick={close}>
                      <ChevronLeftIcon />
                      {gt`Back to app`}
                    </Button>
                  </>
                )}
                {state && (
                  <span role="status" className="flex items-center gap-2 font-medium">
                    {state === "pending" && <ClockIcon className="size-4" />}
                    {state === "approved" && <CircleCheckIcon className="size-4" />}
                    {state === "pending"
                      ? gt`Submitted for review`
                      : state === "approved"
                        ? repo
                          ? gt`Published`
                          : gt`Basic checks complete`
                        : state === "withdrawn"
                          ? gt`Withdrawn`
                          : state === "blocked"
                            ? gt`Blocked by checks`
                            : gt`Rejected`}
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
                {publicationIssue === "store" && !editing && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void openSyncAccount(currentWorkspaceAppMode()).catch(() =>
                        toastManager.add({ type: "error", title: gt`Could not open the link` }),
                      )
                    }
                  >
                    {gt`Sign in`}
                  </Button>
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
                {!editing && isMod && (state === "pending" || state === "approved") && (
                  <Button
                    className="ms-auto"
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busy}
                    onClick={(event) => void withdraw(event.currentTarget)}
                  >
                    {gt`Withdraw`}
                  </Button>
                )}
              </div>
            )}
            {receipt?.reason && <p className="text-sm wrap-anywhere">{receipt.reason}</p>}

            {draft?.includedChanges && !editing && (
              <div className="space-y-1 text-sm">
                <label className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={!needsConsent}
                    disabled={busy}
                    onCheckedChange={(checked) =>
                      setCombinedDigest(checked ? draft.digest : undefined)
                    }
                  />
                  {gt`Include these changes together`}
                </label>
                <ul className="ms-6 text-xs text-muted-foreground">
                  {draft.includedChanges.map(({ id: changeId, savedAt, files }) => (
                    <li key={changeId} className="wrap-anywhere">
                      {new Date(savedAt).toLocaleString()} · {files.join(", ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {repo ? (
              <PublishedLink
                repo={repo}
                revision={receipt.revision}
                path={publishedPath}
                status={state}
                isMod={isMod}
                onExportZip={
                  isMod && workspace && !needsConsent ? () => void exportZip() : undefined
                }
                exporting={operation === "export"}
              />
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
                          {!isMod && (
                            <>
                              {gt`Apps & Mods`} · {destination.name}
                            </>
                          )}
                          {destination.repo && (
                            <span className="block">
                              github.com/{destination.repo}
                              {isMod && modPath ? `/${modPath}` : ""}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {isMod && workspace && (
                      <Button
                        variant="outline"
                        size="multiline"
                        disabled={preparing || busy || needsConsent}
                        onClick={() => void exportZip()}
                      >
                        {operation === "export" ? <Spinner /> : <DownloadIcon />}
                        {gt`Export ZIP`}
                      </Button>
                    )}
                    {canSubmit && (
                      <Button
                        size="multiline"
                        disabled={preparing || busy || needsConsent}
                        onClick={(event) => void submit(event.currentTarget)}
                      >
                        {operation === "submit" ? (
                          <Spinner />
                        ) : publishing ? (
                          <IconBrandGithub />
                        ) : null}
                        {publishing ? gt`Publish on GitHub` : gt`Submit for review`}
                      </Button>
                    )}
                  </div>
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
  path,
  status,
  isMod,
  onExportZip,
  exporting,
}: {
  repo: string;
  revision: string | undefined;
  path?: string | undefined;
  status?: ReviewReceipt["status"] | undefined;
  isMod: boolean;
  onExportZip?: (() => void) | undefined;
  exporting?: boolean | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
  });
  const baseUrl = "https://github.com/" + repo;
  const url = revision
    ? `${baseUrl}/tree/${revision}${isMod && path ? `/${path}` : ""}`
    : isMod && path
      ? `${baseUrl}/tree/main/${path}`
      : baseUrl;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="min-w-0 flex-[1_1_12rem] space-y-1 text-xs text-muted-foreground">
        <a
          className="flex w-fit max-w-full items-center gap-1.5 text-foreground hover:underline"
          aria-label={gt`View source on GitHub` + " · " + repo}
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          <IconBrandGithub className="size-4 shrink-0" />
          <span className="truncate">
            {repo}
            {isMod && path ? ` · ${path}` : ""}
          </span>
        </a>
        <p>
          {isMod
            ? gt`Basic checks complete. Install now with Apps & Mods → Import mod.`
            : status === "approved"
              ? gt`Public on GitHub. Listed in Apps & Mods.`
              : gt`Public on GitHub. Awaiting approval.`}
        </p>
      </div>
      <div className="ms-auto flex flex-wrap items-center gap-2">
        {onExportZip && (
          <Button variant="outline" size="sm-multiline" disabled={exporting} onClick={onExportZip}>
            {exporting ? <Spinner /> : <DownloadIcon />}
            {gt`Export ZIP`}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm-multiline"
          aria-label={isCopied ? gt`Copied` : gt`Copy GitHub link`}
          onClick={() => copyToClipboard(isMod ? url : baseUrl, undefined)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {gt`Copy GitHub link`}
        </Button>
      </div>
    </div>
  );
}

function ListingFiles({ draft, receipt }: { draft: Draft; receipt: ReviewReceipt | undefined }) {
  const gt = useGT();
  const [tab, setTab] = useState("changes.patch");
  const entry = draft.kind === "mod" ? draft.entry : undefined;
  const bundle = draft.kind === "mod" ? draft.bundle : undefined;
  const fallbackReadme = entry
    ? [
        `# ${entry.listing.title}`,
        entry.listing.summary,
        ...(entry.mod.instructions && entry.mod.instructions !== entry.listing.summary
          ? [entry.mod.instructions]
          : []),
      ].join("\n\n")
    : "";
  const manifestText =
    bundle?.files["mod.json"] ??
    (entry
      ? JSON.stringify(
          {
            ...entry.mod,
            patch: undefined,
            listing: { ...entry.listing, screenshots: undefined },
          },
          null,
          2,
        )
      : "");
  const patchText = bundle?.files["changes.patch"] ?? entry?.mod.patch ?? "";
  const readmeText = bundle?.files["README.md"] ?? fallbackReadme;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="me-6">
          {draft.kind === "mod" ? draft.entry.listing.title : draft.app.name}
        </DialogTitle>
        {entry && !isLargePatch(patchText) && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <ModPatchSummary patch={entry.mod.patch} />
          </div>
        )}
      </DialogHeader>
      <DialogPanel>
        {draft.kind === "app" ? (
          <>
            <p className="mb-2 text-xs text-muted-foreground wrap-anywhere select-text">
              {[
                ...(draft.files ?? []),
                "app.yaml",
                "icon.png",
                "listing.json",
                "tile-1.png",
                "tile-2.png",
              ].join(" · ")}
            </p>
            <p className="text-sm wrap-anywhere select-text">
              {draft.app.repo ?? gt`Saved app.json and public files`} {draft.app.revision}
            </p>
            <BoundedFileView name="app.yaml" text={draft.app.recipe} kind="plain" />
          </>
        ) : (
          <Tabs.Root value={tab} onValueChange={(value) => setTab(String(value))}>
            <Tabs.List
              aria-label={gt`Package files`}
              activateOnFocus
              className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl bg-muted p-1"
            >
              {["mod.json", "changes.patch", "README.md"].map((name) => (
                <Tabs.Tab
                  key={name}
                  value={name}
                  className="inline-flex min-h-8 items-center rounded-lg px-3 font-mono text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-sm"
                >
                  {name}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <Tabs.Panel value="mod.json" className="pt-3">
              <BoundedFileView
                key={"mod.json:" + manifestText.length}
                name="mod.json"
                text={manifestText}
                kind="json"
              />
            </Tabs.Panel>
            <Tabs.Panel value="changes.patch" className="pt-3">
              <div className="space-y-1.5">
                {!isLargePatch(patchText) && <h3 className="text-sm font-medium">changes.patch</h3>}
                <ModPatchReview patch={patchText} />
              </div>
            </Tabs.Panel>
            <Tabs.Panel value="README.md" className="pt-3">
              <BoundedFileView
                key={"README.md:" + readmeText.length}
                name="README.md"
                text={readmeText}
                kind="readme"
              />
            </Tabs.Panel>
          </Tabs.Root>
        )}
        {entry && receipt && (
          <p className="mt-3 text-xs text-muted-foreground wrap-anywhere select-text">
            {gt`Listing ID ${{ id: receipt.id }}`}
          </p>
        )}
      </DialogPanel>
    </>
  );
}

// Package files can reach 2 MiB (changes.patch). Render a bounded window of
// lines and grow it on request instead of mounting every line at once.
function AuthorScreenshots({
  name,
  images,
  canAdd = false,
}: {
  name: string;
  images: readonly string[] | undefined;
  canAdd?: boolean;
}) {
  const gt = useGT();
  const [active, setActive] = useState<number>();
  const list = images ?? [];
  if (!list.length && !canAdd) return null;
  const current = active !== undefined && active < list.length ? active : 0;
  const label = (i: number) =>
    list.length > 1
      ? gt`${{ name }} screenshot ${{ number: i + 1 }} of ${{ count: list.length }}`
      : name;
  function move(delta: number) {
    setActive((current + delta + list.length) % list.length);
  }
  function keys(event: React.KeyboardEvent) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      move(event.key === "ArrowRight" ? 1 : -1);
    }
  }
  return (
    <section aria-label={gt`Screenshots`} className="space-y-2">
      <h3 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm font-medium">
        {gt`Screenshots`}
        <span className="text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">
          ({list.length})
        </span>
      </h3>
      {list.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {list.map((src, i) => (
            <button
              key={label(i)}
              type="button"
              onClick={() => setActive(i)}
              aria-label={gt`View ${{ name }} screenshot ${{ number: i + 1 }} of ${{ count: list.length }}`}
              className="group relative aspect-[16/10] cursor-zoom-in overflow-hidden rounded-xl bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
            >
              <img src={src} alt={label(i)} loading="lazy" className="size-full object-cover" />
              <span className="absolute right-2 bottom-2 rounded-full bg-black/70 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2Icon className="size-3.5" />
              </span>
            </button>
          ))}
        </div>
      )}
      {canAdd && (
        <p className="text-xs text-muted-foreground">
          {gt`Ask your agent in chat to add or replace screenshots.`}
        </p>
      )}
      {list.length > 0 && (
        <Dialog
          open={active !== undefined}
          onOpenChange={(open) => {
            if (!open) setActive(undefined);
          }}
        >
          <DialogPopup className="w-fit max-w-[95vw]" onKeyDown={keys}>
            <div className="space-y-3 p-4">
              <div className="pr-8">
                <DialogTitle>{name}</DialogTitle>
              </div>
              <img
                src={list[current]}
                alt={label(current)}
                className="mx-auto max-h-[min(78vh,calc(100dvh-10rem))] max-w-[min(90vw,calc(100vw-3rem))] rounded-md object-contain"
              />
              {list.length > 1 && (
                <div className="flex items-center justify-center gap-3">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Previous screenshot`}
                    onClick={() => move(-1)}
                  >
                    <ChevronLeftIcon />
                  </Button>
                  <span className="text-xs tabular-nums" aria-live="polite">
                    {current + 1} / {list.length}
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Next screenshot`}
                    onClick={() => move(1)}
                  >
                    <ChevronRightIcon />
                  </Button>
                </div>
              )}
            </div>
          </DialogPopup>
        </Dialog>
      )}
    </section>
  );
}
