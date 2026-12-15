import "~/index.css";
import type { ShellAppEntry } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { AppPanePicker } from "./AppPanePicker";
import { activeEditor, setEditor, setPickerOpen, useLibrary } from "./library";
import { useSideToolBridge } from "./sideTools";

const entry = (appId: string, displayName: string): ShellAppEntry => ({
  appId,
  profileId: `profile-${appId}`,
  displayName,
  url: `https://${appId}.example.invalid/`,
  description: "",
  workspaceId: "workspace",
  workspaceName: "Workspace",
  source: "workspace-app",
  capabilities: [],
});
const entries = vi.hoisted(() => ({ current: [] as ShellAppEntry[] }));
const openWorkspaceApp = vi.hoisted(() => vi.fn(async () => {}));
const hideWorkspaceApp = vi.hoisted(() => vi.fn());

// Keep this workspace-only fixture independent of editors installed by other suites.
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  editors: [],
}));
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: false, source: vi.fn() }));
vi.mock("@agent-native/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-native/shell")>()),
  useWorkspaceAppEntries: () => entries.current,
  openWorkspaceApp,
  hideWorkspaceApp,
}));
vi.mock("~/hooks/useThreadRouteTarget", () => ({ useThreadRouteTarget: () => ({}) }));

const toolsRan = vi.hoisted(() => vi.fn());

/** Stands in for the chat that owns the right panel. */
function Chat({ ready }: { readonly ready: boolean }) {
  useSideToolBridge({
    offered: { browser: true, terminal: true, "side-chat": false, device: true },
    ready,
    open: {
      browser: () => toolsRan("browser"),
      terminal: () => toolsRan("terminal"),
      "side-chat": () => toolsRan("side-chat"),
      device: () => toolsRan("device"),
    },
  });
  return null;
}

function Picker({ onDismiss }: { readonly onDismiss: () => void }) {
  const { pickerOpen } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      {pickerOpen ? <AppPanePicker onDismiss={onDismiss} /> : null}
    </GTProvider>
  );
}

it("opens a workspace app in the right pane and closes itself", async () => {
  entries.current = [entry("mail", "Mail"), entry("browser", "Browser app")];
  const onDismiss = vi.fn();
  await using screen = await render(<Picker onDismiss={onDismiss} />);
  await act(() => setPickerOpen(true));
  await expect.element(screen.getByRole("button", { name: "Mail" })).toHaveFocus();
  // The legacy Browser app never shows; the native Browser is a side tool.
  await expect.element(screen.getByText("Browser app")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Mail" }).click();
  expect(openWorkspaceApp).toHaveBeenCalledWith(entries.current[0], "panel", { persist: false });
  expect(onDismiss).toHaveBeenCalledOnce();
  await expect.element(screen.getByRole("button", { name: "Mail" })).not.toBeInTheDocument();
});

it("limits the list until Show all", async () => {
  entries.current = Array.from({ length: 10 }, (_, i) => entry(`app${i}`, `App ${i}`));
  await using screen = await render(<Picker onDismiss={vi.fn()} />);
  await act(() => setPickerOpen(true));
  await expect.element(screen.getByRole("button", { name: "App 7" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "App 8" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Show all (10)" }).click();
  await expect.element(screen.getByRole("button", { name: "App 9" })).toBeVisible();
});

it("lists only the side tools the chat offers and opens one once its panel is ready", async () => {
  entries.current = [entry("mail", "Mail")];
  const onDismiss = vi.fn();
  const gt = (node: React.ReactNode) => (
    <GTProvider translations={{ en: {} }} locale="en">
      {node}
    </GTProvider>
  );
  const view = await render(<Picker onDismiss={onDismiss} />);
  await using screen = view;
  await act(() => setPickerOpen(true));
  await expect.element(screen.getByRole("list", { name: "Tools" })).not.toBeInTheDocument();

  await screen.rerender(
    <>
      <Picker onDismiss={onDismiss} />
      {gt(<Chat ready={false} />)}
    </>,
  );
  const tools = screen.getByRole("list", { name: "Tools" });
  await expect.element(tools.getByRole("button")).toHaveLength(3);
  await expect.element(screen.getByRole("button", { name: "Side chat" })).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Terminal" }).click();
  expect(hideWorkspaceApp).toHaveBeenCalled();
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(toolsRan).not.toHaveBeenCalled();

  await screen.rerender(
    <>
      <Picker onDismiss={onDismiss} />
      {gt(<Chat ready />)}
    </>,
  );
  expect(toolsRan).toHaveBeenCalledExactlyOnceWith("terminal");
});

it("dismisses on Escape and leaves the pane when the active tab changes", async () => {
  entries.current = [entry("mail", "Mail")];
  const onDismiss = vi.fn();
  await using screen = await render(<Picker onDismiss={onDismiss} />);
  await act(() => setPickerOpen(true));
  await expect.element(screen.getByRole("button", { name: "Mail" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(onDismiss).toHaveBeenCalledOnce();
  await act(() => setEditor("figcraft"));
  expect(activeEditor()).toBe("figcraft");
  await expect.element(screen.getByRole("button", { name: "Mail" })).not.toBeInTheDocument();
  await act(() => setEditor(null));
});
