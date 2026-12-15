import * as Schema from "effect/Schema";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { modContext } from "~/lib/appViewContext";
import { applySourceDraft } from "./applySourceDraft";
import { formatLauncherError } from "./launcherError";
import { useAdaptationHost } from "./useAdaptationHost";
import { choices, startSourceAgent } from "./sourceAgent";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  DesktopAppActivationPlatform,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { ModPatchReview } from "./ModPatchReview";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

// The list and detail views may unmount while an approval is open. Only keep
// the local thread reference here. Re-read the suggestion from disk on review.
const isPlatform = Schema.is(DesktopAppActivationPlatform);
type Run = { workspace: string; ref: ScopedThreadRef; selection: ModelSelection };
const active = new Map<string, Run>();
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function remember(id: string, run?: Run) {
  if (run) active.set(id, run);
  else active.delete(id);
  for (const notify of listeners) notify();
}
async function submitAdaptation(
  host: ReturnType<typeof useAdaptationHost>,
  platform: DesktopAppActivationPlatform,
  item: ReviewedMod,
  selection: ModelSelection,
  name: string,
  auth: ProviderInstanceEntry["snapshot"]["auth"],
) {
  const { id } = item;
  const { source } = host;
  const { workspace, prompt } = await source({ action: "reviewedAdapt", id });
  if (!workspace || !prompt) throw new Error("Could not prepare a proposal.");
  let submitted = false;
  try {
    const record = modContext(item.name, prompt);
    await startSourceAgent(
      {
        ...host,
        start: ({ input, environmentId }) =>
          host.start({
            environmentId,
            input: {
              ...input,
              message: { ...input.message, context: { version: 1, records: [record] } },
            },
          }),
      },
      platform,
      { selection, name, auth },
      workspace,
      formatComposerContextReference(record),
      item.name,
      (ref) => {
        submitted = true;
        remember(id, { workspace, ref, selection });
      },
    );
  } finally {
    if (!submitted) await source({ action: "reviewedDiscard", id, workspace });
  }
}
const pending = new Set<string>();
export function AdaptMod({ item, controller }: { item: ReviewedMod; controller: ReviewedMods }) {
  const gt = useGT();
  const { id } = item;
  const run = useSyncExternalStore(subscribe, () => active.get(id));
  const nav = useNavigate();
  const host = useAdaptationHost(run?.ref ?? null);
  const { thread, local, localId, config, source, requestConfirmDialog } = host;
  const options = choices(config);
  const [error, setError] = useState("");
  const [patch, setPatch] = useState("");
  const [busy, setBusy] = useState(false);

  async function work(fn: () => Promise<void>) {
    if (pending.has(id)) return;
    pending.add(id);
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(formatLauncherError(e, String(e)));
    }
    pending.delete(id);
    setBusy(false);
  }
  async function adapt(
    selection: ModelSelection,
    name: string,
    auth: ProviderInstanceEntry["snapshot"]["auth"],
  ) {
    const { platform } = host;
    if (!isPlatform(platform) || !local.ready || !localId || active.has(id))
      throw new Error(gt("This computer's server is not connected yet"));
    if (
      !(await requestConfirmDialog(
        gt(
          "Share an editable copy of this app’s source and the mod changes with {account} ({model})? Review the result before applying it.",
          { account: name, model: selection.model },
        ),
      ))
    )
      return;
    await submitAdaptation(host, platform, item, selection, name, auth);
  }
  const running =
    !thread ||
    !thread.latestRun ||
    threadRuntimeIsActive(thread.runtime) ||
    thread?.hasPendingApprovals ||
    thread?.hasPendingUserInput;
  const finished =
    thread?.latestRun?.status === "completed" &&
    !running &&
    thread.modelSelection?.instanceId === run?.selection.instanceId &&
    thread.modelSelection?.model === run?.selection.model;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      {run ? (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void nav({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(run.ref) })
            }
          >
            {gt("Open chat")}
          </Button>
          {running ? (
            <span>{thread?.hasPendingApprovals ? gt("Waiting for approval") : gt("Working…")}</span>
          ) : (
            <>
              {finished && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void work(async () => {
                      setPatch("");
                      const reply = await source({
                        action: "reviewedInspect",
                        id,
                        workspace: run.workspace,
                      });
                      if (!reply.patch) throw new Error(gt("No source changes found"));
                      setPatch(reply.patch);
                    })
                  }
                >
                  {gt("Review changes")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    await source({ action: "reviewedDiscard", id, workspace: run.workspace });
                    remember(id);
                    setPatch("");
                  })
                }
              >
                {gt("Discard")}
              </Button>
            </>
          )}
          {finished && patch && (
            <div className="grid w-full min-w-0 justify-items-start gap-2">
              <div className="w-full min-w-0">
                <ModPatchReview patch={patch} />
              </div>
              <p>
                {gt(
                  "This package contains runnable code. Only install mods from people you trust.",
                )}
              </p>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    const reply = await source({
                      action: "reviewedStage",
                      id,
                      reviewedPatch: patch,
                      workspace: run.workspace,
                    });
                    if (!reply.staged || !reply.workspace)
                      throw new Error("Review the suggestion again.");
                    try {
                      await applySourceDraft(item.appId, reply.workspace, patch, source);
                    } finally {
                      remember(id);
                      setPatch("");
                      await controller.refresh();
                    }
                  })
                }
              >
                {busy ? gt("Working…") : gt("Apply")}
              </Button>
            </div>
          )}
        </>
      ) : options.length ? (
        options.map(({ selection, name, auth }) => (
          <Button
            key={selection.instanceId}
            className="max-w-full wrap-anywhere"
            size="sm-multiline"
            variant="outline"
            disabled={busy || !local.ready}
            onClick={() => void work(() => adapt(selection, name, auth))}
          >
            {gt("Adapt with {account}", { account: name })}
          </Button>
        ))
      ) : (
        <span>{gt("Connect ChatGPT with Sol or Claude with Sonnet to adapt this mod.")}</span>
      )}
      {error && (
        <span role="alert" className="basis-full wrap-anywhere text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
