import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { type M, msg } from "gt-react-native";
import { appAtomRegistry } from "./atom-registry";
import { activeComposerDraftKey, getQueuedRunEdit, isQueuedRunEditSaving } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  beginThreadModelSave,
  getComposerDraftSnapshot,
  settleThreadModelSave,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

/** Sets an existing thread's pick on the thread, so any next turn runs on it. */
export function selectThreadModel(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  modelSelection: ModelSelection,
  m: M,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const draftKey = activeComposerDraftKey(
    threadKey,
    ref.draftKey ?? threadKey,
    getQueuedRunEdit(threadKey),
  );
  if (draftKey !== threadKey && isQueuedRunEditSaving(threadKey)) return;
  // Its own object, so an older reply for an equal pick cannot settle this one.
  const ownModelSelection = { ...modelSelection };
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  updateComposerDraftSettings(draftKey, { modelSelection: ownModelSelection });
  // Another instance replaces the live session, which may hold an open question; that pick
  // still waits for a sent message.
  const canSave =
    draftKey === threadKey &&
    thread?.modelSelection.instanceId === ownModelSelection.instanceId &&
    Boolean(readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope));
  if (canSave) beginThreadModelSave(threadKey, ownModelSelection);
  if (!canSave) return;
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, modelSelection: ownModelSelection },
    },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // A failed save never removes the pick; it is released when the live chat shows it.
    settleThreadModelSave(threadKey, ownModelSelection);
    if (
      result._tag === "Failure" &&
      !isAtomCommandInterrupted(result) &&
      getComposerDraftSnapshot(threadKey).modelSelection === ownModelSelection
    ) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg`The chat hasn't switched to this model yet. Your next message will still use it. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    }
  });
}
