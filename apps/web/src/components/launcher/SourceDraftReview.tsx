import * as Hex from "effect/encoding/Hex";
import { T, useGT } from "gt-react";
import { useState } from "react";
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
import { ModPatchReview } from "./ModPatchReview";
import { source } from "./sourceClient";

export function SourceDraftReview({
  id,
  workspace,
  digest,
}: {
  id: string;
  workspace: string;
  digest: string;
}) {
  const gt = useGT();
  const [patch, setPatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(false);
  async function review() {
    setBusy(true);
    setError("");
    try {
      const reply = await source({
        action: id === "t3" ? "review" : "editorReview",
        id,
        workspace,
      });
      if (
        !reply.patch ||
        Hex.encode(
          new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(reply.patch)),
          ),
        ) !== digest
      ) {
        setError(gt("Your edits changed. Review them again before building."));
      } else {
        setPatch(reply.patch);
      }
    } catch (error) {
      setError(
        unsupportedSourceChange(formatLauncherError(error, ""), gt) ??
          gt("Could not check source changes."),
      );
    }
    setBusy(false);
  }
  async function apply() {
    setBusy(true);
    setPatch("");
    const saved = await applySourceDraft(id, workspace, patch).finally(() => setBusy(false));
    setApplied(saved);
  }
  if (applied) return <span>{gt("Installed")}</span>;
  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void review()}>
        {busy ? gt("Working…") : gt("Review changes")}
      </Button>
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
              <T>This package contains runnable code. Only install mods from people you trust.</T>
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
