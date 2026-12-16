import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { activeEditor, closeEditor } from "./library";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock(import("./useSourceChat"), async (original) => ({
  ...(await original()),
  useSourceChat: () => vi.fn(),
}));

const actions = () => source.mock.calls.map(([call]) => call.action);

function serve() {
  source.mockReset();
  source.mockImplementation(async ({ action }: { action: string }) =>
    action === "appflowyStatus"
      ? { appflowy: { supported: true, installed: false, source: null, version: null } }
      : { apps: [] },
  );
}

async function openStore() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
}

it("offers Get on the card and the detail page, and says it is built here", async () => {
  serve();
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  await expect.element(screen.getByRole("button", { name: "Get AppFlowy" }).first()).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Set up AppFlowy" }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: /^AppFlowy / })
    .first()
    .click();
  await expect.element(screen.getByRole("button", { name: "Get AppFlowy" })).toBeVisible();
  await expect.element(screen.getByText("Built on this device · 0.15.3")).toBeVisible();
  await expect
    .element(screen.getByText(/AppFlowy is built on this Mac, then opens separately/))
    .toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get Ask an assistant about selected text" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: /Ask an assistant/ }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: "Ask an assistant about selected text", exact: true })
    .click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  expect(actions()).not.toContain("appflowySourcePrepare");
  expect(actions()).not.toContain("open");
  expect(actions()).not.toContain("appflowyLaunch");
  expect(actions()).not.toContain("appflowySetAssistant");
});

it("cancels a pending Get and starts the edition on one retry without enabling a mod", async () => {
  serve();
  const stage = Promise.withResolvers<{ setupIssue: string }>();
  const edition = { supported: true, installed: true, source: "edition", version: "0.15.3" };
  let id: string | undefined;
  let installed = false;
  source.mockImplementation(
    async ({ action, requestId }: { action: string; requestId?: string }) => {
      if (action === "open") {
        if (!id) {
          id = requestId;
          return stage.promise;
        }
        installed = true;
        return { version: edition.version };
      }
      if (action === "cancelOpen" && requestId === id) stage.resolve({ setupIssue: "cancelled" });
      return installed ? { appflowy: edition } : { apps: [] };
    },
  );
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  const get = screen.getByRole("button", { name: "Get AppFlowy" }).first();
  try {
    await get.click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(get).toBeEnabled();
    expect(id).toBeTruthy();
    expect(actions()).not.toContain("appflowyLaunch");
    expect(activeEditor()).not.toBe("appflowy");
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe("appflowy"));
    expect(actions().filter((action) => action === "appflowyLaunch")).toHaveLength(1);
    expect(actions()).not.toContain("appflowySetAssistant");
    expect(actions()).not.toContain("appflowySourcePrepare");
  } finally {
    closeEditor("appflowy");
  }
});
