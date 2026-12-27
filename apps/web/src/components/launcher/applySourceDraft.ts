import * as Hex from "effect/encoding/Hex";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { recordStarPromptFriction } from "~/lib/starPromptFriction";
import { noteModChanges } from "./library";
import { type ChatSave, source } from "./sourceClient";
import { noteSourceSuccess } from "./sourceRecovery";
import { readSourceDigest, recordTurnSaveReceipt } from "./sourceTurn";

// The desktop refuses a save whose checkout changed while it built, and keeps the newer change.
const rejectedSave = (detail: string) => detail.includes("The draft changed during the build.");

// owner is the chat message whose turn made these edits. Only it is credited with the save.
export async function applySourceDraft(
  id: string,
  workspace: string,
  reviewedPatch: string,
  digest: string,
  owner?: string,
  request = source,
  onFailure?: (error: unknown) => void,
) {
  const saved = await saveSourceDraft(
    id,
    workspace,
    reviewedPatch,
    digest,
    owner,
    undefined,
    request,
    onFailure,
  );
  return "changeId" in saved ? saved.changeId : undefined;
}

async function saveSourceDraft(
  id: string,
  workspace: string,
  reviewedPatch: string,
  digest: string,
  owner?: string,
  chatSave?: ChatSave,
  request = source,
  onFailure?: (error: unknown) => void,
  background = false,
): Promise<{ changeId: string } | { rejected: boolean; detail: string }> {
  try {
    const reply = await request({
      action: id === "t3" ? "applyDraft" : "editorApplyDraft",
      id,
      workspace,
      reviewedPatch,
      ...(chatSave && { chatSave }),
      ...(background && { background: true }),
      ...(owner && { ownerMessageId: owner }),
    });
    if (!reply.applied) throw new Error("The change was not applied.");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const rejected = rejectedSave(detail);
    // A lost race kept the newer change: it is no build failure to recover from.
    if (rejected) recordTurnSaveReceipt(owner, { status: "rejected", digest });
    else onFailure?.(error);
    recordStarPromptFriction();
    if (rejected || !owner)
      toastManager.add({
        type: "error",
        title: rejected
          ? m(msg("Your newer changes were kept."))
          : m(msg("Couldn’t apply the changes. Try again.")),
      });
    return { rejected, detail };
  }

  // Preserve live documents and conversations. The existing reopen notice names affected tabs.
  const changeId = randomUUID();
  recordTurnSaveReceipt(owner, { status: "saved", changeId, owner, digest });
  if (background) return { changeId };
  noteSourceSuccess(id, workspace, changeId);
  noteModChanges([{ appId: id, id: changeId }]);
  window.dispatchEvent(new Event("launcher-source-updated"));
  return { changeId };
}

// The patch must still hash to the digest that was checked.
export async function readReview(
  id: string,
  workspace: string,
  digest: string,
  background = false,
  owner?: string,
) {
  const { patch } = await source({
    action: id === "t3" ? "review" : "editorReview",
    id,
    workspace,
    ...(background && owner && { background: true, ownerMessageId: owner }),
  });
  if (!patch) return;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch));
  return Hex.encode(new Uint8Array(bytes)) === digest ? patch : undefined;
}

export type SourceBuild =
  // owner is the turn whose build saved. A caller that joined another turn's build is not it.
  | { applied: true; changeId: string; owner: string | undefined }
  | { applied: false; reason: "clean" | "changed" | "rejected" | "stale" }
  // detail is the build's error, for the agent to fix.
  | { applied: false; reason: "failed"; detail?: string };

type Running = { digest: Promise<string | null | undefined>; run: Promise<SourceBuild> };
const building = new Map<string, Running>();

// Builds and saves the checkout's current edits, one build per checkout at a time. A caller joins
// a running build only when it saves the same digest; otherwise it waits and builds again.
export async function buildSourceEdits(
  id: string,
  workspace: string,
  expected: string | undefined,
  owner: string | undefined,
  chatSave: ChatSave | undefined,
  stillCurrent: () => boolean,
  background = false,
): Promise<SourceBuild> {
  const key = JSON.stringify([id, workspace]);
  for (let running = building.get(key); running; running = building.get(key)) {
    const want = expected ?? (await readSourceDigest(id, workspace))?.digest;
    if (want && (await running.digest) === want) return running.run;
    await running.run.catch(() => undefined);
  }
  const digest = readSourceDigest(id, workspace).then((result) => result?.digest);
  const run = (async (): Promise<SourceBuild> => {
    const current = await digest;
    if (!stillCurrent()) return { applied: false, reason: "stale" };
    if (current === "") return { applied: false, reason: "clean" };
    if (!current) return { applied: false, reason: "failed" };
    if (expected !== undefined && current !== expected)
      return { applied: false, reason: "changed" };
    const patch = await readReview(id, workspace, current, background, owner).catch(
      () => undefined,
    );
    if (!stillCurrent()) return { applied: false, reason: "stale" };
    if (!patch) return { applied: false, reason: "changed" };
    const saved = await saveSourceDraft(
      id,
      workspace,
      patch,
      current,
      owner,
      chatSave,
      source,
      undefined,
      background,
    );
    if ("changeId" in saved) {
      const result: SourceBuild = { applied: true, changeId: saved.changeId, owner };
      return result;
    }
    if (saved.rejected) {
      return { applied: false, reason: "rejected" };
    }
    recordTurnSaveReceipt(owner, {
      status: "refused",
      reason: "failed",
      detail: saved.detail,
      digest: current,
    });
    return { applied: false, reason: "failed", detail: saved.detail };
  })().finally(() => building.delete(key));
  building.set(key, { digest, run });
  recordTurnSaveReceipt(owner, { status: "building", promise: run });
  void run.then((result) => {
    if (!result.applied && result.reason !== "failed" && result.reason !== "rejected")
      recordTurnSaveReceipt(owner, { status: "refused", reason: result.reason });
  });
  return run;
}
