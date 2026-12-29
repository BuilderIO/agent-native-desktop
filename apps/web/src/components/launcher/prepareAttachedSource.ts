import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type EditorPrepareSourceRequest,
  type AppSettingRequest,
} from "@t3tools/contracts/agentNativeApps";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProject, readThreadShell } from "~/state/entities";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope } from "~/state/session";
import { prepareEditorSource, sourceEditor } from "./editorFeatureRequest";
import { activeEditorChat } from "./library";
import { hasSource, source } from "./sourceClient";
import { preparedSourceCheckout, preparedSourceWorkspace, rememberSourceDraft } from "./sourceTurn";

// An app has one managed checkout. Changing the foreground tab doesn't stop
// the previous provider from editing it.
const preparing = new Set<string>();
export function editorSourceBusy(id: string, ref: ScopedThreadRef) {
  return preparing.has(id) || otherChatActive(id, ref);
}
function otherChatActive(id: string, ref: ScopedThreadRef) {
  const prior = decisions.get(id);
  const owner = prior && "workspace" in prior.result ? parseScopedThreadKey(prior.thread) : null;
  if (
    owner &&
    owner.environmentId === ref.environmentId &&
    owner.threadId !== ref.threadId &&
    readThreadShell(owner)?.runtime?.activeRunId === prior?.run
  )
    return true;
  for (const [key, tabs] of useLauncherThreads.getState()) {
    if (!tabs.tabs.includes(`editor:${id}`)) continue;
    const other = parseScopedThreadKey(key);
    if (
      other?.environmentId === ref.environmentId &&
      other.threadId !== ref.threadId &&
      readThreadShell(other)?.runtime?.activeRunId
    )
      return true;
  }
  return false;
}

// Remember the decision for this message, including Cancel. A duplicate
// tool invocation must neither prompt again nor replace a clean baseline.
const decisions = new Map<
  string,
  {
    message: string;
    run: string;
    thread: string;
    result: { workspace: string; interruptedSave?: boolean } | { reason: string };
  }
>();

export function isScratchChatFolder(worktreePath: string, root: string) {
  const child = workspaceRelativeFilePath(worktreePath, root);
  return (
    !!child &&
    child !== "." &&
    !child.includes("/") &&
    worktreePath.length === root.length + 1 + child.length
  );
}

function attachedAppTurn(ref: ScopedThreadRef, appId: string, runId: AppSettingRequest["runId"]) {
  const key = scopedThreadKey(ref);
  const tab = useLauncherThreads.getState().get(key);
  return () => {
    const chat = readThreadShell(ref);
    if (
      !hasSource ||
      tab?.active !== "editor:" + appId ||
      useLauncherThreads.getState().get(key) !== tab ||
      appAtomRegistry.get(localEnvironmentIdAtom) !== ref.environmentId ||
      !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) ||
      chat?.runtime?.activeRunId !== runId ||
      (appId === "hex" && chat.source?.latestRunStopRequested) ||
      chat.linkOrigin ||
      chat.delegatedFrom ||
      chat.interactionMode !== "default" ||
      (chat.runtimeMode !== "auto" && chat.runtimeMode !== "full-access")
    )
      return null;
    if (chat.worktreePath) {
      const project = readProject({ environmentId: ref.environmentId, projectId: chat.projectId });
      if (!project?.isScratch || !isScratchChatFolder(chat.worktreePath, project.workspaceRoot))
        return null;
    }
    return chat;
  };
}

export async function setVisibleAppSetting(
  ref: ScopedThreadRef,
  input: AppSettingRequest,
  visible: () => boolean,
) {
  const { change, runId } = input;
  const attached = attachedAppTurn(ref, change.app, runId);
  const current = () => visible() && activeEditorChat() === change.app && !!attached();
  if (!current()) return false;
  const result =
    change.app === "hex"
      ? await source({ action: "setAppSetting", id: "hex", change }, undefined, current)
      : await source({ action: "setAppSetting", change });
  return result.applied === true && current();
}

export async function prepareAttachedSource(
  ref: ScopedThreadRef,
  input: EditorPrepareSourceRequest,
  visible: () => boolean,
) {
  const { appId, projectId, runId, messageId } = input;
  const attached = attachedAppTurn(ref, appId, runId);
  const key = scopedThreadKey(ref);
  const project = { environmentId: ref.environmentId, projectId };
  const root = readProject(project)?.workspaceRoot;
  // Setup can take minutes. Looking at another window or chat meanwhile is not a reason to drop
  // it: only the start needs this chat on screen, and later checks keep the turn's ownership.
  const current = () =>
    !!sourceEditor(appId) &&
    !!root &&
    readProject(project)?.workspaceRoot === root &&
    attached()?.projectId === projectId;
  if (!visible() || activeEditorChat() !== appId || !current()) return { reason: "stale" };
  if (editorSourceBusy(appId, ref)) return { reason: "busy" };
  const previous = decisions.get(appId);
  const checkout = preparedSourceCheckout(appId, ref.threadId);
  if (previous?.message === messageId && previous.run === runId && previous.thread === key) {
    if ("reason" in previous.result) return previous.result;
    return checkout === previous.result.workspace &&
      preparedSourceWorkspace(messageId, appId) === checkout
      ? previous.result
      : { reason: "stale" };
  }
  preparing.add(appId);
  try {
    // current() holds only in Auto or Full access, so setup runs without a prompt. The desktop
    // holds a prepare until the app's in-flight mod install finishes, and current() is checked
    // again once it returns. A refusal is a failed setup for this message, never a missing editor.
    const prepared = await prepareEditorSource(
      appId,
      current,
      checkout ?? undefined,
      undefined,
      true,
      key,
    ).catch(() => "failed" as const);
    if (typeof prepared === "string") {
      const result = { reason: prepared };
      decisions.set(appId, { message: messageId, run: runId, thread: key, result });
      return result;
    }
    if (!current() || otherChatActive(appId, ref) || !isAbsolutePath(prepared.workspace))
      return { reason: "stale" };
    await rememberSourceDraft(
      prepared.workspace,
      messageId,
      appId,
      prepared.baseline,
      ref.threadId,
    );
    if (!current()) return { reason: "stale" };
    const result = {
      workspace: prepared.workspace,
      ...(prepared.baseline.interruptedSave && { interruptedSave: true }),
    };
    decisions.set(appId, { message: messageId, run: runId, thread: key, result });
    return result;
  } finally {
    preparing.delete(appId);
  }
}
