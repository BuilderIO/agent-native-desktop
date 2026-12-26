import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";
import { Button } from "../ui/button";
import { ModCode } from "./T3ModCard";
import {
  acquireForMod,
  editors,
  syncInstalledSourceApp,
  isAppInstalled,
  editionTabs,
} from "./library";
import { startModInstall } from "./modInstall";
import { source, type GitHubModPreview, type PublishedMod, type SourceMod } from "./sourceClient";

type Review = {
  key: string;
  patch: string;
  built: boolean;
  decide: (approved: boolean) => void;
};
const reviews = new Set<Review>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function confirm(thread: ScopedThreadRef, patch: string, built: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<boolean>((resolve) => {
    const cancel = () => decide(false);
    function decide(approved: boolean) {
      if (!reviews.delete(review)) return;
      signal.removeEventListener("abort", cancel);
      resolve(approved);
      for (const listener of listeners) listener();
    }
    const review = { key: scopedThreadKey(thread), patch, built, decide };
    reviews.add(review);
    signal.addEventListener("abort", cancel, { once: true });
    for (const listener of listeners) listener();
  });
}

export function ModInstallReview({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const review = useSyncExternalStore(subscribe, () =>
    [...reviews].find((item) => item.key === scopedThreadKey(thread)),
  );
  if (!review) return null;
  return (
    <div className="max-h-64 space-y-2 overflow-auto border-b border-border px-4 py-2 text-sm">
      <ModCode patch={review.patch} />
      {!review.built && (
        <p>{gt`Preview builds and runs this code locally. Only build changes you trust.`}</p>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => review.decide(true)}>
          {review.built ? gt`Keep` : gt`Build preview`}
        </Button>
        <Button size="sm" variant="outline" onClick={() => review.decide(false)}>
          {gt`Cancel`}
        </Button>
      </div>
    </div>
  );
}

// Neither the model nor a directory refresh can substitute another patch for
// the one selected in the Store. Keep both human decisions in this same chat.
export async function installImportedMod(
  entry: PublishedMod | GitHubModPreview | { mod: SourceMod; title: string; digest: string },
  router: AnyRouter,
  link?: string,
) {
  const { mod, digest } = entry;
  const id = mod.app;
  const name = "listing" in entry ? entry.listing.title : entry.title;
  const session = startModInstall(id, "import:" + digest, name, router);
  const { signal } = session;
  let outcome: Parameters<typeof session.finish>[0] = "unverified";
  try {
    const reply = await session.claimed;
    if (!reply || signal.aborted) return;
    const thread = await session.thread;
    if (!thread || signal.aborted) return;
    const app = editors.find((candidate) => candidate.id === id);
    if (!app || !(await acquireForMod(app, signal, { authorized: true })) || signal.aborted) return;
    const t3 = id === "t3";
    const staged = await source(
      t3
        ? !("listing" in entry)
          ? { action: "apply", mod }
          : { action: "apply", reviewedDigest: digest }
        : link
          ? { action: "editorStageUrl", id, modUrl: link, reviewedDigest: digest }
          : { action: "editorStageCommunity", id, reviewedDigest: digest },
    );
    if (staged.setupIssue === "cancelled") {
      outcome = "cancelled";
      return;
    }
    if (t3 && staged.item?.patch === mod.patch && staged.installedPatches?.includes(mod.patch)) {
      outcome = "installed";
      reply("ok", "This exact mod is already installed.");
      return;
    }
    const patch = staged.patch;
    if (!patch || staged.setupIssue || signal.aborted) return;
    reply(
      "ok",
      "The changes are staged for human code review in this chat. Do not build, save, or report an installation.",
    );
    if (!(await confirm(thread, patch, false, signal))) {
      outcome = "cancelled";
      return;
    }
    signal.throwIfAborted();
    const built = await source(
      t3
        ? { action: "preview", reviewedPatch: patch }
        : { action: "editorPreview", id, reviewedPatch: patch },
    );
    if (!built.previewing || built.setupIssue || signal.aborted) return;
    if (!(await confirm(thread, patch, true, signal))) {
      outcome = "cancelled";
      return;
    }
    const live = await source(t3 ? { action: "review" } : { action: "editorReview", id });
    if (live.patch !== patch || signal.aborted) return;
    const kept = await source(t3 ? { action: "save" } : { action: "editorSave", id });
    if (kept.saved && !kept.previewing && !kept.setupIssue) {
      if (!t3) await syncInstalledSourceApp(id);
      if (!isAppInstalled(id)) return;
      outcome = kept.reopenRequired || (!t3 && editionTabs(id).length) ? "reload" : "installed";
      window.dispatchEvent(new Event("launcher-mods-changed"));
    }
  } catch {
    // A replaced draft or failed build is not a receipt. The session owns the outcome.
  } finally {
    session.finish(signal.aborted ? "cancelled" : outcome);
  }
}
