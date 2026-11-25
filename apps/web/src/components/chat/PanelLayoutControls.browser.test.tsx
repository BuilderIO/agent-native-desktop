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

// Steve 11/24 (S2): the chat column beside an open app has its own New chat at the top right.
it("offers New chat as the top-right control of the chat pane beside an open app", async () => {
  let started = 0;
  await using screen = await render(
    <PanelLayoutControls
      {...props()}
      showRightPanelControl={false}
      onNewChatBesideApp={() => {
        started += 1;
      }}
    />,
  );
  const controls = screen.container.querySelector("[data-panel-layout-controls]")!;
  const newChat = controls.querySelector<HTMLButtonElement>('button[aria-label="New chat"]');
  expect(newChat).not.toBeNull();
  expect(controls.lastElementChild?.contains(newChat)).toBe(true);
  newChat!.click();
  expect(started).toBe(1);
});

it("offers no beside-app New chat in plain chat", async () => {
  await using screen = await render(<PanelLayoutControls {...props()} />);
  expect(screen.container.querySelector('button[aria-label="New chat"]')).toBeNull();
});
