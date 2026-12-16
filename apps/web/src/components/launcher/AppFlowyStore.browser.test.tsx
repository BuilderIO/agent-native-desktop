import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { acquire, activeEditor, closeEditor, editors } from "./library";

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

const appflowy = () => editors.find((editor) => editor.id === "appflowy")!;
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

it("offers Set up on the card and the detail page, and says it is built here", async () => {
  serve();
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  await expect
    .element(screen.getByRole("button", { name: "Set up AppFlowy" }).first())
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Get AppFlowy" }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: /^AppFlowy / })
    .first()
    .click();
  await expect.element(screen.getByRole("button", { name: "Set up AppFlowy" })).toBeVisible();
  await expect.element(screen.getByText("Built on this device · 0.15.3")).toBeVisible();
  await expect
    .element(screen.getByText(/AppFlowy is built on this Mac, then opens separately/))
    .toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  const name = "Ask an assistant about selected text";
  await expect.element(screen.getByRole("button", { name: `Get ${name}` })).toBeEnabled();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await screen.getByRole("button", { name, exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  expect(actions()).not.toContain("appflowySourcePrepare");
});

// Runs last: opening AppFlowy records it in the shared launcher session.
it("sets AppFlowy up from its page: no download, no official install, nothing launched", async () => {
  serve();
  try {
    await acquire(appflowy(), "get");
    expect(actions()).toEqual(["appflowyStatus"]);
    await vi.waitFor(() => expect(activeEditor()).toBe("appflowy"));
  } finally {
    closeEditor("appflowy");
  }
});
