import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { isRuntimeModeAbove, type EnvironmentId, type RuntimeRequestId } from "@t3tools/contracts";

import { readAppLaunch, readThreadLayout, rememberAppLaunch } from "~/appChatStore";
import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { editableAppProject } from "~/lib/editableAppProject";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { addAgentChatTab, captureAgentChatOrigin } from "~/chatSidebarTabs";
import { showThreadTab, useLauncherThreads, visitThreadTabs } from "~/launcherThreadTabs";
import { readThreadShell, readThreadShells } from "~/state/entities";
import { newMessageId, newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { primaryServerSettingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { launcherThreadDefaults } from "./launcherThreadDefaults";
import { modJobStore } from "./modJobs";
import { type ModJobGateway, resumeModJobChats } from "./modJobChat";

function settle<A, E>(result: AtomCommandResult<A, E>) {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

const options = { reportFailure: false } as const;
const ref = (thread: { environmentId: string; threadId: string }) => ({
  environmentId: thread.environmentId as EnvironmentId,
  input: { threadId: thread.threadId as ReturnType<typeof newThreadId> },
});

function lastEditorChat(environmentId: EnvironmentId, editor: string) {
  const active = `editor:${editor}` as const;
  let latest: { from: string; active: typeof active; visited: number } | null = null;
  for (const shell of readThreadShells()) {
    if (shell.environmentId !== environmentId || !isLiveAppChat(shell)) continue;
    const from = scopedThreadKey({ environmentId, threadId: shell.id });
    const launch = readAppLaunch(from);
    if (!launch || !("editor" in launch) || launch.editor !== editor) continue;
    const saved = readThreadLayout(from);
    const live = useLauncherThreads.getState().get(from);
    if (saved?.closed || (live ?? saved)?.active !== active) continue;
    const visited = Math.max(
      live?.visitedAt ?? 0,
      Date.parse(shell.lastVisitedAt ?? shell.updatedAt),
    );
    if (!latest || visited > latest.visited) latest = { from, active, visited };
  }
  return latest;
}

// The selected app tab can belong to a completely unrelated conversation.
// Only the launch identity can authorize reuse, never the displayed tab alone.
function installOrigin(
  origin: ReturnType<typeof captureAgentChatOrigin>,
  environmentId: EnvironmentId,
) {
  if (!origin?.active?.startsWith("editor:")) return;
  const ref = parseScopedThreadKey(origin.from);
  if (ref?.environmentId !== environmentId) return;
  const editor = origin.active.slice("editor:".length);
  const launch = readAppLaunch(origin.from);
  const shell = readThreadShell(ref);
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getComposerDraft(ref);
  const unsent = drafts.getDraftSessionByRef(ref);
  const mode = shell?.runtimeMode ?? unsent?.runtimeMode ?? "approval-required";
  const ceiling =
    draft?.runtimeMode && isRuntimeModeAbove(mode, draft.runtimeMode) ? draft.runtimeMode : mode;
  const reusable =
    launch &&
    "editor" in launch &&
    launch.editor === editor &&
    !readThreadLayout(origin.from)?.closed &&
    (useLauncherThreads.getState().get(origin.from) ?? readThreadLayout(origin.from))?.active ===
      origin.active &&
    shell &&
    isLiveAppChat(shell) &&
    !shell.originApp &&
    !shell.branch &&
    !shell.worktreePath &&
    !shell.lineage.parentThreadId &&
    !shell.delegatedFrom &&
    !shell.workflowRun &&
    !shell.source.activeRunId &&
    !shell.source.pendingRuntimeRequest &&
    !threadRuntimeIsActive(shell.runtime) &&
    (!shell.latestRun || shell.latestRun.status === "completed") &&
    !shell.hasPendingApprovals &&
    !shell.hasPendingUserInput &&
    !shell.hasActionableProposedPlan &&
    !shell.pendingBackgroundTasks.length &&
    !shell.limitRecovery &&
    shell.interactionMode === "default" &&
    draft?.interactionMode !== "plan" &&
    (!unsent || unsent.promotedTo) &&
    !composerDraftHasUserContent(draft) &&
    (!draft?.activeProvider || draft.activeProvider === shell.modelSelection.instanceId) &&
    ceiling === shell.runtimeMode;
  return { ref, editor, ceiling, shell: reusable ? shell : null };
}

export async function openAppProject(environmentId: EnvironmentId, editor?: string) {
  const bound = editor ? await editableAppProject(environmentId, `editor:${editor}`) : null;
  const opened = bound
    ? { _tag: "Success" as const, value: bound.project }
    : await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.openScratch,
        { environmentId, input: {} },
        options,
      );
  return opened;
}
/** Background jobs create and run ordinary chat turns without changing the visible route. */
export const modJobGateway: ModJobGateway = {
  async createThread(title, origin = captureAgentChatOrigin(), install) {
    const environmentId = readPrimaryEnvironmentId();
    if (!environmentId) return null;
    const editor = install?.editor;
    const background = install?.background === true;
    if (editor && !origin && !background) origin = lastEditorChat(environmentId, editor);
    const initial = install && !background ? installOrigin(origin, environmentId) : undefined;
    const opened = install?.project
      ? { _tag: "Success" as const, value: install.project }
      : await openAppProject(environmentId, editor);
    if (
      opened._tag === "Failure" ||
      (install &&
        (install.signal?.aborted ||
          (install.environmentId && environmentId !== install.environmentId) ||
          readPrimaryEnvironmentId() !== environmentId))
    )
      return null;
    const project = opened.value;
    const current = initial && installOrigin(origin, environmentId);
    const shell = current?.shell;
    if (
      install?.modelSelection &&
      initial?.shell &&
      shell &&
      shell.projectId === project.id &&
      shell.modelSelection.instanceId === install.modelSelection.instanceId &&
      shell.modelSelection.model === install.modelSelection.model &&
      shell.latestRun?.runId === initial.shell.latestRun?.runId &&
      !isRuntimeModeAbove(shell.runtimeMode, initial.ceiling)
    )
      return current.ref;
    const defaults = launcherThreadDefaults(project);
    let runtimeMode = defaults.runtimeMode;
    for (const ceiling of [initial?.ceiling, current?.ceiling]) {
      if (ceiling && isRuntimeModeAbove(runtimeMode, ceiling)) runtimeMode = ceiling;
    }
    const threadId = newThreadId();
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.create,
        {
          environmentId,
          input: {
            threadId,
            projectId: project.id,
            title,
            ...defaults,
            runtimeMode,
            ...(install?.modelSelection && { modelSelection: install.modelSelection }),
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
        },
        options,
      ),
    );
    if (install && (install.signal?.aborted || readPrimaryEnvironmentId() !== environmentId))
      return null;
    if (editor) {
      const key = scopedThreadKey({ environmentId, threadId });
      rememberAppLaunch(key, { editor });
      if (!background) {
        const saved = origin && readThreadLayout(origin.from);
        if (origin && saved && !saved.closed && !useLauncherThreads.getState().has(origin.from))
          visitThreadTabs(origin.from, saved);
        if (!origin) showThreadTab(key, `editor:${editor}`, true);
      }
    }
    if (!background) addAgentChatTab({ environmentId, threadId }, origin);
    return { environmentId, threadId };
  },
  async sendTurn(thread, text, context, install) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            ...(install?.commandId && { commandId: install.commandId }),

            ...(install?.modelSelection && { modelSelection: install.modelSelection }),
            ...(install?.requireIdle
              ? { dispatchMode: "start" as const, requireIdle: true }
              : install && !install.diagnostic
                ? { dispatchMode: "queue" as const }
                : {}),
            message: {
              messageId: install?.messageId ?? newMessageId(),
              role: "user",
              text,
              attachments: [],
              ...(context ? { context } : {}),
            },
            runtimeMode:
              readThreadShell({
                environmentId: pending.environmentId,
                threadId: pending.input.threadId,
              })?.runtimeMode ??
              (install && !install.diagnostic
                ? "approval-required"
                : appAtomRegistry.get(primaryServerSettingsAtom).defaultRuntimeMode),
            interactionMode: install?.diagnostic ? "plan" : "default",
            createdAt: new Date().toISOString(),
          },
        },
        options,
      ),
    );
  },
  async answer(thread, requestId, answers) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToUserInput,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            requestId: requestId as RuntimeRequestId,
            answers,
          },
        },
        options,
      ),
    );
  },
  async decide(thread, requestId, approve) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToApproval,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            requestId: requestId as RuntimeRequestId,
            decision: approve ? "accept" : "decline",
          },
        },
        options,
      ),
    );
  },
};

/** Call once the server is reachable; jobs a reload left without a conversation get one. */
export const resumeModJobs = () => resumeModJobChats(modJobStore, modJobGateway);
