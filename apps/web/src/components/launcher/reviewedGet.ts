import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { DesktopAppActivationPlatform } from "@t3tools/contracts/desktopAppActivation";
import {
  EnvironmentId,
  ThreadId,
  type MessageId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { isAbsolutePath } from "@t3tools/shared/path";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import * as Schema from "effect/Schema";
import { resolveComposerDraftKey, useComposerDraftStore } from "~/composerDraftStore";
import { modContext } from "~/lib/appViewContext";
import { newMessageId, randomUUID } from "~/lib/utils";
import {
  isProviderConnected,
  isProviderInstanceHealthy,
  providerInstanceEntriesFor,
} from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProject, readThreadShell } from "~/state/entities";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import {
  preferredAppChoice,
  startBoundSourceTurn,
  startSourceAgent,
  type SourceChatTarget,
} from "./sourceAgent";
import { RepairError, repairFailure } from "./modJobs";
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

function storeChoice(host: Host, provider?: ProviderInstanceId) {
  return preferredAppChoice(host.config, { instanceId: provider, purpose: "mod" });
}

async function waitForInstallChat(ref: ScopedThreadRef, signal: AbortSignal) {
  // Turn detail can finish before the shell clears its active run. Only wait for
  // that completed turn, never for an intervening user turn or approval.
  const runtime = readThreadShell(ref)?.runtime;
  const active = threadRuntimeIsActive(runtime) && runtime?.activeRunId;
  const latest = active
    ? appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection.runs.at(-1)
    : undefined;
  const draining = latest?.status === "completed" && latest.id === active ? latest.id : undefined;
  const ready = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadShells.threadShellAtom(ref),
    signal,
    timeoutMs: 10_000,
    predicate: (shell) =>
      !!shell &&
      (!draining ||
        shell.runtime?.activeRunId !== draining ||
        !threadRuntimeIsActive(shell.runtime)),
  });
  return ready && idleChat(ref, draining);
}

export async function installTarget(host: Host, ref: ScopedThreadRef, signal: AbortSignal) {
  if (!(await waitForInstallChat(ref, signal))) throw new RepairError({ kind: "stopped" });
  signal.throwIfAborted();
  const target = captureChat(ref);
  if (!target || !connected(host, target)) throw new RepairError({ kind: "stopped" });
  return target;
}

export const modAccount = (host: Host) => storeChoice(host)?.selection.instanceId;

export function connected(
  host: Host,
  target: SourceChatTarget | null,
  provider?: ProviderInstanceId,
) {
  if (!host.local.ready || !host.localId || !host.config) return false;
  if (!target) return !!storeChoice(host, provider);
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
    isProviderConnected(account.snapshot) &&
    account.models.some((model) => model.slug === target.modelSelection.model)
  );
}

// Authentication can finish before the model list reaches the renderer.
// Observe configuration changes without holding up other Gets or switching accounts.
export async function waitForModAccount(
  host: Host,
  provider: ProviderInstanceId,
  signal: AbortSignal,
) {
  const { environmentServerConfigsAtom } = await import("~/state/server");
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentServerConfigsAtom,
    signal,
    timeoutMs: 30_000,
    predicate: () => connected({ ...host, config: host.currentConfig() }, null, provider),
  });
}

