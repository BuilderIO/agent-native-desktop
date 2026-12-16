import * as Hex from "effect/encoding/Hex";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { noteModChanges } from "./library";
import { source } from "./sourceClient";
import { noteSourceSaved, readSourceDigest } from "./sourceTurn";

export async function applySourceDraft(
  id: string,
  workspace: string,
  reviewedPatch: string,
  request = source,
) {
  try {
    const reply = await request({
      action: id === "t3" ? "applyDraft" : "editorApplyDraft",
      id,
      workspace,
      reviewedPatch,
    });
    if (!reply.applied) throw new Error("The change was not applied.");
  } catch {
    toastManager.add({
      type: "error",
      title: m(
        msg("Could not build this preview. Check your changes with your agent and try again."),
      ),
    });
    return;
  }
  noteSourceSaved(id, workspace);
  // Preserve live documents and conversations. The existing reopen notice names affected tabs.
  const changeId = randomUUID();
  noteModChanges([{ appId: id, id: changeId }]);
  window.dispatchEvent(new Event("launcher-source-updated"));
  toastManager.add({ type: "success", title: m(msg("Saved")) });
  return changeId;
}

// The patch must still hash to the digest that was checked.
export async function readReview(id: string, workspace: string, digest: string) {
  const { patch } = await source({
    action: id === "t3" ? "review" : "editorReview",
    id,
    workspace,
  });
  if (!patch) return;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch));
  return Hex.encode(new Uint8Array(bytes)) === digest ? patch : undefined;
}

export type SourceBuild =
  | { applied: true; changeId: string }
  | { applied: false; reason: "clean" | "changed" | "failed" };

const building = new Map<string, Promise<SourceBuild>>();

// Whether a build of this checkout is still running.
export function sourceBuildRunning(id: string, workspace: string) {
  return building.has(JSON.stringify([id, workspace]));
}

// Builds and saves the checkout's current edits. One build per checkout at a time.
export function buildSourceEdits(id: string, workspace: string, expected?: string) {
  const key = JSON.stringify([id, workspace]);
  const running = building.get(key);
  if (running) return running;
  const run = (async (): Promise<SourceBuild> => {
    const digest = (await readSourceDigest(id, workspace))?.digest;
    if (digest === "") return { applied: false, reason: "clean" };
    if (!digest) return { applied: false, reason: "failed" };
    if (expected !== undefined && digest !== expected) return { applied: false, reason: "changed" };
    const patch = await readReview(id, workspace, digest).catch(() => undefined);
    if (!patch) return { applied: false, reason: "changed" };
    const changeId = await applySourceDraft(id, workspace, patch);
    return changeId ? { applied: true, changeId } : { applied: false, reason: "failed" };
  })().finally(() => building.delete(key));
  building.set(key, run);
  return run;
}
