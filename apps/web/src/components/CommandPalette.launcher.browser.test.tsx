import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { CommandPalette } from "./CommandPalette";
import {
  acquire,
  editors,
  requestStoreDetail,
  setWorkspaceInstalled,
  useLibrary,
} from "./launcher/library";

import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  openWorkspaceApp,
} from "@agent-native/shell";
import { StoreGet, storeGetForVisit, useStoreGet } from "./launcher/storeGet";

const calendar = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
  (entry) => entry.catalogId === "calendar-2",
)!;
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  useWorkspaceAppEntries: () => [calendar],
  openWorkspaceApp: vi.fn(),
}));

vi.mock("./launcher/library", async (original) => ({
  ...(await original<typeof import("./launcher/library")>()),
  acquire: vi.fn(),
}));
vi.mock("./launcher/useStorePreview", async (original) => {
  const actual = await original<typeof import("./launcher/useStorePreview")>();
  return {
    ...actual,
    useInstalledApps: (enabled: boolean) => {
      const { installedApps, loaded } = actual.useInstalledApps(enabled);
      return {
        installedApps: [
          ...installedApps,
          ...editors.filter((app) => ["excalidraw", "figcraft"].includes(app.id)),
        ],
        loaded,
      };
    },
  };
});

function launcher() {
  const read = window.localStorage.getItem.bind(window.localStorage);
  const runtime = vi
    .spyOn(window.localStorage, "getItem")
    .mockImplementation((key) => (key === "agent-native:launcher-preview" ? "1" : read(key)));
  vi.mocked(acquire).mockClear();
  vi.mocked(openWorkspaceApp).mockClear();
  return runtime;
}

async function selectCalendar(action: "Get" | "Open") {
  openCommandPalette({});
  const input = page.getByRole("combobox");
  await expect.element(input).toHaveFocus();
  await input.fill("calendar");
  await expect
    .poll(() => document.querySelector('[role="option"][data-active]')?.textContent)
    .toMatch(new RegExp("Calendar.*" + action));
  await userEvent.keyboard("{Enter}");
}

it("selects installed Excalidraw immediately and opens it once from the launcher", async () => {
  using _runtime = launcher();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>, { router: "/" });
  openCommandPalette({});
  const input = page.getByRole("combobox");
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("a");
  const options = page.getByRole("option");
  await expect.element(options.first()).toHaveAttribute("data-active");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(options.nth(1)).toHaveAttribute("data-active");
  await input.fill("excali");
  await expect
    .poll(() => document.querySelector('[role="option"][data-active]')?.textContent)
    .toMatch(/Excalidraw.*Open/);
  await expect.element(options.first()).toHaveAttribute("data-active");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(acquire).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "excalidraw" }),
      "open",
    ),
  );
});

it("hands a workspace Get to the Store once without registering, opening or replaying it from a copied link", async () => {
  using _runtime = launcher();
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    requestStoreDetail(null);
    setWorkspaceInstalled(calendar, false);
  });
  const start = vi.fn();
  function Action() {
    useStoreGet("workspace:" + calendar.profileId, start);
    return null;
  }
  function Visit() {
    const { requestedDetail, library } = useLibrary();
    const request = storeGetForVisit(requestedDetail);
    return (
      <>
        <output>
          {library.installedProfiles.includes(calendar.profileId) ? "installed" : "available"}
        </output>
        <StoreGet value={request}>
          <Action />
          <Action />
        </StoreGet>
        <StoreGet value={storeGetForVisit(structuredClone(requestedDetail))}>
          <Action />
        </StoreGet>
      </>
    );
  }
  await using screen = await render(
    <CommandPalette>
      <Visit />
    </CommandPalette>,
    { router: "/" },
  );
  await selectCalendar("Get");
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  await expect.element(screen.getByText("available", { exact: true })).toBeVisible();
  expect(openWorkspaceApp).not.toHaveBeenCalled();
  expect(acquire).not.toHaveBeenCalled();
});

it("opens an installed workspace without starting Get", async () => {
  using _runtime = launcher();
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    setWorkspaceInstalled(calendar, false);
  });
  setWorkspaceInstalled(calendar, true);
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>, { router: "/" });
  await selectCalendar("Open");
  await vi.waitFor(() =>
    expect(openWorkspaceApp).toHaveBeenCalledExactlyOnceWith(calendar, "fullPage", {
      persist: false,
    }),
  );
});
