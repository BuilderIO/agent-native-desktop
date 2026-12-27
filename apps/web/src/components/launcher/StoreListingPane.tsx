import { SharedModArtwork } from "./ModArtwork";
import { ScreenshotGallery } from "./StoreGallery";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { IconBrandGithub } from "@tabler/icons-react";
import {
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CodeXmlIcon,
  CopyIcon,
  DownloadIcon,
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
import { submitPublication } from "./publication";
import { editors, useLibrary } from "./library";
import { sourceBaseline } from "./sourceTurn";
import { formatLauncherError } from "./launcherError";
import { ModCard } from "./ModCard";
import {
  source,
  type AppListing,
  type CanonicalModBundlePreview,
  type ProposedMod,
  type ReviewReceipt,
} from "./sourceClient";

type Draft = {
  digest: string;
  files?: string[] | undefined;
  bundle?: CanonicalModBundlePreview | undefined;
  destination?: { account: string; name?: string; repo?: string; path?: string } | undefined;
} & ({ kind: "app"; app: AppListing } | { kind: "mod"; entry: ProposedMod });
type Props = { preparing?: boolean; id: string; workspace?: string; close: () => void };
export function StoreListingPane(props: Props) {
  return <Listing key={JSON.stringify([props.id, props.workspace])} {...props} />;
}
function Listing({ id, workspace, close, preparing }: Props) {
  const gt = useGT();
  const [draft, setDraft] = useState<Draft | null>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState<
    "submit" | "export" | "withdraw" | "edit" | "refresh"
  >();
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
            bundle: result.modBundle,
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
        const message = formatLauncherError(e, gt`Could not load the listing.`);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the local listing and status when this workspace opens.
  useEffect(load, [load]);
  const local = draft?.kind === "app" && !draft.app.repo;
  const createRepo = local && receipt?.status === "approved" && !receipt.repo;
  const isMod = draft?.kind === "mod";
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
        setDraft({
          kind: "mod",
          entry: result.modDraft,
          bundle: result.modBundle,
          destination: result.destination,
          digest: result.proposalDigest,
        });
        setReceipt(result.receipt);
        setError(result.receiptError ?? "");
        setUnconfirmed(!!result.receiptError);
        setEditing(false);
      } else setError(gt`Could not save the listing.`);
    } catch (e) {
      setError(formatLauncherError(e, gt`Could not save the listing.`));
    }
    setOperation(undefined);
  }
  async function exportZip() {
    if (busy || !workspace || draft?.kind !== "mod") return;
    setOperation("export");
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
    setOperation(undefined);
  }
  async function withdraw(button: HTMLButtonElement) {
    if (busy || draft?.kind !== "mod" || !receipt) return;
    setOperation("withdraw");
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
    setOperation(undefined);
  }
  const checkLocal = local && receipt?.status === "pending" && !receipt.repo;
  const destination = draft?.destination;
  const modPath = destination?.path ?? draft?.bundle?.path;
  const canSubmit =
    !!destination &&
    (!(publishMod || createRepo || (draft?.kind === "app" && draft.app.repo)) ||
      !!destination.repo) &&
    !editing &&
    !unconfirmed &&
    (!receipt ||
      receipt.status === "withdrawn" ||
      (isMod && receipt.status === "approved" && !receipt.repo) ||
      createRepo);
  async function submit(button: HTMLButtonElement) {
    if (!draft || !destination || preparing || busy || !canSubmit) return;
    setOperation("submit");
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
          ? { action: "modPublish", id, workspace, ...consent }
          : {
              action: local && !createRepo ? "communityDraft" : "communityPublish",
              id,
              ...consent,
            },
        button,
      );
      if (!isMod && next?.status === "approved" && !next.repo) load();
      else if (next) setReceipt(next);
    } catch (e) {
      setError(formatLauncherError(e, gt`Publication failed. Try again.`));
    }
    setOperation(undefined);
  }
  const listing = draft?.kind === "mod" ? draft.entry.listing : undefined;
  const app = draft?.kind === "app" ? draft.app : undefined;
  const state = receipt?.status;
  const editable = !!listing && !receipt?.repo && state !== "pending";

  const publishing = publishMod || createRepo;
  const repo = receipt?.repo;
  const publishedPath = receipt?.path ?? modPath;
  const showRefresh =
    !editing && (checkLocal || (isMod && state) || draft === null || (error && !createRepo));
  const refreshLabel = checkLocal ? gt`Check review status` : gt`Refresh`;
  const NoticeIcon = publishing || app?.repo ? GlobeIcon : LockKeyholeIcon;
  const notice = listing
    ? gt`Publishing makes your mod public on GitHub and lists it in Apps & Mods after basic checks.`
    : createRepo
      ? gt`Your app files and listing go public on GitHub before review. They stay public if you withdraw.`
      : app?.repo
        ? gt`Only your listing and public GitHub link go to reviewers.`
        : gt`Only reviewers receive your app files, listing and screenshots. Publishing makes them public on GitHub.`;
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
                        setEditing(false);
                        setError("");
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                    <Button type="submit" disabled={busy}>
                      {gt`Save details`}
                    </Button>
                  </div>
                </form>
              ) : draft.kind === "mod" ? (
                <>
                  <ModCard
                    detailOnly
                    name={draft.entry.listing.title}
                    appName={editors.find((entry) => entry.id === id)?.name}
                    summary={draft.entry.listing.summary}
                    icon={
                      <SharedModArtwork
                        id={"community:" + draft.digest}
                        glyph={draft.entry.listing.extras.icon}
                      />
                    }
                    fallbackGallery={
                      <ScreenshotGallery
                        name={draft.entry.listing.title}
                        images={draft.entry.listing.screenshots}
                      />
                    }
                    action={
                      editable && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => setEditing(true)}
                        >
                          {gt`Edit details`}
                        </Button>
                      )
                    }
                  />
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
                  {gt`Use this chat to refine the name, icon or screenshots.`}
                </p>
              )}
            </>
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
                    {gt`Withdraw`}
                  </Button>
                )}
              </div>
            )}
            {receipt?.reason && <p className="text-sm wrap-anywhere">{receipt.reason}</p>}

            {repo ? (
              <PublishedLink
                repo={repo}
                revision={receipt.revision}
                path={publishedPath}
                isMod={isMod}
                onExportZip={isMod && workspace ? () => void exportZip() : undefined}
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
                        disabled={preparing || busy}
                        onClick={() => void exportZip()}
                      >
                        {operation === "export" ? <Spinner /> : <DownloadIcon />}
                        {gt`Export ZIP`}
                      </Button>
                    )}
                    {canSubmit && (
                      <Button
                        size="multiline"
                        disabled={preparing || busy}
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
  isMod,
  onExportZip,
  exporting,
}: {
  repo: string;
  revision: string | undefined;
  path?: string | undefined;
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
  const [raw, setRaw] = useState(false);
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
        {entry && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <ModPatchSummary patch={entry.mod.patch} />
            <Button
              className="ms-auto"
              size="xs"
              variant="ghost-muted"
              onClick={() => setRaw(!raw)}
            >
              {raw ? gt`Changes` : gt`Package files`}
            </Button>
          </div>
        )}
      </DialogHeader>
      <DialogPanel>
        <p
          className={
            raw ? "sr-only" : "mb-2 text-xs text-muted-foreground wrap-anywhere select-text"
          }
        >
          {(draft.kind === "mod"
            ? ["mod.json", "changes.patch", "README.md"]
            : [
                ...(draft.files ?? []),
                "app.yaml",
                "icon.png",
                "listing.json",
                "tile-1.png",
                "tile-2.png",
              ]
          ).join(" · ")}
        </p>
        {draft.kind === "app" ? (
          <>
            <p className="text-sm wrap-anywhere select-text">
              {draft.app.repo ?? gt`Saved app.json and public files`} {draft.app.revision}
            </p>
            <FileContents name="app.yaml" text={draft.app.recipe} />
          </>
        ) : raw ? (
          <div className="space-y-4">
            <FileContents name="mod.json" text={manifestText} />
            <FileContents name="changes.patch" text={patchText} />
            <FileContents name="README.md" text={readmeText} />
          </div>
        ) : (
          <ModPatchReview patch={draft.entry.mod.patch} />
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
