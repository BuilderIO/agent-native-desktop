import type { ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import {
  composerTargetKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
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

function explicitPick(target: ComposerThreadTarget) {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  if (!draft?.modelSelectionExplicit) return undefined;
  return draft.activeProvider
    ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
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
    if (!context || context.multipleModelSelections !== null) return null;
    const current = context.selectedModelSelection;
    if (selected && !sameModel(selected, current)) return null;
    selected = current;
  }
  return selected ?? null;
}

export function chatWriterInput(target: ScopedThreadRef) {
  const draftId = useComposerDraftStore.getState().getDraftIdByRef(target);
  const pick = draftId ? readPickedChatModel(draftId) : explicitPick(target);
  // A saved chat without a local change uses the server's current selection.
  return {
    threadId: target.threadId,
    ...(pick === undefined ? {} : { pickedModelSelection: pick }),
  };
}
