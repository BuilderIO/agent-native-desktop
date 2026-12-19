import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { getWorkspaceFocusRequestVersion, startWorkspaceFocus } from "../../lib/workspaceFocus";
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

it("disables New chat beside an app while the column already shows a blank chat", async () => {
  let started = 0;
  await using screen = await render(
    <PanelLayoutControls
      {...props()}
      showThreadPanelControl={false}
      showTerminalControl={false}
      showRightPanelControl={false}
      newChatBesideAppDisabled
      onNewChatBesideApp={() => {
        started += 1;
      }}
      onCloseChatBesideApp={() => {}}
    />,
  );
  const compose = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="New chat"]',
  )!;
  expect(compose.disabled).toBe(true);
  compose.click();
  expect(started).toBe(0);
  expect(
    screen.container.querySelector<HTMLButtonElement>('button[aria-label="Close chat sidebar"]')!
      .disabled,
  ).toBe(false);
});

it("reopens a hidden app pane from the chat header without offering a second close", async () => {
  let opened = 0;
  await using screen = await render(
    <PanelLayoutControls
      {...props()}
      showThreadPanelControl={false}
      showTerminalControl={false}
      showRightPanelControl={false}
      onNewChatBesideApp={() => {}}
      onOpenAppPane={() => {
        opened += 1;
      }}
    />,
  );
  const controls = screen.container.querySelector("[data-panel-layout-controls]")!;
  expect([...controls.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(
    ["New chat", "Open app pane"],
  );
  controls.querySelector<HTMLButtonElement>("[data-open-app-pane]")!.click();
  expect(opened).toBe(1);
});

function Workspace() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div data-workspace-area="composer">
        <input aria-label="Message main thread" />
      </div>
      <PanelLayoutControls
        showThreadPanelControl={false}
        showTerminalControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={open}
        rightPanelShortcutLabel={null}
        onToggleTerminal={() => {}}
        onToggleThreadPanel={() => {}}
        onToggleRightPanel={() => setOpen((value) => !value)}
      />
      {open ? (
        <div data-workspace-area="panel">
          <input aria-label="Message side chat" />
        </div>
      ) : null}
    </div>
  );
}

describe("PanelLayoutControls right panel toggle", () => {
  it("focuses the chat composer when a click closes the panel from inside it", async () => {
    using _focus = {
      [Symbol.dispose]: startWorkspaceFocus({ subscribe: () => () => {} } as never),
    };
    await using screen = await render(<Workspace />);
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));

    await userEvent.click(screen.getByRole("button", { name: "Toggle right panel" }));

    await expect
      .element(screen.getByRole("textbox", { name: "Message main thread" }))
      .toHaveFocus();
  });

  it("keeps focus on the toggle when a keyboard close follows a press released off it", async () => {
    using _focus = {
      [Symbol.dispose]: startWorkspaceFocus({ subscribe: () => () => {} } as never),
    };
    await using screen = await render(<Workspace />);
    const toggle = screen.getByRole("button", { name: "Toggle right panel" });
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));
    await act(() =>
      toggle.element().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(toggle).toHaveFocus();

    const focusRequests = getWorkspaceFocusRequestVersion();

    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("textbox", { name: "Message side chat" }))
      .not.toBeInTheDocument();
    expect(getWorkspaceFocusRequestVersion()).toBe(focusRequests);
    await expect.element(toggle).toHaveFocus();
  });
});
