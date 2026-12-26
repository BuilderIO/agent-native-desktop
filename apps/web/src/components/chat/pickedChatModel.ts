import type { ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import {
  composerTargetKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { ChatComposerHandle } from "./ChatComposer";
import { readThreadShell } from "../../state/entities";

type Picker = {
  getAttachmentTargetKey: () => string;
  getSendContext: () => Pick<
    ReturnType<ChatComposerHandle["getSendContext"]>,
    "selectedModelSelection" | "multipleModelSelections" | "providerAvailable"
  >;
};
const composers = new Map<string, Set<() => Picker | null>>();

export function registerChatPicker(key: string, ref: { readonly current: Picker | null }) {
  const views = composers.get(key) ?? new Set<() => Picker | null>();
  const current = () => ref.current;
  views.add(current);
  composers.set(key, views);
  return () => {
    views.delete(current);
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

export function readPickedChatModel(target: ComposerThreadTarget): ModelSelection | null {
  const key = composerTargetKey(target);
  const views = composers.get(key);
  if (views?.size !== 1) return null;
  const [current] = views;
  const composer = current?.();
  if (!composer || composer.getAttachmentTargetKey() !== key) return null;
  const {
    providerAvailable,
    multipleModelSelections,
    selectedModelSelection: selected,
  } = composer.getSendContext();
  if (!providerAvailable || multipleModelSelections !== null) return null;
  // The draft changes synchronously, before React publishes the new picker handle.
  const pick = explicitPick(target);
  if (
    pick !== undefined &&
    (pick?.instanceId !== selected.instanceId || pick.model !== selected.model)
  )
    return null;
  return selected;
}

export function chatWriterInput(target: ScopedThreadRef) {
  // The sidebar also acts on closed chats, which have no mounted picker.
  const pick = composers.has(composerTargetKey(target))
    ? readPickedChatModel(target)
    : explicitPick(target);
  return {
    threadId: target.threadId,
    pickedModelSelection:
      pick === undefined ? (readThreadShell(target)?.modelSelection ?? null) : pick,
  };
}
