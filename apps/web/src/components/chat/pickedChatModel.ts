import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  composerTargetKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { NO_PROVIDER_MODEL_SELECTION } from "../../providerInstances";
import type { ChatComposerHandle } from "./ChatComposer";

type PickerRef = {
  readonly current: {
    getSendContext: () => Pick<
      ReturnType<ChatComposerHandle["getSendContext"]>,
      "selectedModelSelection" | "multipleModelSelections" | "providerAvailable"
    >;
  } | null;
};
const composers = new Map<string, Set<PickerRef>>();

export function registerChatPicker(key: string, ref: PickerRef) {
  const views = composers.get(key) ?? new Set<PickerRef>();
  views.add(ref);
  composers.set(key, views);
  return () => {
    views.delete(ref);
    if (!views.size) composers.delete(key);
  };
}

function usableModel(pick: ModelSelection | undefined) {
  return pick && pick.instanceId !== NO_PROVIDER_MODEL_SELECTION.instanceId && pick.model.trim()
    ? pick
    : null;
}

function explicitPick(target: ComposerThreadTarget) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  if (!draft?.modelSelectionExplicit) return undefined;
  return draft.activeProvider
    ? usableModel(draft.modelSelectionByProvider[draft.activeProvider])
    : null;
}

function sameModel(left: ModelSelection, right: ModelSelection) {
  return left.instanceId === right.instanceId && left.model === right.model;
}

export function readPickedChatModel(
  target: ComposerThreadTarget,
  owner?: PickerRef,
): ModelSelection | null {
  const views = composers.get(composerTargetKey(target));
  if (!views || (owner && !views.has(owner))) return null;
  const pick = explicitPick(target);
  if (pick === null) return null;
  let selected = pick;
  for (const ref of owner ? [owner] : views) {
    const context = ref.current?.getSendContext();
    if (!context?.providerAvailable || context.multipleModelSelections !== null) return null;
    const current = usableModel(context.selectedModelSelection);
    if (!current || (selected && !sameModel(selected, current))) return null;
    selected = current;
  }
  return selected ?? null;
}

export function chatWriterInput(target: ScopedThreadRef) {
  const draftId = useComposerDraftStore.getState().getDraftIdByRef(target);
  const local = explicitPick(target);
  const pick =
    draftId || (local && composers.has(composerTargetKey(target)))
      ? readPickedChatModel(draftId ?? target)
      : local;
  // A saved chat without a local change uses the server's current selection.
  return {
    threadId: target.threadId,
    ...(pick === undefined ? {} : { pickedModelSelection: pick }),
  };
}
