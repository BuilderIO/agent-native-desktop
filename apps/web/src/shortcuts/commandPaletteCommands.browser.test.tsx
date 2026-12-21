import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import {
  dispatchCommandPalette,
  useCommandPaletteMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { useThemeEditorStore } from "../components/settings/themeEditorStore";
import { installCommandPaletteCommands } from "./commandPaletteCommands";

const keybindings = compileResolvedKeybindingsConfig([
  { key: "mod+k", command: "commandPalette.toggle" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle" },
  { key: "mod+u", command: "usage.open" },
]);

function MountedPalette() {
  useCommandPaletteMount();
  return null;
}

function setup() {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useThemeEditorStore.setState(useThemeEditorStore.getInitialState(), true);
}

describe("command palette shortcuts", () => {
  it("open the palette while it is mounted, keep it open on repeat, and it closes when it unmounts", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);

    const repeatEvent = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeatEvent);
    expect(repeatEvent.defaultPrevented).toBe(true);
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await screen.rerender(<div />);
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });
});

it("opens launcher shortcuts ahead of a focused editor without consuming composition or modified keys", async () => {
  setup();
  await using screen = await render(
    <>
      <MountedPalette />
      <input
        aria-label="Editor"
        defaultValue="Unsent"
        onKeyDown={(event) => event.stopPropagation()}
      />
    </>,
    { router: "/" },
  );
  using commands = new DisposableStack();
  commands.defer(installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }));
  const input = screen.getByRole("textbox");
  await input.click();
  for (const key of ["i", "p", "k"]) {
    const press = (options: KeyboardEventInit = {}) =>
      input.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          metaKey: true,
          key,
          ...options,
        }),
      );
    expect(press({ isComposing: true })).toBe(true);
    expect(press({ keyCode: 229 })).toBe(true);
    expect(press({ shiftKey: true })).toBe(true);
    expect(press({ altKey: true })).toBe(true);
    expect(useCommandPaletteStore.getState().open).toBe(false);
    expect(press()).toBe(false);
    expect(press({ repeat: true })).toBe(false);
    expect(useCommandPaletteStore.getState()).toMatchObject({ open: true, mode: "command" });
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
  }
  await expect.element(input).toHaveValue("Unsent");
});
