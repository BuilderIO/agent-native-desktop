// Only the host supplies app identity. Guests provide bounded, inert metadata, never commands.
export type AppSelection = {
  readonly id: string;
  readonly title: string;
  readonly documentId: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
};
export type SelectedItem = AppSelection & {
  readonly appId: string;
  readonly appName: string;
  readonly key: string;
};
export function readAppSelection(value: unknown): AppSelection | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  function field(v: unknown, max: number) {
    return typeof v === "string" && v.length <= max && !/[\p{Cc}\p{Cf}]/u.test(v) ? v.trim() : "";
  }
  const id = field(raw.id, 256),
    title = field(raw.title, 200),
    documentId = field(raw.documentId, 256),
    kind = field(raw.kind, 48);
  if (!id || !title || !documentId || !kind) return null;
  const metadata: Record<string, string | number | boolean> = {};
  if (raw.metadata !== undefined) {
    if (!raw.metadata || typeof raw.metadata !== "object" || Array.isArray(raw.metadata))
      return null;
    const entries = Object.entries(raw.metadata);
    if (entries.length > 12) return null;
    for (const [k, v] of entries) {
      if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(k)) return null;
      if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) metadata[k] = v;
      else if (typeof v === "string" && v.length <= 256) metadata[k] = v;
      else return null;
    }
  }
  return { id, title, documentId, kind, metadata };
}
// A document can be open with no selection. Null is an explicit start screen,
// undefined means the guest has not identified its context.
const contexts = new Map<string, { documentId: string | null; item: SelectedItem | null }>();
const highlights = new Map<string, SelectedItem>();
const suspendedHighlights = new Map<string, SelectedItem>();
// A composer remounts on a Recent switch. Keep its dismissal only for the lifetime of
// this selection, so clearing and reselecting even the same text creates a fresh attachment.
const dismissed = new WeakMap<SelectedItem, Set<string>>();
const listeners = new Set<() => void>();
export function subscribeAppSelection(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function currentAppSelection(key: string, scope?: string) {
  const item = highlights.get(key) ?? contexts.get(key)?.item ?? null;
  return item && scope !== undefined && dismissed.get(item)?.has(scope) ? null : item;
}

export function dismissAppSelection(item: SelectedItem, scope: string) {
  const scopes = dismissed.get(item) ?? new Set<string>();
  scopes.add(scope);
  dismissed.set(item, scopes);
  for (const listener of listeners) listener();
}

// A text range temporarily takes precedence over an app's selected object. Repeated pane
// snapshots must keep the same identity so they cannot restore a dismissed chip; hiding a
// retained pane suspends that identity until the guest clears or changes its highlight.
export function publishHighlightedText(
  key: string,
  appId: string,
  appName: string,
  value: string,
  options?: { readonly suspend?: boolean },
) {
  const text = value.slice(0, 2000).trim();
  const previous = highlights.get(key);
  if (!text) {
    if (options?.suspend) {
      if (!previous) return;
      suspendedHighlights.set(key, previous);
      highlights.delete(key);
    } else {
      suspendedHighlights.delete(key);
      if (!highlights.delete(key)) return;
    }
  } else {
    if (
      previous?.metadata.text === text &&
      previous.appId === appId &&
      previous.appName === appName
    ) {
      suspendedHighlights.delete(key);
      return;
    }
    const suspended = suspendedHighlights.get(key);
    suspendedHighlights.delete(key);
    if (
      suspended?.metadata.text === text &&
      suspended.appId === appId &&
      suspended.appName === appName
    ) {
      highlights.set(key, suspended);
    } else {
      const excerpt = text.replace(/\s+/g, " ");
      highlights.set(key, {
        appId,
        appName,
        key,
        kind: "text",
        id: "highlight",
        documentId: key,
        title: excerpt.length > 60 ? excerpt.slice(0, 59) + "…" : excerpt,
        metadata: { text },
      });
    }
  }
  for (const listener of listeners) listener();
}
export function currentAppDocument(key: string) {
  return contexts.get(key)?.documentId;
}
export function publishAppSelection(
  key: string,
  appId: string,
  appName: string,
  value: unknown,
  documentId?: string | null,
) {
  const selection = readAppSelection(value);
  const item = selection ? { ...selection, appId, appName, key } : null;
  const id = documentId === undefined ? item?.documentId : documentId;
  const next =
    id !== undefined && (!item || item.documentId === id) ? { documentId: id, item } : undefined;
  if (JSON.stringify(contexts.get(key)) === JSON.stringify(next)) return;
  if (next) contexts.set(key, next);
  else contexts.delete(key);
  for (const listener of listeners) listener();
}
