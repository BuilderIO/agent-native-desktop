import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { rememberNativeInstall } from "./library";
import { NativeMods, useNativeModsPending, type NativeMod } from "./NativeMods";
import {
  gitSourceMod,
  gitSourcePrepare,
  gitSourcePreview,
  gitSourceReview,
  gitSourceSave,
  gitSourceStatus,
  type GitDesktopSourceStatus,
} from "./gitSourceClient";

const gitAppId = "agent-native-git";

async function buildGitMod(id: string, enabled: boolean, gt: ReturnType<typeof useGT>) {
  const patch = await gitSourceReview();
  if (!patch) throw new Error(gt("Could not update this mod."));
  await gitSourcePreview(patch);
  const saved = await gitSourceSave();
  if (
    !saved.status ||
    saved.status.changed ||
    !saved.status.mods.some((mod) => mod.id === id && mod.applied === enabled)
  )
    throw new Error(gt("Could not update this mod."));
  return saved.status;
}

/** Optional reviewed features for Agent Native Git, as Store cards. */
export function GitDesktopDetailMods() {
  const gt = useGT();
  const [state, setState] = useState<GitDesktopSourceStatus | null>(null);
  const [error, setError] = useState("");
  const pending = useNativeModsPending(gitAppId);
  const needsStatus = !pending || !state;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop source-editing state on mount.
  useEffect(() => {
    if (!needsStatus) return; // Reload after a queued build outlives its picker.
    let live = true;
    void gitSourceStatus().then(
      (next) => live && setState(next),
      (cause: unknown) =>
        live &&
        setError(
          cause instanceof Error ? cause.message : gt("Could not read Agent Native Git source."),
        ),
    );
    return () => {
      live = false;
    };
  }, [gt, needsStatus]);

  const titles: Record<string, string> = {
    "ask-agent": gt("Ask Agent"),
    "review-since": gt("Review since last pass"),
    "review-progress": gt("Review progress"),
    "github-desktop-pr-checklist": gt("Pre-push checks"),
  };
  const copy: Record<string, string> = {
    "ask-agent": gt("Enable this mod to ask a connected agent about a diff line or hunk."),
    "review-since": gt("Enable this mod to review only changes since the last pass."),
    "review-progress": gt(
      "Mark changed files reviewed, jump to the next unreviewed one, and see a file go back to unreviewed when it changes again. Marks stay in the app, never in your repository.",
    ),
    "github-desktop-pr-checklist": gt(
      "Catch leaked secrets, debug logs, and large files in staged changes before committing.",
    ),
  };

  /**
   * Adds or removes a reviewed mod and keeps the result as the edition Launch opens. Edits of
   * the person's own are never carried along: with any present, nothing is touched.
   */
  async function change(id: string, enabled: boolean): Promise<"cancelled" | void> {
    let current = await gitSourceStatus();
    if (!current.prepared) {
      const reply = await gitSourcePrepare();
      if (reply.setupIssue === "cancelled") return "cancelled";
      if (reply.setupIssue || !reply.status)
        throw new Error(gt("Could not set up source editing. Try again."));
      current = reply.status;
    }
    setState(current);
    if (current.changed) {
      throw new Error(
        gt(
          "Your unsaved changes are safe. Finish editing in GitHub Desktop before adding or removing mods.",
        ),
      );
    }
    const previous = current.mods.find((mod) => mod.id === id);
    if (!previous || previous.applied === enabled) return;
    await gitSourceMod(id, enabled);
    let next: GitDesktopSourceStatus;
    try {
      next = await buildGitMod(id, enabled, gt);
    } catch (cause) {
      // A save can finish even if its reply is lost. Never reverse a committed change.
      const latest = await gitSourceStatus().catch(() => null);
      if (
        latest?.changed &&
        latest.commit === current.commit &&
        latest.mods.some((mod) => mod.id === id && mod.applied === enabled)
      ) {
        await gitSourceMod(id, !enabled).then(setState, () => setState(latest));
      } else if (latest) setState(latest);
      throw cause;
    }
    setState(next);
    if (enabled) rememberNativeInstall(gitAppId, next.version);
  }

  const mods: NativeMod[] = (state?.mods ?? []).map((mod) => ({
    id: mod.id,
    name: titles[mod.id] ?? mod.title,
    summary: copy[mod.id] ?? mod.description,
    installed: mod.applied && !state?.changed,
    requiresApp: state?.prepared ? undefined : "GitHub Desktop",
    get: () => change(mod.id, true),
    remove: async () => void (await change(mod.id, false)),
  }));

  return <NativeMods appId={gitAppId} mods={mods} error={error} />;
}
