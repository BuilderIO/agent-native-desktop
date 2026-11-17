import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { PanelLayoutControls } from "./PanelLayoutControls";

function props(overrides: Partial<Parameters<typeof PanelLayoutControls>[0]> = {}) {
  return {
    terminalAvailable: true,
    terminalOpen: false,
    terminalShortcutLabel: null,
    threadPanelOpen: false,
    threadPanelPresentation: "inline" as const,
    threadPanelShortcutLabel: null,
    rightPanelAvailable: true,
    rightPanelOpen: false,
    rightPanelShortcutLabel: null,
    onToggleTerminal: () => {},
    onToggleThreadPanel: () => {},
    onToggleRightPanel: () => {},
    ...overrides,
  };
}

it("offers the right-panel control in plain chat", async () => {
  await using screen = await render(<PanelLayoutControls {...props()} />);
  expect(screen.container.querySelector('[aria-label*="right panel" i]')).not.toBeNull();
});

it("renders no right-panel control for the chat pane beside an open app", async () => {
  await using screen = await render(
    <PanelLayoutControls {...props()} showRightPanelControl={false} />,
  );
  expect(screen.container.querySelector('[aria-label*="right panel" i]')).toBeNull();
});
