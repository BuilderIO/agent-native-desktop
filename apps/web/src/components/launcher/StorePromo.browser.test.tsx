import { loadStoreFont } from "./storeTestFont";
import "~/index.css";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorSourceById } from "@agent-native/shell/editorSources";
import type { ReviewedMod } from "./useReviewedMods";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { TooltipProvider } from "../ui/tooltip";
import { FeaturedRail, PromoCard, shuffled } from "./FeaturedRail";
import { editors } from "./library";
import { LauncherHome } from "./LauncherHome";
import { hasOpenAppIcon } from "./openAppIcons";
import { featureImage } from "./StoreArt";
import { descriptionFor } from "./storeDescriptions";
import { desktopPromoIds, featuredPitch } from "./storeFeatured";
import { galleryImages } from "./StoreGallery";

const { source } = vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  return { source: vi.fn() };
});
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.unstubAllGlobals();

function store(initialPage: "store" | "mods") {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div style={{ height: "100vh" }}>
          <LauncherHome
            entries={[]}
            initialPage={initialPage}
            onOpenApp={vi.fn()}
            onOpenMods={vi.fn()}
          />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

function pending(items: ReviewedMod[] = []) {
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "catalog") return { mods: [], base: "test", editorPatches: ["photocraft"] };
    if (action === "communityList") return { listings: [] };
    return { apps: [], reviewedStatus: { items, busy: false, canRetry: false } };
  });
}

it("uses a real gallery image and complete listing for every desktop promo", async () => {
  for (const id of desktopPromoIds) {
    expect(hasOpenAppIcon(id), id).toBe(true);
    expect(featuredPitch(id), id).toBeTruthy();
    expect(descriptionFor(id), id).toBeTruthy();
    const images = galleryImages(id);
    expect(images?.length, id).toBeGreaterThan(0);
    expect(featureImage(id), id).toBe(images?.[0]);
    for (const src of images ?? []) {
      const image = new Image();
      image.src = src;
      await image.decode();
    }
  }
});

it("uses the single Squoosh start screen for tiles and keeps the comparison in detail", () => {
  expect(featureImage("squoosh")).toBe(galleryImages("squoosh-batch")![0]);
  expect(featureImage("squoosh")).not.toBe(galleryImages("squoosh")![0]);
});

