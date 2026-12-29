import "~/index.css";
import { applyDispatchCatalog } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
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
import { useStorePreview } from "./useStorePreview";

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
  const rail = screen.getByRole("region", { name: "Featured apps" });
  const tiles = rail.element().querySelectorAll("[data-art]");
  expect(tiles).toHaveLength(8);
  await page.screenshot({ element: rail.element(), path: "test-results/featured-pair.png" });
  const [left, right] = Array.from(tiles, (el) => el.getBoundingClientRect());
  expect(left!.y).toEqual(right!.y);
  expect(left!.right).toBeLessThan(right!.left);
  const rows = rail.element().querySelectorAll('[data-store-row="compact"] [data-store-summary]');
  expect(rows).toHaveLength(6);
  for (const index of [0, 1]) {
    const promo = tiles[index]!.querySelector("[data-store-summary]")!;
    expect(promo.getBoundingClientRect().left).toBeCloseTo(
      rows[index]!.getBoundingClientRect().left,
      0,
    );
    expect(getComputedStyle(promo).fontSize).toBe(getComputedStyle(rows[index]!).fontSize);
  }
  expect(rail.element().textContent).toContain("Open source Figma alternative");
  const photo = rail.element().querySelector('[data-art="photocraft"]');
  expect(photo?.textContent).toContain("Open source Adobe Photoshop alternative");
  expect(rows[0]!.getBoundingClientRect().y).toBeGreaterThan(left!.bottom);
  const names = [...tiles, ...rows].map(
    (item) => (item.closest("button") ?? item).querySelector('[id$="-name"]')?.textContent,
  );
  expect(new Set(names).size).toBe(14);
  expect(rail.element().textContent).not.toContain("Agent-Native");
  const featured = screen.getByRole("button", { name: /View app$/ });
  await expect.element(featured.first()).toBeVisible();
  expect(featured.elements()).toHaveLength(8);
  await expect.element(composer).toHaveFocus();
  await expect.element(composer).toHaveTextContent("draft text");

  const track = tiles[0]!.closest("article")!.parentElement!;
  const at = (index: number) =>
    Math.abs(tiles[index]!.getBoundingClientRect().left - track.getBoundingClientRect().left);
  const next = rail.getByRole("button", { name: "Next featured app" });
  for (const index of [2, 4, 6]) {
    await next.click();
    await expect.poll(() => at(index)).toBeLessThan(1);
  }
  await expect.element(next).toHaveAttribute("aria-disabled", "true");
  await rail.getByRole("button", { name: "Previous featured app" }).click();
  await expect.poll(() => at(4)).toBeLessThan(1);
  await page.viewport(390, 720);
  track.scrollTo({ left: 0, behavior: "instant" });
  await expect.poll(() => at(0)).toBeLessThan(1);
  await next.click();
  await expect.poll(() => at(1)).toBeLessThan(1);
  await expect.element(composer).toHaveTextContent("draft text");
  await screen.getByRole("button", { name: "See all" }).click();
  await expect.element(screen.getByTestId("probe")).toHaveTextContent("store:none");
  expect(screen.router?.state.location.pathname).toBe("/");

  await screen
    .getByRole("button", { name: /View app$/ })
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
  await expect.element(screen.getByRole("heading", { name: "Apps & Mods" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Back", exact: true }))
    .not.toBeInTheDocument();
});

function Gate({ enabled = true }: { readonly enabled?: boolean }) {
  return useStorePreview(enabled).showStorePreview ? <StorePreview /> : <output>No preview</output>;
}

it("shows when nothing is installed, steps aside after the first install and returns after the last is removed", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  selectLauncherPage("home");
  await using screen = await render(withProviders(<Gate />));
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
});

it("forgets an empty local app list when the page steps aside, so a second visit waits for a fresh read", async () => {
  selectLauncherPage("home");
  const second = Promise.withResolvers<{ apps: { id: string; name: string; draft: boolean }[] }>();
  source.mockResolvedValueOnce({ apps: [] }).mockReturnValueOnce(second.promise);
  function Toggle() {
    const [enabled, setEnabled] = useState(true);
    return (
      <>
        <div role="textbox" contentEditable aria-label="Message" suppressContentEditableWarning>
          draft text
        </div>
        <button type="button" onClick={() => setEnabled((on) => !on)}>
          Toggle
        </button>
        <Gate enabled={enabled} />
      </>
    );
  }
  await using screen = await render(withProviders(<Toggle />));
  const heading = screen.getByRole("heading", { name: "Featured apps" });
  const composer = screen.getByRole("textbox", { name: "Message" });
  await expect.element(heading).toBeVisible();
  await composer.click();

  await screen.getByRole("button", { name: "Toggle" }).click();
  await expect.element(heading).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Toggle" }).click();
  // The held second read has not answered, and the earlier empty result must not stand in for it.
  await vi.waitFor(() => expect(source).toHaveBeenCalledTimes(2));
  await expect.element(heading).not.toBeInTheDocument();
  await expect.element(screen.getByText("No preview")).toBeVisible();
  second.resolve({ apps: [{ id: "mine", name: "Mine", draft: false }] });
  await expect.element(screen.getByText("No preview")).toBeVisible();
  await expect.element(heading).not.toBeInTheDocument();
  await expect.element(composer).toHaveTextContent("draft text");
});

it("shows again on a second visit once a fresh read comes back empty", async () => {
  selectLauncherPage("home");
  const second = Promise.withResolvers<{ apps: never[] }>();
  source.mockResolvedValueOnce({ apps: [] }).mockReturnValueOnce(second.promise);
  function Toggle() {
    const [enabled, setEnabled] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setEnabled((on) => !on)}>
          Toggle
        </button>
        <Gate enabled={enabled} />
      </>
    );
  }
  await using screen = await render(withProviders(<Toggle />));
  const heading = screen.getByRole("heading", { name: "Featured apps" });
  await expect.element(heading).toBeVisible();
  await screen.getByRole("button", { name: "Toggle" }).click();
  await screen.getByRole("button", { name: "Toggle" }).click();
  await expect.element(heading).not.toBeInTheDocument();
  second.resolve({ apps: [] });
  await expect.element(heading).toBeVisible();
});

it("stays out of embedded and other disabled chats", async () => {
  await using screen = await render(withProviders(<Gate enabled={false} />));
  await expect.element(screen.getByText("No preview")).toBeVisible();
  expect(source).not.toHaveBeenCalledWith({ action: "localList" });
});

it("stays out of the way of a custom local app", async () => {
  source.mockResolvedValueOnce({ apps: [{ id: "mine", name: "Mine", draft: false }] });
  await using screen = await render(withProviders(<Gate />));
  await expect.element(screen.getByText("No preview")).toBeVisible();
});

// Last: the shell keeps the signed-in catalog for the rest of the session.
it("never treats a signed-in catalog as an installation", async () => {
  applyDispatchCatalog({ apps: [{ path: "/mail-2", name: "Mail" }] });
  try {
    await using screen = await render(withProviders(<Gate />));
    await expect.element(screen.getByRole("heading", { name: "Featured apps" })).toBeVisible();
  } finally {
    applyDispatchCatalog(null);
  }
});
