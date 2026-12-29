import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { SpeechCleanupScope } from "@t3tools/contracts/speech";
import { createContext, useContext } from "react";

export type CleanupOwner =
  | { readonly kind: "chat"; readonly threadId: ThreadId }
  | { readonly kind: "draft"; readonly draftKey: string; readonly projectId: ProjectId | null }
  | { readonly kind: "outsideChat" };

export type CleanupTarget = {
  readonly owner: CleanupOwner;
  readonly readModel?: () => ModelSelection | null;
};

export type ReadCleanupScope = (environmentId: EnvironmentId) => CleanupTarget | null;

// A field rendered without its owner cannot assume it is outside chat.
export const SpeechCleanupContext = createContext<ReadCleanupScope>(() => null);

export function useSpeechCleanupScope() {
  return useContext(SpeechCleanupContext);
}

export const outsideChat: ReadCleanupScope = () => ({ owner: { kind: "outsideChat" } });

/** The owner must stay the same, but the picker may become available or change before Retry. */
export function resolveCleanupScope(
  origin: CleanupOwner,
  current: CleanupTarget | null,
): SpeechCleanupScope | null {
  if (!current) return null;
  const { owner } = current;
  switch (origin.kind) {
    case "outsideChat":
      return owner.kind === "outsideChat" ? owner : null;
    case "chat": {
      if (owner.kind !== "chat" || owner.threadId !== origin.threadId) return null;
      const modelSelection = current.readModel?.();
      return modelSelection ? { ...owner, modelSelection } : null;
    }
    case "draft": {
      if (
        owner.kind !== "draft" ||
        owner.draftKey !== origin.draftKey ||
        owner.projectId !== origin.projectId
      ) {
        return null;
      }
      const modelSelection = current.readModel?.();
      return modelSelection ? { kind: "draft", projectId: owner.projectId, modelSelection } : null;
    }
  }
}