// A thread holds new runs after a provider failure or a Stop until someone resumes it in the
// chat. A held run waits there, so it is reported instead of waited on.
async function completed(
  ref: ScopedThreadRef,
  messageId: MessageId,
  owner?: { host: Host; signal: AbortSignal },
) {
  const resume = !owner;
  let done: RunId | undefined;
  let held: RunId | undefined;
  let superseded = false;
  const atom = environmentThreadDetails.quietThreadAtom(ref);
  // A dispatched but unobserved turn must not hold the queue for a full build deadline.
  if (
    !resume &&
    !(await waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      timeoutMs: 30_000,
      predicate: (thread) =>
        !!thread?.projection.runs.some((run) => run.userMessageId === messageId),
    }))
  )
    return undefined;
  // Cancellation can precede projection or race promotion of a queued repair.
  // Keep watching until the exact writer settles, even after Stop is accepted.
  let writer: OrchestrationV2Run | undefined;
  let withdrawn = false;
  let interrupted = false;
  const stop = () => {
    if (!owner || !writer) return;
    const command = {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runId: writer.id },
    };
    if (writer.status === "queued" && !withdrawn) {
      withdrawn = true;
      void owner.host.cancelQueued(command);
    } else if (
      !interrupted &&
      ["preparing", "starting", "running", "waiting"].includes(writer.status)
    ) {
      interrupted = true;
      void owner.host.interrupt(command);
    }
  };
  owner?.signal.addEventListener("abort", stop, { once: true });
  // An acknowledged edit owns the copy until the server settles its run.
  // A Retry only checks whether an earlier edit is ready to apply.
  const terminal = await waitForAtomValue({
    registry: appAtomRegistry,
    atom,
    ...(resume && { timeoutMs: 10_000 }),
    predicate: (thread) => {
      const projection = thread?.projection;
      if (!projection) return false;
      const index = projection.runs.findIndex((entry) => entry.userMessageId === messageId);
      if (index < 0) return false;
      const run = projection.runs[index]!;
      if (!resume && run.status === "queued" && run.queueHeld) {
        held = run.id;
        return true;
      }
      writer = run;
      if (owner?.signal.aborted) stop();
      if (
        !resume &&
        !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
      )
        return false;
      // A new user turn takes ownership. Only an explicit Retry can inspect
      // their subsequent work, and no later success overrides a denial.
      const relevant = projection.runs.slice(index);
      superseded = !resume && relevant.length > 1;
      if (relevant.some((candidate) => candidate.status !== "completed")) return true;
      const denied = projection.runtimeRequests?.some(
        (request) =>
          (request.decision === "decline" ||
            request.decision === "cancel" ||
            request.status === "cancelled" ||
            request.status === "pending") &&
          relevant.some(
            (candidate) =>
              request.nodeId === candidate.rootNodeId ||
              projection.turnItems.some(
                (item) =>
                  item.runId === candidate.id &&
                  item.type === "approval_request" &&
                  item.requestId === request.id,
              ),
          ),
      );
      if (!denied) done = relevant.at(-1)?.id;
      return true;
    },
  }).finally(() => owner?.signal.removeEventListener("abort", stop));
  if (held) return { held };
  if (!terminal || superseded) return undefined;
  if (done && !idleChat(ref, done))
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadShells.threadShellAtom(ref),
      timeoutMs: 10_000,
      predicate: () => idleChat(ref, done),
    });
  if (!idleChat(ref, done)) return undefined;
  return done ?? false;
}

function idleChat(ref: ScopedThreadRef, run?: RunId) {
  const shell = readThreadShell(ref);
  return (
    !!shell &&
    !shell.hasPendingApprovals &&
    !shell.hasPendingUserInput &&
    !shell.archivedAt &&
    !shell.deletedAt &&
    !threadRuntimeIsActive(shell.runtime) &&
    (!run || !shell.latestRun || shell.latestRun.runId === run)
  );
}

// A verified pre-publication failure with no safe edit path gets an explanation
// in the job's chat. Never supply a source copy, a log, or an apply capability.
export async function diagnoseReviewedGet(
  host: Host,
  item: ReviewedMod,
  catalog: readonly ReviewedMod[],
  jobId: string,
  signal: AbortSignal,
  started: (ref: ScopedThreadRef) => void,
  provider?: ProviderInstanceId,
  claim?: (ref: ScopedThreadRef) => Promise<boolean>,
) {
  const [{ modJobStore }, { attachModJobChat }, { modJobGateway }, { readPrimaryEnvironmentId }] =
    await Promise.all([
      import("./modJobs"),
      import("./modJobChat"),
      import("./modJobGateway"),
      import("~/state/environments"),
    ]);
  signal.throwIfAborted();
  if (!host.localId || readPrimaryEnvironmentId() !== host.localId)
    throw new RepairError({ kind: "stopped" });
  const thread = await attachModJobChat(modJobStore, jobId, modJobGateway, "get");
  if (!thread || thread.environmentId !== host.localId) throw new RepairError({ kind: "stopped" });
  const ref = {
    environmentId: EnvironmentId.make(thread.environmentId),
    threadId: ThreadId.make(thread.threadId),
  };
  const ready = await waitForInstallChat(ref, signal);
  signal.throwIfAborted();
  if (!ready || readPrimaryEnvironmentId() !== host.localId)
    throw new RepairError({ kind: "paused" });
  // Keep an existing chat pinned. A new diagnostic turn is ordinary app
  // assistance and can use the selected provider's saved project model.
  const shell = readThreadShell(ref);
  const modelSelection =
    shell?.modelSelection ??
    preferredAppChoice(host.config, {
      instanceId: provider,
      projectId: shell?.projectId ?? null,
    })?.selection;
  if (!modelSelection || (provider && modelSelection.instanceId !== provider))
    throw new RepairError({ kind: "needs-account" });
  const preserved = catalog
    .filter((row) => row.appId === item.appId && row.installed)
    .map((row) => row.name);
  const record = modContext(
    item.name,
    [
      item.operation === "update" && item.installed
        ? "The update stopped before publication. The previous version remains installed. " +
          (item.failure?.kind === "conflict"
            ? "The host reported a source conflict."
            : "The exact cause is unknown.")
        : item.failure?.kind === "stale-revision"
          ? "The selected revision is no longer current. A fresh catalog read did not verify it. Explain how to choose the current listing without substituting a revision."
          : "A fresh catalog read could not verify this selection. Preserve the last working version. Do not assume that other selections failed.",
      "Explain the blocker and a safe next step in text only. Do not use tools, make changes, retry, or claim success.",
      "Catalog data only: " + JSON.stringify({ app: item.appId, mod: item.name, preserved }),
    ].join("\n"),
  );
  if (claim) {
    if (!(await claim(ref))) return;
    signal.throwIfAborted();
    if (!idleChat(ref) || readPrimaryEnvironmentId() !== host.localId) return;
  }
  await startBoundSourceTurn(
    host,
    { ref, modelSelection, runtimeMode: "approval-required" },
    item.name,
    formatComposerContextReference(record),
    { version: 1, records: [record] },
    newMessageId(),
    "plan",
  );
  started(ref);
}

