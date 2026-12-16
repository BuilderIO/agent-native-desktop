import { currentAppSelection, type SelectedItem } from "@agent-native/shell";

// Only a mounted composer can supply context. Snapshot it before uploads or routing can change focus.
const mounted = new Map<string, SelectedItem>();
export function bindSelectedItem(scope: string, item: SelectedItem) {
  mounted.set(scope, item);
  return () => {
    if (mounted.get(scope) === item) mounted.delete(scope);
  };
}
export function selectedItemForSend(scope: string) {
  const item = mounted.get(scope);
  return item && currentAppSelection(item.key, scope) === item ? item : null;
}

export function hasSelectionChip(item: SelectedItem) {
  return Array.from(mounted.values()).includes(item);
}
