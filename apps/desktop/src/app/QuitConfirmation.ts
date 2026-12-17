import * as Effect from "effect/Effect";

import { confirmUnsavedEditorsQuit, hasWatchedEditorWindows } from "../window/UnsavedEditors.ts";

type ForcedQuitSource = "update" | "system";

type QuitOwner = {
  /** Null means nothing to ask; false means the person cancelled the quit. */
  confirm(): Promise<boolean> | null;
  /** Work a confirmed quit waits for with its windows hidden, handed out once; null means none. */
  hold(): Promise<void> | null;
  prepareForcedQuit?(source: ForcedQuitSource): Promise<void> | undefined;
  cancelForcedQuit?(): Promise<void> | undefined;
};

let owner: QuitOwner | null = null;

/** One owner asks before quitting; today that is the meeting recorder. */
export function setQuitConfirmation(next: QuitOwner): () => void {
  owner = next;
  return () => {
    if (owner === next) owner = null;
  };
}

/** Asks the owner first; only once it approves, whether any open editor still has unsaved changes. */
export function confirmQuit(): Promise<boolean> | null {
  const asking = owner ? owner.confirm() : null;
  if (!asking) return confirmUnsavedEditorsQuit();
  if (!hasWatchedEditorWindows()) return asking;
  return asking.then((approved) => (approved ? (confirmUnsavedEditorsQuit() ?? true) : false));
}

export function holdQuit(): Promise<void> | null {
  return owner ? owner.hold() : null;
}

export const prepareForcedQuit = (source: ForcedQuitSource) =>
  Effect.promise(async () => {
    await owner?.prepareForcedQuit?.(source);
  }).pipe(Effect.timeoutOption("20 seconds"));

export const cancelForcedQuit = Effect.promise(async () => {
  await owner?.cancelForcedQuit?.();
}).pipe(Effect.timeoutOption("20 seconds"), Effect.ignoreCause);
