import { reloadApp } from "./appRestarts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { msg, useGT } from "gt-react";
import { useSyncExternalStore } from "react";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { trackDesktopEvent } from "../../lib/analytics";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { ModCode } from "./T3ModCard";
import { ReportListing } from "./ReportListing";
import {
  askChecker,
  giveCheckConsent,
  hasCheckConsent,
  modChecker,
  parseFit,
  parseVerdict,
  type Checker,
  type ModVerdict,
} from "./communityCheck";
import {
  acquireForMod,
  editors,
  syncInstalledSourceApp,
  isAppInstalled,
  editionTabs,
  noteModChanges,
} from "./library";
import { cancelledTrial } from "./localModRefresh";
import { formatLauncherError } from "./launcherError";
import { startModInstall } from "./modInstall";
import { source, type GitHubModPreview, type PublishedMod, type SourceMod } from "./sourceClient";

/** What the person is told about a stranger's change before it builds or runs. */
type Community = {
  app: string;
  author?: string | undefined;
  powerful: boolean;
  report?: { repo: string; revision: string; receiptId?: string } | undefined;
  warnings: readonly string[];
  hosts: readonly string[];
  files: readonly string[];
  checker?: Checker | undefined;
  /** "consent": nothing has been sent. "unchecked": the check did not finish. */
  ai: "consent" | "checking" | "unchecked" | "unavailable" | ModVerdict;
  runCheck: () => void;
};
type Review = {
  thread: ScopedThreadRef;
  digest?: string | undefined;
  patch: string;
  built: boolean;
  community?: Community | undefined;
  problem?: string | undefined;
  retryApp?: string;
  decide: (approved: boolean) => void;
};
const reviews = new Map<string, Review>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
function changed() {
  for (const listener of listeners) listener();
}

export function useModReviewThread(digest: string) {
  return useSyncExternalStore(subscribe, () => {
    for (const review of reviews.values()) if (review.digest === digest) return review.thread;
    return undefined;
  });
}

function confirm(
  thread: ScopedThreadRef,
  review: Pick<Review, "patch" | "built" | "community" | "problem" | "retryApp">,
  signal: AbortSignal,
  digest?: string,
) {
  signal.throwIfAborted();
  const key = scopedThreadKey(thread);
  return new Promise<Review | undefined>((resolve, reject) => {
    // A trial can stay open after the person switches apps or leaves the chat.
    // Only a confirmed withdrawal ends it. Keep still performs its own live check.
    let checking = false;
    let timer: number | undefined;
    const app = review.built && review.community?.app;
    const checkTrial = () => {
      if (!app || checking) return;
      checking = true;
      void source({ action: "modTrialBlocked", id: app }).then(
        (result) => {
          checking = false;
          if (result.blocked)
            decide(false, new Error("This mod was blocked and can’t be installed."));
        },
        () => {
          checking = false;
        },
      );
    };
    const cancel = () => decide(false);
    function decide(approved: boolean, refusal?: Error) {
      const current = reviews.get(key);
      if (current?.decide !== decide) return;
      reviews.delete(key);
      signal.removeEventListener("abort", cancel);
      if (timer !== undefined) {
        window.clearInterval(timer);
        window.removeEventListener("focus", checkTrial);
      }
      if (refusal) reject(refusal);
      else resolve(approved ? current : undefined);
      changed();
    }
    reviews.get(key)?.decide(false);
    const { community } = review;
    reviews.set(key, { ...review, thread, digest, decide });
    signal.addEventListener("abort", cancel, { once: true });
    if (app) {
      timer = window.setInterval(checkTrial, 30000);
      window.addEventListener("focus", checkTrial);
    }
    changed();
    if (!review.built && community && alreadyAllowed(community)) community.runCheck();
  });
}
const alreadyAllowed = ({ ai, checker, app }: Community) =>
  ai === "consent" && !!checker && hasCheckConsent(checker, app);

/** Runs the separate AI check for the card that shows this exact patch. */
async function runCheck(key: string, signal: AbortSignal) {
  const review = reviews.get(key);
  const community = review?.community;
  if (!review || !community?.checker || community.ai === "checking") return;
  const set = (ai: Community["ai"]) => {
    const current = reviews.get(key);
    if (current?.decide !== review.decide || !current.community) return;
    reviews.set(key, { ...current, community: { ...current.community, ai } });
    changed();
  };
  giveCheckConsent(community.checker, community.app);
  set("checking");
  try {
    const text = await askChecker(community.checker, "mod-check", review.patch, signal);
    set(parseVerdict(text) ?? "unchecked");
  } catch {
    set("unchecked");
  }
}

