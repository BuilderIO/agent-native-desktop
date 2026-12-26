import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";

export type PhoneEditor = {
  readonly environmentId: EnvironmentId;
  readonly mac: string;
  readonly ready: boolean;
  readonly send: (prompt: string) => Promise<string | null>;
};

// Only a live, trusted app may supply an edit destination. Never infer one from a URL or the catalog.
const editors = new Map<string, PhoneEditor>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function registerPhoneEditor(baseUrl: string, editor: PhoneEditor) {
  editors.set(baseUrl, editor);
  emit();
  return () => {
    if (editors.get(baseUrl) === editor) {
      editors.delete(baseUrl);
      emit();
    }
  };
}
export const phoneEditor = (baseUrl?: string) => (baseUrl ? editors.get(baseUrl) : undefined);
export const usePhoneEditor = (baseUrl?: string) =>
  useSyncExternalStore(subscribe, () => phoneEditor(baseUrl));
