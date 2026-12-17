import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  DesktopAppActivationPlatform,
  type MessageId,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { resolveComposerDraftKey, useComposerDraftStore } from "~/composerDraftStore";
import { modContext } from "~/lib/appViewContext";
import { newMessageId } from "~/lib/utils";
import { isProviderInstanceHealthy, providerInstanceEntriesFor } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import {
  choices,
  startBoundSourceTurn,
  startSourceAgent,
  type SourceChatTarget,
} from "./sourceAgent";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod } from "./useReviewedMods";

type Host = ReturnType<typeof useAdaptationHost>;
const isPlatform = Schema.is(DesktopAppActivationPlatform);

export function captureChat(ref: ScopedThreadRef): SourceChatTarget | null {
  const shell = readThreadShell(ref);
  const store = useComposerDraftStore.getState();
  const draft = store.getDraftSessionByRef(ref);
  const composer = store.draftsByThreadKey[resolveComposerDraftKey(store, ref) ?? ""];
  const selected = composer?.activeProvider;
  const modelSelection =
    (selected && composer.modelSelectionByProvider[selected]) ||
    shell?.modelSelection ||
    (store.stickyActiveProvider &&
      store.stickyModelSelectionByProvider[store.stickyActiveProvider]);
  const runtimeMode = composer?.runtimeMode ?? shell?.runtimeMode ?? draft?.runtimeMode;
  if (!runtimeMode || !modelSelection || (selected && modelSelection.instanceId !== selected))
    return null;
  return { ref, modelSelection, runtimeMode };
}

function storeChoice(host: Host) {
  const preferred =
    useComposerDraftStore.getState().stickyActiveProvider ??
    host.config?.settings.defaultModelSelection?.instanceId;
  const available = choices(host.config);
  return preferred ? available.find((c) => c.selection.instanceId === preferred) : available[0];
}

export function connected(host: Host, target: SourceChatTarget | null) {
  if (!host.local.ready || !host.localId || !host.config) return false;
  if (!target) return !!storeChoice(host);
  if (host.localId !== target.ref.environmentId) return false;
  const project =
    readThreadShell(target.ref) ??
    useComposerDraftStore.getState().getDraftSessionByRef(target.ref);
  if (!project) return false;
  const account = providerInstanceEntriesFor(
    host.config.providers,
    host.config.settings,
    project.projectId,
  ).find((entry) => entry.instanceId === target.modelSelection.instanceId);
  return (
    !!account &&
    isProviderInstanceHealthy(account) &&
    account.installed &&
    account.snapshot.auth.status === "authenticated" &&
    account.models.some((model) => model.slug === target.modelSelection.model)
  );
}

// A thread holds new runs after a provider failure or a Stop until someone resumes it in the
// chat. A held run waits there, so it is reported instead of waited on.
async function completed(ref: ScopedThreadRef, messageId: MessageId) {
  let success = false;
  let held: RunId | undefined;
  const terminal = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadDetails.quietThreadAtom(ref),
    timeoutMs: 30 * 60_000,
    predicate: (thread) => {
      const runs = thread?.projection.runs;
      const run = runs?.find((entry) => entry.userMessageId === messageId);
      if (!run) return false;
      if (run.status === "queued" && run.queueHeld === true) {
        held = run.id;
        return true;
      }
      if (run.status === "completed") {
        success = runs?.at(-1)?.id === run.id;
        return true;
      }
      return ["failed", "cancelled", "interrupted", "rolled_back"].includes(run.status);
    },
  });
  if (!terminal) return undefined;
  if (held) return { held };
  const shell = readThreadShell(ref);
  return (
    success &&
    !!shell &&
    !shell.hasPendingApprovals &&
    !shell.hasPendingUserInput &&
    !shell.archivedAt &&
    !shell.deletedAt
  );
}

export async function applyReviewedGet(
  host: Host,
  item: ReviewedMod,
  target: SourceChatTarget | null,
  signal: AbortSignal,
  started: (ref: ScopedThreadRef) => void,
  building: () => void,
) {
  const { id, name } = item;
  if (target) {
    const ready = await waitForAtomValue({
      registry: appAtomRegistry,
      signal,
      atom: environmentThreadShells.threadShellAtom(target.ref),
      timeoutMs: 30 * 60_000,
      predicate: (thread) =>
        !thread ||
        (!threadRuntimeIsActive(thread.runtime) &&
          !thread.hasPendingApprovals &&
          !thread.hasPendingUserInput),
    });
    if (!ready) throw new Error("The chat is still busy.");
  }
  signal.throwIfAborted();
  const { workspace, prompt } = await host.source({ action: "reviewedAdapt", id });
  if (!workspace || !isAbsolutePath(workspace)) throw new Error("Could not prepare the source.");
  let discard = true;
  try {
    if (!prompt) throw new Error("The mod instructions are missing.");
    signal.throwIfAborted();
    const record = modContext(
      name,
      [
        "Apply this mod. Work only in the supplied copy at " +
          JSON.stringify(workspace) +
          ". Use absolute paths.",
        "Edit only the files in the requested mod. Preserve existing edits and other mods. Do not delete files, commit or publish.",
        prompt,
      ].join("\n"),
    );
    const context = { version: 1 as const, records: [record] };
    const text = formatComposerContextReference(record);
    const messageId = newMessageId();
    let ref: ScopedThreadRef;
    if (target) {
      const current = captureChat(target.ref);
      if (
        !current ||
        current.modelSelection.instanceId !== target.modelSelection.instanceId ||
        current.modelSelection.model !== target.modelSelection.model ||
        current.runtimeMode !== target.runtimeMode
      )
        throw new Error("The connected model changed. Try again.");
      await startBoundSourceTurn(host, target, name, text, context, messageId);
      ref = target.ref;
      started(ref);
    } else {
      const choice = storeChoice(host);
      if (!choice || !isPlatform(host.platform) || !host.local.ready)
        throw new Error("Connect a supported model first.");
      ref = await startSourceAgent(host, host.platform, choice, workspace, text, name, started, {
        context,
        messageId,
      });
    }
    // Cancellation stops publication. After dispatch, the agent still owns its
    // copy until the precise turn reaches a terminal state. A timeout cannot
    // prove the writer stopped, so leave that copy for host recovery.
    discard = false;
    const result = await completed(ref, messageId);
    if (typeof result === "object") {
      // Withdrawn, the held turn can never write to the copy.
      const cancel = await host.cancelQueued({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, runId: result.held },
      });
      discard = cancel._tag !== "Failure";
      throw new Error("The chat is paused. Resume it in the chat, then try again.");
    }
    discard = result !== undefined;
    if (!result) throw new Error("The requested edit did not finish.");
    signal.throwIfAborted();
    const { patch } = await host.source({ action: "reviewedInspect", id, workspace });
    if (!patch) throw new Error("No source changes found.");
    signal.throwIfAborted();
    building();
    const reply = await host.source({
      action: "reviewedApply",
      id,
      workspace,
      reviewedPatch: patch,
    });
    if (!reply.applied) throw new Error("The mod was not applied.");
    discard = false;
  } finally {
    if (discard) await host.source({ action: "reviewedDiscard", id, workspace });
  }
}