function Checks({ community }: { community: Community }) {
  const gt = useGT();
  const { ai, checker } = community;
  const name = checker?.name ?? "";
  if (ai === "unavailable" && !community.warnings.length && !community.hosts.length) return null;
  return (
    <div className="space-y-1 rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs">
      {community.warnings.length > 0 && <p>{gt`Basic checks found things to know:`}</p>}
      {community.warnings.map((warning) => (
        <p key={warning} className="text-warning-foreground wrap-anywhere">
          {warning}
        </p>
      ))}
      {community.hosts.length > 0 && (
        <p className="wrap-anywhere">{gt`Connects to ${{ hosts: community.hosts.join(", ") }}`}</p>
      )}
      {typeof ai === "object" ? (
        <div role="status" className={ai.verdict === "block" ? "text-destructive" : undefined}>
          <p className="wrap-anywhere">
            {ai.verdict === "block"
              ? gt`${{ name }} found a serious problem: ${{ summary: ai.summary }}`
              : ai.verdict === "ok" && ai.concerns.length === 0
                ? gt`AI found no obvious security issues in the code.`
                : gt`${{ name }} checked it: ${{ summary: ai.summary }}`}
          </p>
          {ai.concerns.map((concern) => (
            <p key={concern} className="wrap-anywhere">
              {concern}
            </p>
          ))}
        </div>
      ) : ai === "checking" ? (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Spinner size="xs" aria-hidden />
          {gt`${{ name }} is checking the code…`}
        </p>
      ) : ai === "unavailable" ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="min-w-0 flex-1 text-muted-foreground">
            {ai === "unchecked"
              ? gt`Unchecked. ${{ name }} did not finish the check.`
              : gt`${{ name }} can check this. Your app’s code changes are sent to your ${{ name }} account and count toward its usage.`}
          </p>
          <Button size="xs" variant="outline" onClick={community.runCheck}>
            {ai === "unchecked" ? gt`Try again` : gt`Check with ${{ name }}`}
          </Button>
        </div>
      )}
    </div>
  );
}

