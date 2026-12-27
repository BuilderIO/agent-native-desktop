import { expect, it, vi } from "vite-plus/test";
import { currentAppSelection, publishHighlightedText } from "@agent-native/shell";
import { attachHexSelection, hexSelectionCurrent } from "./hexSelection";

it("rejects a closed, replaced, deselected or retargeted guest and stale replies", async () => {
  const read = vi.fn();
  const scope = "chat-hex";
  const key = "native:hex:" + scope;
  const text = "Synthetic phrase";
  const ok = { nativeSelectedText: text, nativeSelectionPid: 22 };
  expect(attachHexSelection(scope, text, 22)).toBe(true);
  const selection = currentAppSelection(key, scope)!;
  expect(selection.metadata).toEqual({ text });
  read.mockResolvedValue(ok);
  expect(await hexSelectionCurrent("other-chat", selection, read)).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(await hexSelectionCurrent(scope, selection, read)).toBe(true);
  for (const reply of [
    {},
    { ...ok, nativeSelectionPid: 23 },
    { ...ok, nativeSelectedText: "" },
    { ...ok, nativeSelectedText: "Changed" },
  ]) {
    read.mockResolvedValueOnce(reply);
    expect(await hexSelectionCurrent(scope, selection, read)).toBe(false);
  }
  const pending = Promise.withResolvers<typeof ok>();
  read.mockReturnValueOnce(pending.promise);
  const result = hexSelectionCurrent(scope, selection, read);
  publishHighlightedText(key, "hex", "Hex", "");
  pending.resolve(ok);
  expect(await result).toBe(false);
  expect(currentAppSelection(key, scope)).toBeNull();
});

it("leaves no chip or context after the store truncates or trims a selection", () => {
  const scope = "invalid-hex";
  for (const text of [" spaced ", "x".repeat(2001)]) {
    expect(attachHexSelection(scope, text, 22)).toBe(false);
    expect(currentAppSelection("native:hex:" + scope, scope)).toBeNull();
  }
});
