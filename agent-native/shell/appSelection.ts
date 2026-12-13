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
const items = new Map<string, SelectedItem>();
const listeners = new Set<() => void>();
export function subscribeAppSelection(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function currentAppSelection(key: string) {
  return items.get(key) ?? null;
}
export function publishAppSelection(key: string, appId: string, appName: string, value: unknown) {
  const selection = readAppSelection(value);
  const next = selection ? { ...selection, appId, appName, key } : null;
  if (JSON.stringify(currentAppSelection(key)) === JSON.stringify(next)) return;
  if (next) items.set(key, next);
  else items.delete(key);
  for (const listener of listeners) listener();
}
