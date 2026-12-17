import { workspaceAppName } from "@agent-native/shell/appNames";
import { expect, it, vi } from "vite-plus/test";
import { cloneElement, type ReactElement } from "react";
import "../index.css";
import { render } from "../../test/render";

// Import through the package alias so the app's tsconfig project never pulls shell sources in.
const { WorkspaceAppRail, appPinKey, getPinnedAppKeys, setPinnedApps, workspaceAppEntries } =
  await import("@agent-native/shell");

// Puts each tooltip's text on its control, so the test can read what hovering would show.
const tooltipOnControl = (label: string, control: ReactElement) =>
  cloneElement(control as ReactElement<{ "data-tooltip"?: string }>, { "data-tooltip": label });

it("orders the rail as New chat, Search, the host's actions, Chats, the app marks, then Settings", async () => {
  const onNewChat = vi.fn();
  await using screen = await render(
    <WorkspaceAppRail
      onOpen={() => {}}
      onNewChat={onNewChat}
      onSearch={() => {}}
      onChats={() => {}}
      onSettings={() => {}}
      extraActions={
        <>
          <button type="button" aria-label="Assistant" />
          <button type="button" aria-label="Plugins" />
        </>
      }
      renderTooltip={tooltipOnControl}
    />,
  );
  const rail = screen.container.querySelector<HTMLElement>('[data-slot="collapsed-app-rail"]')!;
  const labels = [...rail.querySelectorAll<HTMLElement>("button")].map((button) =>
    button.hasAttribute("data-app-id") ? "app" : button.getAttribute("aria-label"),
  );
  const firstApp = labels.indexOf("app");
  expect(labels.slice(0, firstApp)).toEqual([
    "New chat",
    "Search",
    "Assistant",
    "Plugins",
    "Chats",
  ]);
  expect(labels.slice(labels.lastIndexOf("app") + 1)).toEqual(["Settings"]);
  expect(rail.getBoundingClientRect().width).toBe(56);
  await screen.getByRole("button", { name: "New chat" }).click();
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

it("lists pinned apps first, in pin order, with their workspace in the tooltip", async () => {
  const saved = getPinnedAppKeys();
  const [first, second] = workspaceAppEntries().slice(-2);
  setPinnedApps([second!, first!]);
  try {
    await using screen = await render(
      <WorkspaceAppRail onOpen={() => {}} renderTooltip={tooltipOnControl} />,
    );
    const apps = [...screen.container.querySelectorAll<HTMLElement>("[data-app-id]")];
    expect(apps.slice(0, 2).map((app) => app.getAttribute("aria-label"))).toEqual([
      workspaceAppName(second!),
      workspaceAppName(first!),
    ]);
    expect(apps[0]!.getAttribute("data-tooltip")).toBe(
      `${workspaceAppName(second!)} · ${second!.workspaceName}`,
    );
    // A pinned app leaves its workspace list, so no mark repeats.
    expect(new Set(apps.map((app) => app.getAttribute("data-app-id"))).size).toBe(apps.length);
  } finally {
    setPinnedApps(workspaceAppEntries().filter((entry) => saved.includes(appPinKey(entry))));
  }
});

it("marks Chats with the live dot over the unread one", async () => {
  await using screen = await render(
    <WorkspaceAppRail onOpen={() => {}} chatsDot="live" renderTooltip={tooltipOnControl} />,
  );
  const chats = screen.getByRole("button", { name: "Chats" }).element();
  expect(chats.querySelector('[data-chats-dot="live"]')).not.toBeNull();
  await screen.rerender(
    <WorkspaceAppRail onOpen={() => {}} chatsDot={null} renderTooltip={tooltipOnControl} />,
  );
  expect(chats.querySelector("[data-chats-dot]")).toBeNull();
});
