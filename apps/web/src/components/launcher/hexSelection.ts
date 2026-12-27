import {
  currentAppSelection,
  publishHighlightedText,
  type SelectedItem,
} from "@agent-native/shell";
import { source } from "./sourceClient";

// Keep the live process binding out of the text and the provider context.
const owners = new WeakMap<SelectedItem, number>();

export function attachHexSelection(scope: string, text: string, pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !text.trim()) return false;
  const key = "native:hex:" + scope;
  publishHighlightedText(key, "hex", "Hex", text);
  const item = currentAppSelection(key, scope);
  if (!item || item.appId !== "hex" || item.metadata.text !== text) {
    publishHighlightedText(key, "hex", "Hex", "");
    return false;
  }
  owners.set(item, pid);
  return true;
}

export async function hexSelectionCurrent(
  scope: string,
  item: SelectedItem,
  read = () => source({ action: "nativeSelection", id: "hex" }),
) {
  const pid = owners.get(item);
  if (!pid || item.key !== "native:hex:" + scope || currentAppSelection(item.key, scope) !== item)
    return false;
  const reply = await read().catch(() => null);
  return (
    reply?.nativeSelectionPid === pid &&
    reply.nativeSelectedText === item.metadata.text &&
    currentAppSelection(item.key, scope) === item
  );
}
