import { describe, expect, it, vi } from "vite-plus/test";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { resolveShortcutCommand } from "./keybindings";
import * as editableFocus from "./lib/editableFocus";

function setupFocus() {
  const editor = new EventTarget();
  const other = new EventTarget();
  vi.stubGlobal("document", { activeElement: editor });
  const focus = vi
    .spyOn(editableFocus, "isEditableFocused")
    .mockImplementation((target) => target === editor);
  return {
    editor,
    other,
    [Symbol.dispose]() {
      focus.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

function keydown(target?: EventTarget) {
  return {
    key: "k",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...(target ? { target } : {}),
  };
}

function bindings(command: KeybindingCommand, when = "!editableFocus") {
  return compileResolvedKeybindingsConfig([{ key: "mod+k", command, when }]);
}

it.each([
  { focused: "embedded app content", insideApp: true, header: false, command: null },
  { focused: "chat composer", insideApp: false, header: false, command: "commandPalette.toggle" },
  { focused: "app pane header", insideApp: true, header: true, command: "commandPalette.toggle" },
])("routes Cmd+K with focus in $focused", ({ insideApp, header, command }) => {
  using _focus = setupFocus();
  class FocusTarget extends EventTarget {
    closest(selector: string) {
      return (selector === "[data-workspace-app]" ? insideApp : header) ? this : null;
    }
  }
  vi.stubGlobal("Element", FocusTarget);
  const event = { ...keydown(new FocusTarget()), ctrlKey: false, metaKey: true };
  expect(
    resolveShortcutCommand(event, bindings("commandPalette.toggle", "true"), {
      platform: "MacIntel",
    }),
  ).toBe(command);
});

describe("editable shortcut conditions", () => {
  it.each(["commandPalette.toggle"] as const)(
    "honors !editableFocus for %s without a caller-provided focus context",
    (command) => {
      using focus = setupFocus();
      const rules = bindings(command);

      expect(
        resolveShortcutCommand(keydown(focus.editor), rules, {
          platform: "Linux",
          context: { terminalFocus: false },
        }),
      ).toBeNull();
      expect(resolveShortcutCommand(keydown(focus.other), rules, { platform: "Linux" })).toBe(
        command,
      );
    },
  );

  it("keeps shortcuts without an editable-focus condition active while editing", () => {
    using focus = setupFocus();
    expect(
      resolveShortcutCommand(keydown(focus.editor), bindings("commandPalette.toggle", "true"), {
        platform: "Linux",
      }),
    ).toBe("commandPalette.toggle");
  });
});
