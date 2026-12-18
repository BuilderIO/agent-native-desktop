import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { recordLaunch, requestStoreDetail } from "./library";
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

it.each([
  ["Team Chat", "slack-2", ["team chat", "slack"]],
  ["Tasks", "tasks-2", ["tasks", "to-do"]],
])("keeps %s out of every Store surface", async (name, id, queries) => {
  expect(entries.some((entry) => entry.catalogId === id)).toBe(true);
  const absent = (container: Element) =>
    expect(container.textContent).not.toMatch(new RegExp(`(^|[^\\w])${name}([^\\w]|$)`));

  await using store = await render_("store");
  const mail = store.getByRole("button", { name: /^Agent-Native Mail(?! View app)/ });
  // Mail is a real workspace app that stays in the Store.
  await expect.element(store.getByRole("tab", { name: "Discover" })).toBeVisible();
  absent(store.container);

  await store.getByRole("tab", { name: "Apps" }).click();
  await expect.element(mail).toBeVisible();
  absent(store.container);

  for (const query of queries) {
    await store.getByRole("searchbox").fill(query);
    await expect.element(store.getByText("No apps found matching your search")).toBeVisible();
  }
  await store.getByRole("searchbox").fill("mail");
  await expect.element(mail).toBeVisible();
});

it("distinguishes unsupported public apps from hidden and unknown links without a desktop host", async () => {
  requestStoreDetail({ tab: "apps", app: "zed" });
  await using store = await render_("store");
  await expect.element(store.getByRole("heading", { name: "Zed", exact: true })).toBeVisible();
  const message = store.getByText("This app isn’t available on this device.");
  await expect.element(message).toBeVisible();
  await expect.element(store.getByRole("button", { name: "Get Zed" })).not.toBeInTheDocument();
  for (const app of ["docs", "merge", "slides", "skyline", "unknown"]) {
    await act(() => requestStoreDetail({ tab: "apps", app }));
    await expect.element(store.getByRole("searchbox")).toBeVisible();
    await expect.element(message).not.toBeInTheDocument();
  }
});

it("never offers fake Get for desktop-only apps when running without a desktop host", async () => {
  await using store = await render_("store");
  const search = store.getByRole("searchbox");
  for (const name of [
    "Zed",
    "Ghostty",
    "VS Code (Open Source)",
    "VS Code",
    "Memos",
    "Syncthing",
    "OpenClaw",
    "Open WebUI",
    "ComfyUI",
    "Univer Sheets",
  ]) {
    await search.fill(name);
    await expect.element(store.getByText("No apps found matching your search")).toBeVisible();
    await expect.element(store.getByRole("button", { name: /^Get / })).not.toBeInTheDocument();
  }
});

it.each([
  ["Team Chat", "slack-2"],
  ["Tasks", "tasks-2"],
])("leaves previously opened %s out of My Apps", async (name, id) => {
  recordLaunch(entries.find((entry) => entry.catalogId === id)!);
  await using home = await render_("home");
  await expect
    .element(home.getByRole("button", { name: `Agent-Native ${name}`, exact: true }))
    .not.toBeInTheDocument();
});