it("fits the longest word in a promo as the title, font and card width change", async () => {
  await page.viewport(1040, 760);
  const view = (width: number, name: string, zoom = 1) => (
    <div style={{ width, zoom }}>
      <PromoCard
        id="hyperframes"
        name={name}
        pitch="Preview motion graphics built with HTML."
        image={featureImage("hyperframes")}
        action={<button type="button">Get</button>}
        cta="View app"
        onSelect={vi.fn()}
      />
    </div>
  );
  await using screen = await render(view(532, "HyperFrames"));
  await loadStoreFont();
  for (const [width, name, zoom] of [
    [532, "HyperFrames", 1],
    [410, "HyperFrames", 1],
    [532, "HyperFrames", 1.25],
    [320, "SuperProductivity", 1],
    [420, "Ebenenkommentare", 1],
    [410, "Split Reading Pane", 1],
    [920, "HyperFrames", 1],
  ] as const) {
    await screen.rerender(view(width, name, zoom));
    const title = screen.getByText(name, { exact: true }).element();
    await expect.poll(() => title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    for (const word of name.matchAll(/\S+/g)) {
      const range = new Range();
      range.setStart(title.firstChild!, word.index);
      range.setEnd(title.firstChild!, word.index + word[0].length);
      expect(range.getClientRects(), name).toHaveLength(1);
    }
    if (width === 920 || name === "Split Reading Pane") {
      expect((title as HTMLElement).style.fontSize).toBe("");
    }
  }
});

it("shuffles a start order from a seed without losing or repeating tiles", () => {
  const items = ["a", "b", "c", "d", "e", "f"];
  const order = shuffled(items, 7);
  expect(order).toEqual(shuffled(items, 7));
  expect([...order].sort()).toEqual(items);
  expect(items).toEqual(["a", "b", "c", "d", "e", "f"]);
});

it.each([1160, 480])("rotates and wraps Featured at %i pixels", async (width) => {
  await page.viewport(width, 400);
  await using screen = await render(
    <div className="@container">
      <FeaturedRail interval={500}>
        {["one", "two"].map((id) => (
          <PromoCard key={id} id={id} name={id} cta="View" onSelect={vi.fn()} />
        ))}
      </FeaturedRail>
    </div>,
  );
  const rail = screen
    .getByRole("region", { name: "Featured" })
    .element()
    .querySelector("article")!.parentElement!;
  // The accelerated clock can tick before Chromium finishes a full-width smooth
  // scroll. Exercise real snapping here and smooth navigation in the arrow test.
  rail.style.scrollBehavior = "auto";
  await expect.element(screen.getByRole("button", { name: "Next featured app" })).toBeVisible();
  const firstSlot =
    rail.children[1]!.getBoundingClientRect().left - rail.children[0]!.getBoundingClientRect().left;
  expect(firstSlot).toBeGreaterThan(100);
  await expect.poll(() => rail.scrollLeft, { timeout: 3000 }).toBeCloseTo(firstSlot, 0);
  await expect.poll(() => rail.scrollLeft, { timeout: 6000 }).toBe(0);
});

it("keeps missing listings out of the picks and opens a native mod once", async () => {
  await page.viewport(1280, 800);
  pending();
  await using screen = await render(store("mods"));
  const rail = screen.getByRole("region", { name: "Featured" });
  await expect.element(rail).toBeVisible();
  await expect.element(rail.getByText("Classic UI")).not.toBeInTheDocument();
  const tile = rail.getByRole("button", { name: /Agent Split View/ });
  await tile.click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(tile).toHaveFocus();
  await expect
    .element(screen.getByRole("article", { name: "Agent Split View" }))
    .not.toBeInTheDocument();
});

it("opens the featured Darkroom install and its two photos from the Mods highlights", async () => {
  await page.viewport(1280, 800);
  const patch = editorSourceById("photocraft")!.additionalReviewedPatches!.find(
    (entry) => entry.name === "Darkroom Layout",
  )!;
  pending([
    {
      appId: "photocraft",
      id: "photocraft:" + patch.sha256,
      name: patch.name,
      description: patch.description,
      phase: "idle",
      installed: false,
      canUndo: false,
    },
  ]);
  await using screen = await render(store("mods"));
  const rail = screen.getByRole("region", { name: "Featured" });
  const tile = rail.getByRole("button", { name: /Darkroom Layout/ });
  await expect.element(tile).toBeVisible();
  expect(rail.element().querySelector("article button")).toBe(tile.element());
  expect(rail.element().querySelectorAll("article [data-mod]")).toHaveLength(2);
  await expect
    .element(screen.getByRole("article", { name: "Darkroom Layout" }))
    .not.toBeInTheDocument();
  await tile.click();
  await expect.element(screen.getByRole("button", { name: "Get Darkroom Layout" })).toBeEnabled();
  await expect.element(screen.getByRole("searchbox")).toHaveValue("");
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(tile).toHaveFocus();
  await tile.click();
  const photos = screen.getByRole("group", { name: "Screenshots" });
  await photos.getByRole("button", { name: /Enlarge .*1 of 2/ }).click();
  const dialog = screen.getByRole("dialog");
  const enlarged = dialog.getByRole("img");
  const first = enlarged.element() as HTMLImageElement;
  await first.decode();
  const lake = first.src;
  await dialog.getByRole("button", { name: "Next screenshot" }).click();
  await expect.poll(() => (enlarged.element() as HTMLImageElement).src).not.toBe(lake);
  await (enlarged.element() as HTMLImageElement).decode();
});

it("shows one full-width Discover hero with top-aligned artwork and working arrows", async () => {
  await page.viewport(1160, 510);
  pending();
  onTestFinished(() => refreshTheme());
  applyThemeColorPreview(getDefaultThemeColors("dark"), "dark");
  await using screen = await render(store("store"));
  await loadStoreFont();
  const rail = screen.getByRole("region", { name: "Featured", exact: true });
  await expect.element(rail).toBeVisible();
  const main = screen.getByRole("main").element();
  const first = rail.element().querySelector("article")!;
  const track = first.parentElement!;
  const hero = rail.element().querySelector<HTMLElement>('[data-art="hyperframes"]')!;
  const image = hero.querySelector("img")!;
  await image.decode();
  const left = () =>
    Math.abs(hero.getBoundingClientRect().left - track.getBoundingClientRect().left);
  await rail.hover();
  hero.scrollIntoView({ inline: "start", block: "nearest", behavior: "instant" });
  await expect.poll(left).toBeLessThan(1);
  for (const [width, theme] of [
    [1160, "dark"],
    [1160, "light"],
    [360, "dark"],
  ] as const) {
    await page.viewport(width, width === 360 ? 540 : 510);
    applyThemeColorPreview(getDefaultThemeColors(theme), theme);
    await expect.poll(left).toBeLessThan(1);
    await page.screenshot({ element: main, path: `test-results/discover-${width}-${theme}.png` });
    const art = image.getBoundingClientRect();
    const card = hero.getBoundingClientRect();
    expect(card.width).toBeCloseTo(track.clientWidth, 0);
    expect(art.top).toBeGreaterThan(card.top);
    expect(art.width).toBeGreaterThan(card.width / 2);
    expect(art.bottom).toBeGreaterThanOrEqual(card.bottom - 1);
    expect((art.width * image.naturalHeight) / image.naturalWidth).toBeGreaterThan(
      card.bottom - art.top,
    );
    expect(getComputedStyle(image).objectFit).toBe("cover");
    expect(getComputedStyle(image).objectPosition).toBe("50% 0%");
    const title = rail.getByText("HyperFrames", { exact: true }).element();
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    const pitch = hero.querySelector("button")!.querySelectorAll("span")[1]!;
    const action = hero.querySelectorAll("button")[1]!.getBoundingClientRect();
    if (width === 360) {
      expect(pitch.getBoundingClientRect().top).toBeGreaterThan(action.bottom);
    } else {
      expect(pitch.getBoundingClientRect().bottom).toBeLessThan(action.top);
    }
    expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  }
  const next = hero.closest("article")!.nextElementSibling!;
  await rail.getByRole("button", { name: "Next featured app" }).click();
  await expect
    .poll(() => next.getBoundingClientRect().left)
    .toBeCloseTo(track.getBoundingClientRect().left, 0);
  await rail.getByRole("button", { name: "Previous featured app" }).click();
  await expect.poll(left).toBeLessThan(1);
});

it("keeps Featured app-only and shows Popular mods with their app icons below the categories", async () => {
  await page.viewport(1280, 800);
  pending();
  await using screen = await render(store("store"));
  const featured = screen.getByRole("region", { name: "Featured" });
  await expect.element(featured).toBeVisible();
  expect(featured.element().querySelector('[data-mod], [data-art="t3"]')).toBeNull();
  const popular = screen.getByRole("region", { name: "Popular mods" });
  await expect.element(popular).toBeVisible();
  const tile = popular.element().querySelector('[data-mod="zen-agent-split-view"]')!;
  const [photo, icon] = tile.querySelectorAll("img");
  await Promise.all([photo!.decode(), icon!.decode()]);
  const bounds = photo!.getBoundingClientRect();
  const badge = icon!.getBoundingClientRect();
  expect(badge.width).toBeCloseTo(badge.height, 0);
  expect(badge.height / bounds.height).toBeCloseTo(0.15);
  expect(bounds.left - badge.left).toBeGreaterThan(0);
  expect(bounds.left - badge.left).toBeCloseTo(badge.bottom - bounds.bottom, 0);
  await expect
    .element(popular.getByRole("button", { name: "View Agent Split View" }))
    .not.toBeInTheDocument();
  await popular.getByRole("button", { name: "View all mods" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
});

it("keeps installed and queued mods off Discover and Mods highlights", async () => {
  await page.viewport(1280, 800);
  pending(
    [sourcePackages["excalidraw-code"], sourcePackages["excalidraw-dark"]].map<ReviewedMod>(
      (pkg, i) => {
        return {
          id: "excalidraw:" + pkg.patchId,
          appId: "excalidraw",
          name: pkg.manifest.title,
          description: pkg.manifest.description,
          phase: i === 0 ? "installed" : "waiting",
          installed: i === 0,
          canUndo: false,
        };
      },
    ),
  );
  await using screen = await render(store("store"));
  for (const name of ["Popular mods", "Featured"]) {
    if (name === "Featured") await screen.getByRole("tab", { name: "Mods", exact: true }).click();
    const rail = screen.getByRole("region", { name, exact: true });
    await expect.element(rail.getByText("Agent Split View", { exact: true }).first()).toBeVisible();
    await expect
      .poll(() => screen.container.querySelectorAll("article [data-mod^=excalidraw-]").length)
      .toBe(0);
  }
});

it("shows two fixed picks and complete wrapping categories in Apps", async () => {
  await page.viewport(1280, 800);
  pending();
  await using screen = await render(store("store"));
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  for (const name of ["Creative tools", "Audio and video"]) {
    const section = screen.getByRole("region", { name, exact: true });
    const tiles = Array.from(section.element().querySelectorAll("article [data-art]"), (tile) =>
      tile.getAttribute("data-art")!,
    );
    expect(tiles).toHaveLength(2);
    expect(section.element().querySelector(".overflow-x-auto")).toBeNull();
    expect(tiles).not.toContain("helio");
    expect(tiles).not.toContain("musescore");
  }
});

it.each(["openpencil", "opendesign", "openslide", "presenton", "zen", "brave"])(
  "opens %s from Discover with a three-image gallery",
  async (id) => {
    await page.viewport(1280, 800);
    pending();
    await using screen = await render(store("store"));
    const app = editors.find((entry) => entry.id === id)!;
    await screen
      .getByRole("button", { name: new RegExp("^" + app.name + " ") })
      .first()
      .click();
    const photos = screen.getByRole("group", { name: "Screenshots" });
    await expect.element(photos).toBeVisible();
    const imgs = Array.from(photos.element().querySelectorAll("img"));
    expect(imgs).toHaveLength(3);
    await Promise.all(imgs.map((img) => img.decode()));
  },
);
