import { GTProvider } from "gt-react";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useNavigateToLauncher } from "../hooks/useNavigateToLauncher";
import { dispatchMenuAction, registerMenuAction } from "../shortcuts/dispatcher";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { LauncherSurface } from "./launcher/LauncherSurface";
import { TooltipProvider } from "./ui/tooltip";
import "~/index.css";
import { acquire, closeEditor, removeEditor, setEditor, useLibrary } from "./launcher/library";

import { setLauncherPreview } from "../lib/appLauncher";

function enableLauncher() {
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  setLauncherPreview(true);
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    },
  };
}
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

function Shell() {
  const home = useNavigateToLauncher();
  const { active } = useLibrary();
  return (
    <AppSidebarLayout>
      <button type="button" onClick={() => void home()}>
        Return home
      </button>
      <output>{active ?? "No editor"}</output>
    </AppSidebarLayout>
  );
}

it("switches the home sidebar live without reopening the client", async () => {
  await page.viewport(1280, 800);
  using _launcher = enableLauncher();
  await using screen = await render(<Shell />, { router: "/" });
  const sidebar = () => screen.container.querySelector("[data-app-sidebar]");
  expect(sidebar()).toBeNull();
  await act(() => setLauncherPreview(false));
  expect(sidebar()).not.toBeNull();
  await act(() => setLauncherPreview(true));
  expect(sidebar()).toBeNull();
});

it("returns from a split chat to Apps, restores the sidebar in chat, and opens Providers from Home", async () => {
  using _launcher = enableLauncher();
  await page.viewport(1280, 800);
  await using screen = await render(<Shell />, { router: "/?newThread=true" });
  const sidebar = () => screen.container.querySelector("[data-app-sidebar]");
  expect(sidebar()).not.toBeNull();
  await act(() => setEditor("excalidraw", true));
  expect(sidebar()).toBeNull();
  await screen.getByRole("button", { name: "Return home" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.href).toBe("/"));
  expect(sidebar()).toBeNull();
  await expect.element(screen.getByText("No editor")).toBeVisible();
  await act(async () => {
    await screen.router!.navigate({ to: "/", search: { newThread: true } });
  });
  expect(sidebar()).not.toBeNull();
  await screen.getByRole("button", { name: "Return home" }).click();
  await vi.waitFor(() => expect(sidebar()).toBeNull());
  dispatchMenuAction("open-settings");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/providers"),
  );
});

it("keeps unsaved guest content and a grid mod alive across Chat, Apps and reopen", async () => {
  using _launcher = enableLauncher();
  const app = {
    id: "test-sketch",
    name: "Sketch fixture",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  await page.viewport(1280, 800);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSidebarLayout>
          <LauncherSurface>
            <button type="button" className="fixed top-0 right-0 z-50 h-12 w-36">
              Thread controls
            </button>
            <button type="button" onClick={() => void acquire(app, "open")}>
              Open sketch
            </button>
          </LauncherSurface>
        </AppSidebarLayout>
      </TooltipProvider>
    </GTProvider>,
  );
  const unregister = registerMenuAction("chat.new", () => {
    void screen.router!.navigate({ to: "/", search: { newThread: true } });
  });
  try {
    const open = screen.getByRole("button", { name: "Open sketch" });
    await open.click();
    const frame = screen.container.querySelector("iframe");
    const document = frame!.contentDocument!;
    const draft = document.createElement("input");
    draft.value = "Unsaved sketch";
    document.body.append(draft);

    await screen.getByRole("button", { name: "Mods" }).click();
    await screen.getByRole("switch", { name: "Alignment grid" }).click();
    const tools = screen.getByRole("group", { name: "Design tools" });
    await expect.element(tools).toBeVisible();
    await act(() => setLauncherPreview(false));
    await expect.element(open).toBeVisible();
    await act(() => setLauncherPreview(true));
    await expect.element(tools).toBeVisible();
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    await vi.waitFor(() => expect(screen.router?.state.location.search.newThread).toBe(true));
    const hide = screen.getByRole("button", { name: "Hide chat" });
    await expect.element(hide).toBeVisible();
    const controls = screen.getByRole("button", { name: "Thread controls" });
    expect(controls.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      frame!.getBoundingClientRect().left,
    );
    await hide.click();
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    await screen.getByRole("button", { name: "Apps", exact: true }).click();
    await expect.element(open).toBeVisible();
    await open.click();
    await expect.element(tools).toBeVisible();
    expect(
      screen.container.querySelector("iframe")?.contentDocument?.querySelector("input")?.value,
    ).toBe("Unsaved sketch");
  } finally {
    unregister();
    await act(async () => {
      closeEditor(app.id);
      await removeEditor(app);
    });
  }
});
