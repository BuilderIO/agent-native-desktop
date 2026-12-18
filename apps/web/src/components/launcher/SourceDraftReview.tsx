import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { useTurnItemDetail } from "~/state/queries";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { applySourceDraft, readReview } from "./applySourceDraft";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import {
  activeEditorChat,
  useLibrary,
  editors,
  setAppPaneHidden,
  toggleEditorChat,
} from "./library";
import { ModReopenNotice } from "./ModReopenNotice";
import { matchesRequestedEdit, type FileEdit } from "./requestedSourceEdit";
import { ModPatchDisclosure, ModPatchSummary } from "./ModPatchReview";
import { source } from "./sourceClient";
import { scopeError, sourceRecoveryBrief } from "./sourceRecovery";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { PublishMod } from "./PublishMod";
import { reviewModFix } from "./modAppChat";

type RecordRef = { environmentId: EnvironmentId; edit: FileEdit };

// Successful file edits omit their diff on the timeline. Fetch detail only for an
// eligible turn, and keep regular review available if either source is incomplete.
function useRequestedPatch(id: string, workspace: string, digest: string, record?: RecordRef) {
  const edit = record?.edit;
  const detail = useTurnItemDetail(
    record
      ? {
          environmentId: record.environmentId,
          threadId: record.edit.threadId,
          itemId: record.edit.id,
          revision: turnItemDetailRevision(record.edit),
        }
      : null,
  );
  const item = detail.isSuccess ? detail.data?.item : undefined;
  const [checked, setChecked] = useState<{
    item: FileEdit;
    patch: string;
    digest: string;
    workspace: string;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Match the managed diff to this completed tool call before offering a local Apply.
  useEffect(() => {
    if (
      !edit ||
      item?.type !== "file_change" ||
      !item.diffStr ||
      item.status !== "completed" ||
      item.id !== edit.id ||
      item.runId !== edit.runId ||
      item.threadId !== edit.threadId ||
      item.providerTurnId !== edit.providerTurnId ||
      item.providerThreadId !== edit.providerThreadId ||
      item.fileName !== edit.fileName
    )
      return;
    let current = true;
    void readReview(id, workspace, digest).then(
      (patch) => {
        if (current && patch && matchesRequestedEdit(item, workspace, patch))
          setChecked({ item, patch, digest, workspace });
      },
      () => {
        /* A failed lookup leaves full review in place. */
      },
    );
    return () => {
      current = false;
    };
  }, [id, workspace, digest, edit, item]);
  return edit &&
    checked &&
    checked.item === item &&
    checked.digest === digest &&
    checked.workspace === workspace
    ? checked.patch
    : undefined;
}

export function modAppName(id: string) {
  return editors.find((app) => app.id === id)?.name ?? id;
}

export function SavedDraft({
  id,
  changeId,
  workspace,
  digest,
}: {
  id: string;
  changeId?: string | undefined;
  workspace: string;
  digest?: string | undefined;
}) {
  return (
    <>
      <SavedAction id={id} changeId={changeId} />
      {digest && (
        <PublishMod entry="mod_draft_review" id={id} workspace={workspace} digest={digest} />
      )}
    </>
  );
}

function SavedAction({ id, changeId }: { id: string; changeId?: string | undefined }) {
  const gt = useGT();
  const { tabs, appPaneHidden } = useLibrary();
  const tab = tabs.find((tab) => tab.app.id === id);
  if (!tab) return <span>{changeId ? gt("Installed") : gt("Saved")}</span>;
  if (changeId ? tab.pendingMods?.has(changeId) : tab.pendingMods?.size)
    return <ModReopenNotice appId={id} fromChat />;
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => (appPaneHidden ? setAppPaneHidden(false) : toggleEditorChat())}
    >
      {gt("Open {name}", { name: tab.app.name })}
    </Button>
  );
}

type FixProps = {
  id: string;
  thread?: ScopedThreadRef | undefined;
  failure?: { workspace: string; digest: string; detail: unknown } | undefined;
};

export function FixRequest({ id, thread, failure }: FixProps) {
  const gt = useGT();
  const name = modAppName(id);
  async function review(ref: ScopedThreadRef) {
    const prompt = gt("Fix the last change to {name} and check that it works.", { name });
    if (!failure) return reviewModFix(id, ref, prompt);
    const { workspace, digest, detail } = failure;
    const now = await source({ action: "sourceDraft", id, workspace }).catch(() => null);
    reviewModFix(
      id,
      ref,
      prompt,
      () =>
        sourceRecoveryBrief(
          { app: id, workspace, editDigest: digest, error: scopeError(detail, workspace) },
          now?.draftDigest ?? null,
        ).text,
    );
  }
  return (
    <>
      <span className={thread ? "sr-only" : undefined}>
        {gt("Couldn’t update {name}", { name })}
      </span>
      {thread && (
        <Button
          size="sm"
          variant="outline"
          title={gt("Couldn’t update {name}", { name })}
          onClick={() => void review(thread)}
        >
          {gt("Review fix request")}
        </Button>
      )}
    </>
  );
}