export function ModInstallReview({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const review = useSyncExternalStore(subscribe, () => reviews.get(scopedThreadKey(thread)));
  if (!review) return null;
  const { community, built, problem } = review;
  const blocked = typeof community?.ai === "object" && community.ai.verdict === "block";
  return (
    <div className="max-h-80 space-y-2 overflow-auto border-b border-border px-4 py-2 text-sm">
      {review.retryApp ? (
        <p role="alert">{gt`Save your work, then close and reopen ${{ app: review.retryApp }} to apply mod changes.`}</p>
      ) : problem ? (
        <p role="alert" className="text-destructive wrap-anywhere">
          {problem}
        </p>
      ) : (
        <>
          {community && !built && (
            <>
              <p>
                {community.powerful
                  ? gt`This code can use the app’s access to your chats, files and agent tools.`
                  : gt`This code runs inside the app on your Mac.`}{" "}
                {community.author
                  ? gt`Only continue if you trust ${{ author: community.author }}.`
                  : gt`Only continue if you trust its author.`}
              </p>
              <Checks community={community} />
            </>
          )}
          {community && built && (
            <>
              <p>{gt`Try the change in the app, then keep or cancel it.`}</p>
              {typeof community.ai === "object" && <Checks community={community} />}
            </>
          )}
          <ModCode patch={review.patch} />
          {!community && !built && (
            <p>{gt`Preview builds and runs this code locally. Only build changes you trust.`}</p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!problem && !blocked && (
          <Button
            size="sm"
            disabled={community?.ai === "checking"}
            onClick={() => review.decide(true)}
          >
            {review.retryApp
              ? gt`Try again`
              : built
                ? gt`Keep`
                : !community
                  ? gt`Build preview`
                  : gt`Try in app`}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => review.decide(false)}>
          {problem ? gt`Close` : gt`Cancel`}
        </Button>
        {community?.report && <ReportListing {...community.report} />}
      </div>
    </div>
  );
}

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : "").replace(
    /^Error invoking remote method '.*?': (?:Error: )?/,
    "",
  );

type Stage = Parameters<typeof source>[0];

/**
 * A community change is tried as it is first, whatever version it was made for. If Git cannot
 * apply it - another version, or edits already in the app that it overlaps - a model with no
 * tools, network or credentials rewrites it from the mod and the files it edits, and nothing else.
 * The conflict shapes are the transaction's own: a failed Git process alone is not a conflict.
 */
const applyConflict = (error: unknown) =>
  /does not apply|patch failed|applied patch .* with conflicts|^U .+|already exists in (?:the )?index|does not exist in (?:the )?index|does not match index|conflicts with the other changes/im.test(
    reason(error),
  );

async function stageFitted(
  stage: Stage,
  mod: SourceMod,
  signal: AbortSignal,
): ReturnType<typeof source> {
  try {
    return await source(stage);
  } catch (error) {
    if (!applyConflict(error)) throw error;
    const checker = modChecker();
    if (!checker)
      throw new Error(
        m(msg`This mod conflicts with your copy. Connect Claude to help resolve the conflict.`),
        { cause: error },
      );
    const { name } = checker;
    const { fitSource } = await source({ ...stage, action: "modFitSource", id: mod.app });
    if (!fitSource) throw error;
    // These files can hold the person's own edits, so each adaptation asks, naming them.
    const files = fitSource.files.map((file) => file.path).join("\n");
    const agreed = await requestConfirmDialog(
      m(
        msg`This mod conflicts with your copy. ${{ name }} can adapt it. The mod and your current copy of these files are sent to your ${{ name }} account:\n${{ files }}`,
      ),
      { confirmLabel: m(msg`Send and adapt`) },
    );
    if (!agreed) throw error;
    signal.throwIfAborted();
    const fitPatch = parseFit(
      await askChecker(checker, "mod-fit", JSON.stringify(fitSource), signal),
    );
    if (!fitPatch) throw error;
    signal.throwIfAborted();
    return source({ ...stage, fit: true, fitPatch });
  }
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
  let reply: Awaited<typeof session.claimed>;
  let trial: string | undefined;
  let refusal: string | undefined;
  let displayed = false;
  let builtTrial = false;
  const t3 = id === "t3";
  const refresh = async (current: () => boolean) => {
    const tabs = editionTabs(id);
    // Copy tabs share the underlying app. Never reload one document behind another.
    if (tabs.some((tab) => tab.app.id.startsWith("photo-copy-"))) return false;
    for (const tab of tabs) {
      const result = await reloadApp(tab.app.id, current);
      if (result !== "blocked" && result !== "declined") displayed = true;
      if (result !== "reopened") return false;
    }
    return true;
  };
  try {
    reply = await session.claimed;
    if (!reply || signal.aborted) return;
    const thread = await session.thread;
    if (!thread || signal.aborted) return;
    const app = editors.find((candidate) => candidate.id === id);
    if (!app || !(await acquireForMod(app, signal, { authorized: true })) || signal.aborted) return;

    // Listed and linked mods are a stranger's code. Team and built-in mods carry no listing or source.
    const listed = "listing" in entry ? entry : undefined;
    const linked = "source" in entry ? entry : undefined;
    const community = !!(listed || linked);
    const pin = t3 ? t3Guest.revision : editorSourceById(id)?.revision;
    const fit = community && pin !== mod.base;
    const stage: Stage = linked
      ? {
          action: t3 ? "apply" : "editorStageUrl",
          id,
          modUrl: link ?? linked.source.url,
          reviewedDigest: digest,
        }
      : listed
        ? { action: t3 ? "apply" : "editorStageCommunity", id, reviewedDigest: digest }
        : t3
          ? { action: "apply", mod }
          : { action: "editorStageCommunity", id, reviewedDigest: digest };
    // Every community mod is tried plain first, so a clean same-version stage asks for no
    // adaptation consent. Only a genuine apply conflict reaches the fit path in stageFitted.
    const staged = community
      ? await stageFitted(fit ? { ...stage, fit } : stage, mod, signal)
      : await source(stage);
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
    // stageImported starts from a clean saved tree. The host compares the full
    // patch atomically on discard so subsequent edits cannot be overwritten.
    if (community && patch && !staged.setupIssue) trial = patch;
    if (!patch || staged.setupIssue || signal.aborted) return;
    reply(
      "ok",
      "The changes are staged for human code review in this chat. Do not build, save, or report an installation.",
    );
    let details: Community | undefined;
    if (community) {
      const { safety } = await source({ action: "modCheck", id, reviewedPatch: patch });
      if (!safety) return;
      const checker = modChecker();
      const key = scopedThreadKey(thread);
      const repo = listed?.repo;
      details = {
        app: id,
        // Linked and ZIP manifests can claim any author. Only credit a directory-bound repository.
        author: repo?.split("/")[0],
        powerful: t3 || !!editorSourceById(id),
        ...(listed && {
          report: {
            repo: listed.repo,
            revision: listed.revision,
            ...(listed.id && { receiptId: listed.id }),
          },
        }),
        ...safety,
        checker,
        ai: checker ? "consent" : "unavailable",
        runCheck: () => void runCheck(key, signal),
      };
    }
    const approved = await confirm(
      thread,
      { patch, built: false, community: details },
      signal,
      digest,
    );
    if (!approved) {
      outcome = "cancelled";
      return;
    }
    signal.throwIfAborted();
    const built = await source(
      t3
        ? { action: "preview", reviewedPatch: patch }
        : { action: "editorPreview", id, reviewedPatch: patch },
    );
    builtTrial = !!built.previewing && !t3;
    if (!built.previewing || built.setupIssue || signal.aborted) return;
    if (trial && !t3) {
      while (!(await refresh(() => !signal.aborted))) {
        signal.throwIfAborted();
        const retry = await confirm(
          thread,
          { patch, built: true, retryApp: app.name, community: approved.community },
          signal,
          digest,
        );
        if (!retry) {
          outcome = "cancelled";
          return;
        }
      }
    }
    if (
      !(await confirm(
        thread,
        { patch, built: true, community: approved.community },
        signal,
        digest,
      ))
    ) {
      outcome = "cancelled";
      return;
    }
    const live = await source(t3 ? { action: "review" } : { action: "editorReview", id });
    if (live.patch !== patch || signal.aborted) return;
    const kept = await source(t3 ? { action: "save" } : { action: "editorSave", id });
    if (kept.saved && !kept.previewing && !kept.setupIssue) {
      trial = undefined;
      if (!t3) await syncInstalledSourceApp(id);
      if (!isAppInstalled(id)) return;
      outcome =
        kept.reopenRequired || (!t3 && !displayed && editionTabs(id).length)
          ? "reload"
          : "installed";
      const listingId = listed?.id;
      if (listingId) {
        trackDesktopEvent("desktop.mod.install_finished", {
          appId: id,
          modId: `community:${listingId}`,
          modKind: "community",
          outcome: "succeeded",
        });
      }
      window.dispatchEvent(new Event("launcher-mods-changed"));
    }
  } catch (error) {
    // A replaced draft or failed build is not a receipt. The session owns the outcome.
    const why = formatLauncherError(error, "");
    if (why && !signal.aborted) {
      refusal = why;
      // Linked imports close their dialog before the chat starts. Listed mods show it on the card.
      if (!("listing" in entry)) toastManager.add({ type: "error", title: why });
      reply?.("failed", why);
      const thread = await session.thread;
      if (thread)
        void confirm(thread, { patch: "", built: false, problem: why }, signal).catch(() => {});
      // The Store can stay in front of the install chat. Give its card the same refusal.
      return why;
    }
  } finally {
    if (trial) {
      // Discard only the bytes we staged. A failed build also needs cleanup.
      let restored = false;
      let dirty = false;
      try {
        const discarded = await source(
          t3
            ? { action: "discard", reviewedPatch: trial }
            : { action: "editorDiscard", id, reviewedPatch: trial },
        );
        restored = !discarded.setupIssue && !discarded.previewing;
        dirty = !!discarded.dirty;
      } catch {
        // A changed draft belongs to the user. Keep it available in Custom mods.
        restored = false;
      }
      window.dispatchEvent(new Event("launcher-mods-changed"));
      const needsReopen = restored && builtTrial && !(await refresh(() => true));
      if (!restored || needsReopen || dirty) {
        outcome = "unverified";
        if (needsReopen) noteModChanges([{ appId: id, id: cancelledTrial, update: true }]);
        const thread = await session.thread;
        if (thread) {
          const problem = needsReopen
            ? m(msg`The cancelled mod may still be running. Save your work, then reopen the app.`)
            : m(msg`Your edits changed. Review them again before discarding.`);
          const key = scopedThreadKey(thread);
          const current = reviews.get(key);
          if (!current)
            void confirm(
              thread,
              { patch: "", built: false, problem },
              new AbortController().signal,
            );
          else if (refusal && current.problem === refusal) {
            reviews.set(key, { ...current, problem: refusal + " " + problem });
            changed();
          }
        }
      }
    }
    session.finish(outcome);
  }
}
