import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ModelSelection,
  type ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { type M, msg } from "gt-react-native";
import { appAtomRegistry } from "./atom-registry";
import { activeComposerDraftKey, getQueuedRunEdit, isQueuedRunEditSaving } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  addOwnThreadModelSave,
  releaseComposerDraftModelSelection,
  settleOwnThreadModelSave,
  updateComposerDraftSettings,
} from "./use-composer-drafts";
import { confirmedThreadModelSelection } from "./confirmedThreadModel";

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
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  const modelSelectionBase =
    confirmedThreadModelSelection(ref.environmentId, ref.threadId) ?? thread?.modelSelection;
  updateComposerDraftSettings(draftKey, {
    modelSelection,
    ...(draftKey === threadKey && modelSelectionBase ? { modelSelectionBase } : {}),
  });
  // Another instance replaces the live session, which may hold an open question; that pick
  // still waits for a sent message.
  const canSave =
    draftKey === threadKey &&
    thread?.modelSelection.instanceId === modelSelection.instanceId &&
    Boolean(readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope));
  if (canSave) addOwnThreadModelSave(threadKey, modelSelection);
  if (!canSave) return;
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // A settled save that did not land ends the pick; reconciliation releases it on a live match.
    settleOwnThreadModelSave(threadKey, modelSelection, result._tag === "Success");
    if (result._tag === "Failure") {
      releaseComposerDraftModelSelection(threadKey, modelSelection);
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg`This model pick was not saved. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    }
  });
}