export function SourceDraftReview({
  id,
  workspace,
  digest,
  record,
  owner,
  onSaved,
  thread,
  request,
  summary,
}: {
  thread?: ScopedThreadRef | undefined;
  onSaved?: () => void;
  // The chat message whose turn made these edits, credited when they save.
  owner?: string | undefined;
  record?: RecordRef | undefined;
  request?: string | undefined;
  summary?: string | undefined;
  id: string;
  workspace: string;
  digest: string;
}) {
  const gt = useGT();
  const [patch, setPatch] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState<"review" | "apply">();
  const [error, setError] = useState("");
  const [changeId, setChangeId] = useState<string>();
  const [failure, setFailure] = useState<FixProps["failure"]>();
  const [fullReview, setFullReview] = useState(false);
  const requested = useRequestedPatch(id, workspace, digest, fullReview ? undefined : record);
  const controls = useRef<HTMLDivElement>(null);
  const appName = modAppName(id);
  async function review() {
    setFullReview(true);
    setBusy("review");
    setError("");
    try {
      const checked = await readReview(id, workspace, digest);
      if (!checked) setError(gt("Your edits changed. Review them again before applying."));
      else {
        setShowCode(false);
        setPatch(checked);
      }
    } catch (error) {
      setError(
        unsupportedSourceChange(formatLauncherError(error, ""), gt) ??
          gt("Couldn’t check changes to {name}.", { name: appName }),
      );
    }
    setBusy(undefined);
  }
  async function apply() {
    const reviewed = patch || requested;
    if (!reviewed || busy) return;
    const target = controls.current;
    setBusy("apply");
    setPatch("");
    setShowCode(false);
    setError("");
    if (requested) {
      const fresh = await source({ action: "sourceDraft", id, workspace }).catch(() => null);
      // The controls unmount when the message, editor or permission context changes.
      if (!target || target !== controls.current || activeEditorChat() !== id) {
        setBusy(undefined);
        return;
      }
      if (!fresh || fresh.draftDigest !== digest || fresh.hasProposal || fresh.proposalStamp) {
        setFullReview(true);
        setError(
          fresh
            ? gt("Your edits changed. Review them again before applying.")
            : gt("Couldn’t check changes to {name}.", { name: appName }),
        );
        setBusy(undefined);
        return;
      }
    }
    let detail: unknown;
    const saved = await applySourceDraft(
      id,
      workspace,
      reviewed,
      digest,
      owner,
      undefined,
      (error) => {
        detail = error;
      },
    );
    if (!saved && detail !== undefined) setFailure({ workspace, digest, detail });
    setBusy(undefined);
    if (saved) onSaved?.();
    setChangeId(saved);
  }
  if (failure)
    return (
      <FixRequest
        id={id}
        thread={thread ?? (record && scopeThreadRef(record.environmentId, record.edit.threadId))}
        failure={failure}
      />
    );
  if (busy === "apply" && !requested)
    return <span>{gt("Applying to {name}…", { name: appName })}</span>;
  if (changeId)
    return <SavedDraft id={id} workspace={workspace} digest={digest} changeId={changeId} />;
  return (
    <>
      {requested && !error ? (
        <div key={record?.edit.id} ref={controls} className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!!busy} onClick={() => void apply()}>
            {busy ? gt("Working…") : gt("Apply")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy}
            onClick={() => {
              setShowCode(true);
              setPatch(requested);
            }}
          >
            {gt("View code")}
          </Button>
          <ModPatchSummary patch={requested} />
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void review()}>
          {busy ? gt("Working…") : gt("Review changes")}
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      <Dialog
        open={!!patch}
        onOpenChange={(open) => {
          if (!open) {
            setPatch("");
            setShowCode(false);
          }
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt("Apply changes to {name}?", { name: appName })}</DialogTitle>
            <DialogDescription>
              {request || summary
                ? gt("Proposed behavior is described as requested and not independently verified.")
                : gt("Review the requested change before applying it to {name}.", {
                    name: appName,
                  })}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              {request && (
                <div className="rounded-lg bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
                  <span className="font-medium text-muted-foreground">{gt("Requested:")} </span>
                  {request}
                </div>
              )}
              {summary && (
                <p className="text-sm leading-relaxed text-foreground">
                  <span className="font-medium text-muted-foreground">
                    {gt("Proposed change (as requested):")}{" "}
                  </span>
                  {summary}
                </p>
              )}
              {patch && (
                <ModPatchDisclosure
                  patch={patch}
                  open={showCode}
                  onOpenChange={setShowCode}
                  trustWarning={
                    !requested ? (
                      <T>
                        This package contains runnable code. Only install mods from people you
                        trust.
                      </T>
                    ) : undefined
                  }
                />
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setPatch("");
                setShowCode(false);
              }}
            >
              {gt("Cancel")}
            </Button>
            <Button disabled={!!busy || !patch} onClick={() => void apply()}>
              {gt("Apply")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
