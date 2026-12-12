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

it("hides thread details and terminal controls when the Assistant header opts out", async () => {
  await using screen = await render(
    <PanelLayoutControls {...props()} showThreadPanelControl={false} showTerminalControl={false} />,
  );
  expect(screen.container.querySelector('[aria-label*="thread details" i]')).toBeNull();
  expect(screen.container.querySelector('[aria-label*="terminal" i]')).toBeNull();
});

it("offers only New chat and Close in the app's chat sidebar", async () => {
  let started = 0;
  let closed = 0;
  await using screen = await render(
    <PanelLayoutControls
      {...props()}
      showThreadPanelControl={false}
      showTerminalControl={false}
      showRightPanelControl={false}
      onNewChatBesideApp={() => {
        started += 1;
      }}
      onCloseChatBesideApp={() => {
        closed += 1;
      }}
    />,
  );
  const controls = screen.container.querySelector("[data-panel-layout-controls]")!;
  const buttons = [...controls.querySelectorAll("button")];
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "New chat",
    "Close chat sidebar",
  ]);
  expect(controls.getAttribute("data-chat-beside-app-controls")).toBe("true");
  buttons[0]!.click();
  buttons[1]!.click();
  expect(started).toBe(1);
  expect(closed).toBe(1);
});

it("keeps Close in the chat sidebar while omitting New chat on a fresh draft", async () => {
  await using screen = await render(
    <PanelLayoutControls
      {...props()}
      showThreadPanelControl={false}
      showTerminalControl={false}
      showRightPanelControl={false}
      onCloseChatBesideApp={() => {}}
    />,
  );
  expect(screen.container.querySelector('button[aria-label="New chat"]')).toBeNull();
  expect(screen.container.querySelector('button[aria-label="Close chat sidebar"]')).not.toBeNull();
});

it("offers no beside-app New chat in plain chat", async () => {
  await using screen = await render(<PanelLayoutControls {...props()} />);
  expect(screen.container.querySelector('button[aria-label="New chat"]')).toBeNull();
});
