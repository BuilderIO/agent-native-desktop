import type { EnvironmentId, SpeechCleanupScope } from "@t3tools/contracts";
import { createContext, useContext } from "react";

type ReadCleanupScope = (environmentId: EnvironmentId) => SpeechCleanupScope | null;

// A field rendered without its owner cannot assume it is outside chat.
export const SpeechCleanupContext = createContext<ReadCleanupScope>(() => null);

export function useSpeechCleanupScope() {
  return useContext(SpeechCleanupContext);
}

export const outsideChat: ReadCleanupScope = () => ({ kind: "outsideChat" });
