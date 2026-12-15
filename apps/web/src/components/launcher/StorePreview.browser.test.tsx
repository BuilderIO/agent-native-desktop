import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import {
  acquire,
  closeEditor,
  editors,
  removeEditor,
  requestStoreDetail,
  selectLauncherPage,
  useLibrary,
} from "./library";
import StorePreview from "./StorePreview";

const { source, ensure, remove } = vi.hoisted(() => {
  const ensure = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove });
  return { source: vi.fn().mockResolvedValue({ apps: [] }), ensure, remove };
});
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
// The library captures its runtime during import. Restore the global before any tests.
vi.unstubAllGlobals();

const withProviders = (children: React.ReactNode) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <TooltipProvider>{children}</TooltipProvider>
  </GTProvider>
);

function Probe() {
  const { page: current, requestedDetail } = useLibrary();
  return <output data-testid="probe">{`${current}:${requestedDetail ?? "none"}`}</output>;
}

it("shows the Store's featured apps, opens an app's page and opens Discover without touching the composer", async () => {
  await page.viewport(1280, 720);
  selectLauncherPage("home");
  await using screen = await render(
    withProviders(
      <div className="@container w-full max-w-3xl p-4">
        <div role="textbox" contentEditable aria-label="Message" suppressContentEditableWarning>
          draft text
        </div>
        <StorePreview />
        <Probe />
      </div>,
    ),
    { router: "/" },
  );
  const composer = screen.getByRole("textbox", { name: "Message" });
  await composer.click();
  await expect.element(screen.getByRole("heading", { name: "Featured apps" })).toBeVisible();
  const featured = screen.getByRole("button", { name: /^View / });
  await expect.element(featured.first()).toBeVisible();
  expect(featured.elements().length).toBeLessThanOrEqual(4);
  await expect.element(composer).toHaveFocus();
  await expect.element(composer).toHaveTextContent("draft text");

  await screen.getByRole("button", { name: "Discover" }).click();
  await expect.element(screen.getByTestId("probe")).toHaveTextContent("store:none");
  expect(screen.router?.state.location.pathname).toBe("/");

  await screen
    .getByRole("button", { name: /^View / })
    .first()
    .click();
  await vi.waitFor(() =>
    expect(screen.getByTestId("probe").element().textContent).toMatch(/^store:[a-z0-9-]+$/),
  );
  await expect.element(composer).toHaveTextContent("draft text");
});

it("opens the requested app's page once, then returns to Discover", async () => {
  selectLauncherPage("home");
  requestStoreDetail("excalidraw");
  await using screen = await render(
    withProviders(
      <>
        <LauncherHome entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        <Probe />
      </>,
    ),
  );
  await expect.element(screen.getByRole("button", { name: "Back", exact: true })).toBeVisible();
  await expect.element(screen.getByTestId("probe")).toHaveTextContent("store:none");
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByRole("heading", { name: "Store" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Back", exact: true }))
    .not.toBeInTheDocument();
});

it("steps aside after the first install and returns after the last app is removed", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  selectLauncherPage("home");
  await using screen = await render(
    withProviders(
      <div className="@container w-full max-w-3xl p-4">
        <StorePreview />
      </div>,
    ),
  );
  const heading = screen.getByRole("heading", { name: "Featured apps" });
  await expect.element(heading).toBeVisible();
  try {
    await act(() => acquire(app, "get"));
    await expect.element(heading).not.toBeInTheDocument();
  } finally {
    closeEditor(app.id);
    await act(() => removeEditor(app));
  }
  await expect.element(heading).toBeVisible();
  expect(remove).toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
});
