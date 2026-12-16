import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";

vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasSource: false,
  source: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);

const render_ = (page: "home" | "store") =>
  render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome
          entries={entries}
          initialPage={page}
          onOpenApp={vi.fn()}
          onOpenMods={vi.fn()}
        />
      </TooltipProvider>
    </GTProvider>,
  );

it("keeps Team Chat out of every Store surface but leaves it in My Apps", async () => {
  expect(entries.some((entry) => entry.catalogId === "slack-2")).toBe(true);

  await using store = await render_("store");
  const mail = store.getByRole("button", { name: "Mail Agent Native", exact: true });
  // Discover lists real workspace apps, so Mail proves the listing rendered.
  await expect.element(store.getByRole("button", { name: /^Mail View app/ })).toBeVisible();
  expect(store.container.textContent).not.toContain("Team Chat");

  await store.getByRole("tab", { name: "Apps" }).click();
  await expect.element(mail).toBeVisible();
  expect(store.container.textContent).not.toContain("Team Chat");

  await store.getByRole("searchbox").fill("team chat");
  await expect.element(store.getByText("No apps found.")).toBeVisible();
  await store.getByRole("searchbox").fill("slack");
  await expect.element(store.getByText("No apps found.")).toBeVisible();
  await store.getByRole("searchbox").fill("mail");
  await expect.element(mail).toBeVisible();
});

it("still lists Team Chat in My Apps", async () => {
  await using home = await render_("home");
  await expect.element(home.getByRole("button", { name: /^Team Chat/ }).first()).toBeVisible();
});
