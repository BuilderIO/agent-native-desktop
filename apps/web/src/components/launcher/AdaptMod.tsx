import * as Schema from "effect/Schema";
import { useAdaptationHost } from "./useAdaptationHost";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { newThreadId, newMessageId, randomUUID } from "~/lib/utils";
import {
  providerInstanceEntriesFor,
  sourceModModel,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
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
function accountName(entry: ProviderInstanceEntry) {
  const { endpoint, email, label } = entry.snapshot.auth;
  return [entry.displayName, email || label, endpoint].filter(Boolean).join(" · ");
}
function choices(config: ReturnType<typeof useAdaptationHost>["config"]) {
  if (!config) return [];
  const entries = providerInstanceEntriesFor(config.providers, config.settings, null);
  return entries.flatMap((entry) => {
    try {
      const selection = sourceModModel(entries, entry.instanceId);
      return selection ? [{ selection, name: accountName(entry), auth: entry.snapshot.auth }] : [];
    } catch {
      return [];
    }
  });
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
  const { local, localId, source, start, currentConfig } = host;
  const { workspace, prompt } = await source({ action: "reviewedAdapt", id });
  if (!workspace || !prompt) throw new Error("Could not prepare a proposal.");
  let submitted = false;
  try {
    const result = await local.open(
      {
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot: workspace,
        platform,
      },
      async ({ environmentId, projectId }) => {
        const now = currentConfig();
        const entries = now
          ? providerInstanceEntriesFor(now.providers, now.settings, projectId)
          : [];
        const actual = sourceModModel(entries, selection.instanceId);
        const account = entries.find((entry) => entry.instanceId === selection.instanceId);
        if (
          environmentId !== localId ||
          !account ||
          accountName(account) !== name ||
          account.snapshot.auth.profileId !== auth.profileId ||
          account.snapshot.auth.workspaceId !== auth.workspaceId ||
          !actual ||
          actual.model !== selection.model
        )
          throw new Error("The connected model changed. Choose the account again.");
        const threadId = newThreadId();
        const createdAt = new Date().toISOString();
        const title = item.name;
        const shared = {
          modelSelection: selection,
          runtimeMode: "approval-required" as const,
          interactionMode: "default" as const,
          createdAt,
        };
        const response = await start({
          environmentId,
          input: {
            ...shared,
            threadId,
            titleSeed: title,
            message: { messageId: newMessageId(), role: "user", text: prompt, attachments: [] },
            bootstrap: {
              createThread: { ...shared, projectId, title, branch: null, worktreePath: null },
            },
          },
        });
        if (response._tag === "Failure") throw squashAtomCommandFailure(response);
        submitted = true;
        remember(id, { workspace, ref: scopeThreadRef(environmentId, threadId), selection });
        return { threadId };
      },
    );
    if (!result.ok) throw new Error(result.message);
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
      setError(e instanceof Error ? e.message : String(e));
    }
    pending.delete(id);
    setBusy(false);
  }
  async function adapt(
    selection: ModelSelection,
    name: string,
    auth: ProviderInstanceEntry["snapshot"]["auth"],
  ) {
    const platform = window.desktopBridge?.getClientPlatform();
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
    threadRuntimeIsActive(thread.runtime) ||
    thread?.hasPendingApprovals ||
    thread?.hasPendingUserInput;
  const finished =
    thread?.latestRun?.status === "completed" &&
    !running &&
    thread.modelSelection?.instanceId === run?.selection.instanceId &&
    thread.modelSelection?.model === run?.selection.model;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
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
                    if (!reply.staged) throw new Error("Review the suggestion again.");
                    toastManager.add({
                      title: gt("Open Mods in the app to preview this draft."),
                      type: "success",
                    });
                    remember(id);
                    setPatch("");
                    await controller.refresh();
                  })
                }
              >
                {gt("Use as draft")}
              </Button>
            </div>
          )}
        </>
      ) : options.length ? (
        options.map(({ selection, name, auth }) => (
          <Button
            key={selection.instanceId}
            className="max-w-full whitespace-normal break-all h-auto"
            size="sm"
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
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
