import { useSyncExternalStore } from "react";

/**
 * Whether a chat message carries what the app on screen shows. The page is private to the person
 * using it, so it goes out only while the scope chip is on screen and still included; removing
 * the chip sends plain text. The key is the thread's companion key plus the app, so switching
 * apps starts included again.
 */
const excluded = new Set<string>();
const shown = new Map<string, number>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

const scopeKey = (key: string, baseUrl: string) => `${key}\u0000${baseUrl}`;

export function setAppScopeIncluded(key: string, baseUrl: string, included: boolean) {
  const id = scopeKey(key, baseUrl);
  if (included === !excluded.has(id)) return;
  if (included) excluded.delete(id);
  else excluded.add(id);
  emit();
}

/** A chip registers while a person can see it; it is the only thing that lets the page go out. */
export function registerAppScopeChip(key: string, baseUrl: string): () => void {
  const id = scopeKey(key, baseUrl);
  shown.set(id, (shown.get(id) ?? 0) + 1);
  emit();
  return () => {
    const count = (shown.get(id) ?? 1) - 1;
    if (count <= 0) shown.delete(id);
    else shown.set(id, count);
    emit();
  };
}

export const appScopeSendsContext = (key: string, baseUrl: string) => {
  const id = scopeKey(key, baseUrl);
  return shown.has(id) && !excluded.has(id);
};

export function useAppScopeIncluded(key: string, baseUrl: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => !excluded.has(scopeKey(key, baseUrl)),
  );
}

const MAX_LABEL = 80;

/**
 * Runs in the app's page: the label of the item the person has selected, found the way the screen
 * reader marks `[selected]` rows. Read-only; it returns text and never touches the page.
 */
export const APP_SELECTION_EXPRESSION = String.raw`(function () {
  var el = document.querySelector('[aria-selected="true"], [aria-current="true"], [data-selected="true"], [data-highlighted="true"]');
  if (!el || el.closest('[hidden], [aria-hidden="true"], [inert]')) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable) return null;
  return String(el.getAttribute("aria-label") || el.innerText || "");
})()`;

/** The selected item's label as the chip shows it: one clean line, or null when there is none. */
export function selectionLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (label.length === 0) return null;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}