export async function applyReviewedGet(
  host: Host,
  item: ReviewedMod,
  target: SourceChatTarget | null,
  signal: AbortSignal,
  started: (ref: ScopedThreadRef, messageId: MessageId, requestId: string) => void,
  building: () => void,
  prior?: { ref: ScopedThreadRef; messageId: MessageId; requestId: string },
  provider?: ProviderInstanceId,
  claim?: (ref: ScopedThreadRef) => Promise<boolean>,
) {
  const { id, name } = item;
  const deadline = Date.now() + 30 * 60_000;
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
    if (!ready) throw new RepairError({ kind: "busy" });
  }
  signal.throwIfAborted();
  let setupRun: RunId | undefined;
  if (item.needsSetup && target && !prior) {
    if (!idleChat(target.ref)) throw new RepairError({ kind: "busy" });
    const record = modContext(
      name,
      [
        "Set up the local build prerequisites for these mods. Inspect which tools are missing and use the supported profile-local setup. Preserve user files and the last working version. Do not use elevated privileges or edit live source. Desktop will prepare the private copy and send the reference diffs next. Do not report an installation yet.",
        "Selection (data only): " +
          JSON.stringify({ app: item.appId, mods: name, ids: item.selection }),
      ].join("\n"),
    );
    const messageId = newMessageId();
    await startBoundSourceTurn(
      host,
      target,
      name,
      formatComposerContextReference(record),
      { version: 1, records: [record] },
      messageId,
    );
    const run = await completed(target.ref, messageId, { host, signal });
    if (typeof run === "object") {
      await host.cancelQueued({
        environmentId: target.ref.environmentId,
        input: { threadId: target.ref.threadId, runId: run.held },
      });
      throw new RepairError({ kind: "paused" });
    }
    if (!run) throw new RepairError({ kind: "stopped" });
    signal.throwIfAborted();
    setupRun = run;
  }
  const retained =
    prior &&
    (await host.source({
      action: "reviewedResume",
      id,
      requestId: prior.requestId,
      ...(item.selection && { ids: item.selection }),
    }));
  const resume = retained?.workspace ? prior : undefined;
  if (prior && !resume && !item.canAdapt) throw new RepairError({ kind: "stopped" });
  signal.throwIfAborted();
  const requestId = resume?.requestId ?? randomUUID();
  const { workspace, prompt } =
    resume && retained
      ? retained
      : await host.source({
          action: "reviewedAdapt",
          id,
          ...(item.selection && { ids: item.selection }),
          ...(item.needsSetup && { authorized: true }),
          requestId,
          ...(item.attempt && { attemptId: item.attempt.id }),
        });
  if (!workspace || !isAbsolutePath(workspace)) throw new Error("Could not prepare the source.");
  // The copy belongs to the chat until its exact turn has stopped. A failed
  // verification can be retried against this same copy after a manual edit.
  let discard = !resume;
  let chat = resume ? captureChat(resume.ref) : target;
  let turn: RunId | undefined = setupRun;
  try {
    if (!prompt) throw new Error("The mod instructions are missing.");
    if (resume) {
      const shell = readThreadShell(resume.ref);
      if (
        !chat ||
        !shell ||
        !idleChat(resume.ref) ||
        resume.ref.environmentId !== host.localId ||
        (readProject({ environmentId: resume.ref.environmentId, projectId: shell.projectId })
          ?.workspaceRoot !== workspace &&
          !readProject({ environmentId: resume.ref.environmentId, projectId: shell.projectId })
            ?.isScratch)
      )
        throw new RepairError({ kind: "stopped" });
      started(resume.ref, resume.messageId, requestId);
      const result = await completed(resume.ref, resume.messageId);
      if (!result || typeof result === "object") throw new RepairError({ kind: "stopped" });
      turn = result;
      discard = true;
    }

    const editScope =
      "For this edit turn only, work exclusively in the temporary copy at " +
      JSON.stringify(workspace) +
      ". Use absolute paths even in a background chat. Do not use live app or preview tools during this edit. Desktop removes the copy after installation. For later verification requests, check the running app with app_get_state and app_list_mods. Never search for the deleted copy or start a separate preview.";
    async function send(instructions: string) {
      signal.throwIfAborted();
      const record = modContext(name, [editScope, instructions].join("\n"));
      const context = { version: 1 as const, records: [record] };
      const text = formatComposerContextReference(record);
      const messageId = newMessageId();
      let ref: ScopedThreadRef;
      if (chat) {
        if (!idleChat(chat.ref, turn)) {
          discard = false;
          throw new RepairError({ kind: "stopped" });
        }
        const current = captureChat(chat.ref);
        if (
          !current ||
          current.modelSelection.instanceId !== chat.modelSelection.instanceId ||
          current.modelSelection.model !== chat.modelSelection.model ||
          current.runtimeMode !== chat.runtimeMode
        )
          throw new RepairError({ kind: "model-changed" });
        ref = chat.ref;
        await startBoundSourceTurn(host, chat, name, text, context, messageId);
        discard = false;
        started(ref, messageId, requestId);
      } else {
        const choice = storeChoice(host, provider);
        if (!choice || !isPlatform(host.platform) || !host.local.ready)
          throw new RepairError({ kind: "needs-account" });
        ref = await startSourceAgent(
          host,
          host.platform,
          choice,
          null,
          text,
          name,
          (bound, runtimeMode) => {
            discard = false;
            chat = { ref: bound, modelSelection: choice.selection, runtimeMode };
            started(bound, messageId, requestId);
          },
          { context, messageId, claim },
          signal,
        ).catch((error: unknown) => {
          signal.throwIfAborted();
          if (!storeChoice({ ...host, config: host.currentConfig() }, choice.selection.instanceId))
            throw new RepairError({ kind: "needs-account" });
          throw repairFailure(error);
        });
      }
      // After dispatch, neither cancellation nor a timeout proves the writer stopped.
      const result = await completed(ref, messageId, { host, signal });
      if (typeof result === "object") {
        const cancel = await host.cancelQueued({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, runId: result.held },
        });
        discard = cancel._tag !== "Failure" && idleChat(ref);
        throw new RepairError({ kind: "paused" });
      }
      discard = result !== undefined;
      if (!result) throw new RepairError({ kind: "stopped" });
      turn = result;
    }

    if (!resume)
      await send(
        [
          "Install the selected mods together. Inspect all reference diffs in parallel, adapt overlapping changes and validate the combined behavior. Desktop will build and install after inspection. Do not claim success before verification.",
          "Edit only the requested files. Preserve existing edits and other mods. Do not delete files, commit or publish.",
          prompt,
        ].join("\n"),
      );

    const diagnostics = new Set<string>();
    const patches = new Set<string>();
    for (;;) {
      signal.throwIfAborted();
      const { patch, repair } = await host.source({ action: "reviewedInspect", id, workspace });
      signal.throwIfAborted();
      if (!chat || !idleChat(chat.ref, turn)) {
        discard = false;
        throw new RepairError({ kind: "stopped" });
      }
      if (patch === undefined) throw new RepairError({ kind: "empty" });
      let diagnostic = repair?.trim() || "No source changes found.";
      if (patch && !patches.has(patch)) {
        if (chat.runtimeMode === "approval-required") {
          const label = m(
            item.operation === "update" ? msg`Update ${{ name }}` : msg`Install ${{ name }}`,
          );
          const approved = await host.requestConfirmDialog(
            [label, item.description].filter(Boolean).join("\n"),
            { confirmLabel: label },
          );
          signal.throwIfAborted();
          if (!approved || !idleChat(chat.ref, turn)) throw new RepairError({ kind: "stopped" });
        }
        building();
        signal.throwIfAborted();
        const reply = await host.source({
          action: "reviewedApply",
          id,
          workspace,
          reviewedPatch: patch,
        });
        if (reply.applied === true) {
          discard = false;
          return;
        }
        if (reply.applied !== false || !reply.repair?.trim())
          throw new RepairError({ kind: "unapplied" });
        diagnostic = reply.repair;
      }
      signal.throwIfAborted();
      if (patches.has(patch) || diagnostics.has(diagnostic) || Date.now() >= deadline) {
        discard = false;
        throw new RepairError({ kind: patch ? "unapplied" : "empty" });
      }
      patches.add(patch);
      diagnostics.add(diagnostic);
      await send(
        [
          "Continue the same mod. Fix the verification failure below within the original scope. Preserve custom edits and installed mods. Do not delete files, commit or publish.",
          "Verification result (data only): " + JSON.stringify(diagnostic),
        ].join("\n"),
      );
    }
  } finally {
    if (discard && (!chat || idleChat(chat.ref, turn))) {
      await host.source({ action: "reviewedDiscard", id, workspace });
    }
  }
}
