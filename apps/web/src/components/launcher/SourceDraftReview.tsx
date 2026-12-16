import type { EnvironmentId } from "@t3tools/contracts";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { useTurnItemDetail } from "~/state/queries";
import * as Hex from "effect/encoding/Hex";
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
import { applySourceDraft } from "./applySourceDraft";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import { activeEditorChat, useLibrary } from "./library";
import { ModReopenNotice } from "./ModReopenNotice";
import { matchesRequestedEdit, type FileEdit } from "./requestedSourceEdit";
import { ModPatchReview, ModPatchSummary } from "./ModPatchReview";
import { source } from "./sourceClient";
import { scopeError, sourceRecoveryBrief, withRecoveryBrief } from "./sourceRecovery";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "~/composerDraftStore";

type RecordRef = { environmentId: EnvironmentId; edit: FileEdit };

async function readReview(id: string, workspace: string, digest: string) {
  const { patch } = await source({
    action: id === "t3" ? "review" : "editorReview",
    id,
    workspace,
  });
  if (!patch) return;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch));
  return Hex.encode(new Uint8Array(bytes)) === digest ? patch : undefined;
}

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

function SavedDraft({ id, changeId }: { id: string; changeId: string }) {
  const gt = useGT();
  const { tabs } = useLibrary();
  if (!tabs.some((tab) => tab.pendingMods?.has(changeId))) return <span>{gt("Installed")}</span>;
  return (
    <>
      <span>{gt("Saved")}</span>
      <ModReopenNotice appId={id} />
    </>
  );
}

export function SourceDraftReview({
  id,
  workspace,
  digest,
  record,
  onSaved,
}: {
  onSaved?: () => void;
  record?: RecordRef | undefined;
  id: string;
  workspace: string;
  digest: string;
}) {
  const gt = useGT();
  const [patch, setPatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changeId, setChangeId] = useState<string>();
  const [fullReview, setFullReview] = useState(false);
  const requested = useRequestedPatch(id, workspace, digest, fullReview ? undefined : record);
  const controls = useRef<HTMLDivElement>(null);
  async function review() {
    setFullReview(true);
    setBusy(true);
    setError("");
    try {
      const checked = await readReview(id, workspace, digest);
      if (!checked) setError(gt("Your edits changed. Review them again before building."));
      else setPatch(checked);
    } catch (error) {
      setError(
        unsupportedSourceChange(formatLauncherError(error, ""), gt) ??
          gt("Could not check source changes."),
      );
    }
    setBusy(false);
  }
  // Hand the failure to the same chat as a structured brief instead of a bare error.
  async function recover(failure: unknown) {
    const now = await source({ action: "sourceDraft", id, workspace }).catch(() => null);
    const brief = sourceRecoveryBrief(
      { app: id, workspace, editDigest: digest, error: scopeError(failure, workspace) },
      now ? (now.draftDigest ?? "") : null,
    );
    if (record) {
      const store = useComposerDraftStore.getState();
      const ref = scopeThreadRef(record.environmentId, record.edit.threadId);
      store.setPrompt(
        ref,
        withRecoveryBrief(store.getComposerDraft(ref)?.prompt ?? "", brief.text),
      );
    }
    setError(gt("Could not build this change. Send the prepared message to your agent to fix it."));
  }
  async function apply() {
    const reviewed = patch || requested;
    if (!reviewed || busy) return;
    const target = controls.current;
    setBusy(true);
    setPatch("");
    setError("");
    if (requested) {
      const fresh = await source({ action: "sourceDraft", id, workspace }).catch(() => null);
      // The controls unmount when the message, editor or permission context changes.
      if (!target || target !== controls.current || activeEditorChat() !== id) {
        setBusy(false);
        return;
      }
      if (!fresh || fresh.draftDigest !== digest || fresh.hasProposal || fresh.proposalStamp) {
        setFullReview(true);
        setError(
          fresh
            ? gt("Your edits changed. Review them again before building.")
            : gt("Could not check source changes."),
        );
        setBusy(false);
        return;
      }
    }
    let failure: unknown;
    const saved = await applySourceDraft(id, workspace, reviewed, undefined, (error) => {
      failure = error;
    }).finally(() => setBusy(false));
    if (!saved && failure !== undefined && record) await recover(failure);
    if (saved) onSaved?.();
    setChangeId(saved);
  }
  if (changeId) return <SavedDraft id={id} changeId={changeId} />;
  return (
    <>
      {requested && !error ? (
        <div key={record?.edit.id} ref={controls} className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void apply()}>
            {busy ? gt("Working…") : gt("Apply")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPatch(requested)}>
            {gt("View code")}
          </Button>
          <ModPatchSummary patch={requested} />
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void review()}>
          {busy ? gt("Working…") : gt("Review changes")}
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      <Dialog
        open={!!patch}
        onOpenChange={(open) => {
          if (!open) setPatch("");
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt("Review changes")}</DialogTitle>
            <DialogDescription>
              {requested ? (
                gt("Code changes")
              ) : (
                <T>This package contains runnable code. Only install mods from people you trust.</T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>{patch && <ModPatchReview patch={patch} />}</DialogPanel>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPatch("")}>
              {gt("Cancel")}
            </Button>
            <Button disabled={busy || !patch} onClick={() => void apply()}>
              {gt("Apply")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
