import "../../../test/storeAgent";
import { appTier } from "../../../../../agent-native/upstream/packages/mods/desktop/store/storeTiers";
import { shuffled } from "@agent-native/shell/storeShuffle";
import { loadStoreFont } from "./storeTestFont";
import "~/index.css";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorSourceById } from "@agent-native/shell/editorSources";
import type { ReviewedMod } from "./useReviewedMods";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { TooltipProvider } from "../ui/tooltip";
import { FeaturedRail, PromoCard } from "./FeaturedRail";
import { acquireForMod, editors } from "./library";
import { LauncherHome } from "./LauncherHome";
import { hasOpenAppIcon } from "./openAppIcons";
import { StoreActionButton } from "./StoreActionButton";
import { featureImage } from "./StoreArt";
import { descriptionFor } from "./storeDescriptions";
import { desktopPromoIds, featuredPitch, featuredStoreApps } from "./storeFeatured";
import { galleryImages, StoreGallery } from "./StoreGallery";
import { appPromo } from "./storeAppPromos";
import { StoreAppPromo } from "./StorePreview";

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
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  acquireForMod: vi.fn(async () => false),
}));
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
    expect(featureImage(id), id).toBe(appPromo(id)?.poster ?? images?.[0]);
    for (const src of images ?? []) {
      const image = new Image();
      image.src = src;
      await image.decode();
    }
  }
});

// oracle-change(apps/web/src/components/launcher/StorePromo.browser.test.tsx): the new PhotoCraft recording shows the complete image.
it("uses the PhotoCraft clip and keeps the Squoosh comparison in its gallery", () => {
  expect(featureImage("photocraft")).toBe(appPromo("photocraft")!.poster);
  expect(featureImage("squoosh")).not.toBe(galleryImages("squoosh")![0]);
});

it.each(["figcraft", "excalidraw", "zen", "hyperframes"])(
  "keeps %s artwork available offline without autoplay under reduced motion",
  async (id) => {
    using _offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const match = window.matchMedia.bind(window);
    const reduced = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        match(query.includes("prefers-reduced-motion") ? "all" : query),
      );
    onTestFinished(() => reduced.mockRestore());
    const app = editors.find((entry) => entry.id === id)!;
    const clip = appPromo(id);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="w-80">
            <StoreAppPromo app={app} onSelect={vi.fn()} />
            <StoreGallery id={id} name={app.name} />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const videos = screen.container.querySelectorAll("video");
    // Pins before the replacement HyperFrames recording keep the original gallery.
    if (!clip) {
      expect(id).toBe("hyperframes");
      expect(videos).toHaveLength(0);
      expect(featureImage(id)).toBe(galleryImages(id)![0]);
      return;
    }
    expect(videos).toHaveLength(2);
    for (const video of videos) {
      const poster = video.previousElementSibling as HTMLImageElement;
      await poster.decode();
      expect(poster.getAttribute("src")).toBe(clip.poster);
      expect(getComputedStyle(poster).objectFit).toBe("contain");
      expect(getComputedStyle(video).objectFit).toBe("contain");
      expect(video.hasAttribute("src")).toBe(false);
      const control = video.parentElement!.querySelector("button")!;
      expect(control.hidden).toBe(false);
      expect(getComputedStyle(control.parentElement!).opacity).toBe("1");
      expect(video.getBoundingClientRect().width).toBeLessThanOrEqual(320);
    }
    expect(new URL(clip.src, location.href).origin).toBe(location.origin);
    if (clip.credits.length) {
      await screen.getByRole("button", { name: "Image credits" }).click();
      const credits = page.getByRole("dialog", { name: "Image credits" });
      await expect.element(credits).toBeVisible();
      for (const credit of clip.credits)
        expect(credits.element().textContent).toContain(credit.text);
    }
    expect(screen.container.querySelectorAll("button[aria-pressed] img")).toHaveLength(
      galleryImages(id)!.length + 1,
    );
  },
);

it("aligns neighboring app titles across different picture shapes", async () => {
  await page.viewport(1100, 800);
  const apps = ["effectcraft", "zen"];
  await using screen = await render(
    <div className="grid grid-cols-2 gap-4">
      {apps.map((id) => (
        <PromoCard
          key={id}
          id={id}
          name={id}
          pitch="Example"
          image={galleryImages(id)?.[0]}
          cta="View"
          onSelect={vi.fn()}
        />
      ))}
    </div>,
  );
  const images = [...screen.container.querySelectorAll("img")];
  await Promise.all(images.map((image) => image.decode()));
  expect(new Set(images.map((image) => image.naturalWidth / image.naturalHeight)).size).toBe(2);
  const tops = apps.map(
    (id) => screen.getByText(id, { exact: true }).element().getBoundingClientRect().top,
  );
  expect(tops[0]).toBe(tops[1]);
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

it("rotates featured membership across visits without moving tiles during a visit", () => {
  const choose = (seed: number) => featuredStoreApps(editors, seed);
  const seen = new Set<string>();
  const pairs = new Set<string>();
  for (let seed = 1; seed <= 24; seed++) {
    const { hero, recommendations } = choose(seed);
    expect(choose(seed)).toEqual({ hero, recommendations });
    expect(hero).toHaveLength(8);
    expect(recommendations.some((app) => app.id === "chrome-devtools")).toBe(false);
    expect(hero.filter((app) => appTier(app.id) === 1)).toHaveLength(6);
    expect(hero.filter((app) => appTier(app.id) === 2)).toHaveLength(2);
    expect(hero.every((app) => !!featureImage(app.id))).toBe(true);
    expect(recommendations.slice(0, 2)).toEqual(hero.slice(0, 2));
    expect(new Set(recommendations.map((app) => app.id)).size).toBe(recommendations.length);
    expect(
      recommendations.some((app) => ["clips", "design", "mail-2", "calendar-2"].includes(app.id)),
    ).toBe(false);
    hero.forEach((app) => seen.add(app.id));
    pairs.add(
      hero
        .slice(0, 2)
        .map((app) => app.id)
        .join(","),
    );
  }
  expect(seen.size).toBeGreaterThan(8);
  expect(pairs.size).toBeGreaterThan(1);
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
        {["one", "two", "three", "four"].map((id) => (
          <PromoCard key={id} id={id} name={id} pitch={id} cta="View" onSelect={vi.fn()} />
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
    rail.children[width === 1160 ? 2 : 1]!.getBoundingClientRect().left -
    rail.children[0]!.getBoundingClientRect().left;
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
  expect(rail.element().querySelectorAll("article [data-mod]")).toHaveLength(2);
  await expect.element(rail.getByText("Classic UI")).not.toBeInTheDocument();
  const tile = rail.getByRole("button", { name: /Carry unfinished View mod/ });
  await tile.click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(tile).toHaveFocus();
  await expect
    .element(screen.getByRole("article", { name: "Carry unfinished" }))
    .not.toBeInTheDocument();
});

it("zooms the whole poster and returns keyboard focus without opening the listing", async () => {
  await page.viewport(1160, 800);
  pending();
  await using screen = await render(store("mods"));
  const rail = screen.getByRole("region", { name: "Featured" });
  const zoom = rail.getByRole("button", { name: "Zoom in" }).first();
  await expect.element(zoom).toBeVisible();
  const target = zoom.element();
  const picture = target.parentElement!.getBoundingClientRect();
  expect(getComputedStyle(target).cursor).toBe("zoom-in");
  for (const edge of [0.1, 0.5, 0.9]) {
    expect(
      document.elementFromPoint(
        picture.left + picture.width * edge,
        picture.top + picture.height / 2,
      ),
    ).toBe(target);
  }
  target.focus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(zoom).toHaveFocus();
  await expect
    .element(screen.getByRole("button", { name: "Back to mods" }))
    .not.toBeInTheDocument();
});

it("routes featured Get through the native mod installer without opening detail", async () => {
  pending();
  await using screen = await render(store("mods"));
  const rail = screen.getByRole("region", { name: "Featured" });
  await rail.getByRole("button", { name: "Get Carry unfinished" }).click();
  await expect
    .poll(() => vi.mocked(acquireForMod).mock.calls)
    .toContainEqual([
      expect.objectContaining({ id: "memos" }),
      expect.any(AbortSignal),
      { authorized: true },
    ]);
  await expect
    .element(screen.getByRole("button", { name: "Back to mods" }))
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
  const tile = rail.getByRole("button", { name: /Darkroom Layout View mod/ });
  await expect.element(tile).toBeVisible();
  expect(rail.element().querySelector("article [data-store-row] button")).toBe(tile.element());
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
  const dialog = page.getByRole("dialog");
  const enlarged = dialog.getByRole("img");
  await expect.element(enlarged).toBeVisible();
  const first = enlarged.element() as HTMLImageElement;
  await first.decode();
  const lake = first.src;
  await dialog.getByRole("button", { name: "Next screenshot" }).click();
  await expect.poll(() => (enlarged.element() as HTMLImageElement).src).not.toBe(lake);
  await (enlarged.element() as HTMLImageElement).decode();
});

it("keeps the same picks when moving between Discover, Apps and Mods", async () => {
  await page.viewport(1160, 760);
  pending();
  await using screen = await render(store("store"));
  const picks = (selector: string, root: Element) =>
    Array.from(root.querySelectorAll(`article [${selector}]`), (tile) =>
      tile.getAttribute(selector),
    );
  const category = () =>
    picks(
      "data-art",
      screen.getByRole("region", { name: "Creative tools", exact: true }).element(),
    );
  const creative = category();
  expect(screen.container.querySelector('article [data-art="zen"]')).toBeTruthy();
  expect(screen.container.querySelector('article [data-art="zed"]')).toBeTruthy();
  expect(screen.container.querySelector('article [data-art="storybook"]')).toBeNull();
  expect(creative).toHaveLength(2);
  await screen.getByRole("button", { name: "Next featured app" }).click();
  expect(category()).toEqual(creative);
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  expect(category()).toEqual(creative);
  await screen.getByRole("tab", { name: "Mods", exact: true }).click();
  // oracle-change(apps/web/src/components/launcher/StorePromo.browser.test.tsx): more pairs now appear between compact listings.
  await expect.poll(() => picks("data-mod", screen.container).length).toBeGreaterThan(2);
  const mods = picks("data-mod", screen.container);
  expect(mods.length % 2).toBe(0);
  expect(new Set(mods).size).toBe(mods.length);
});

// oracle-change(apps/web/src/components/launcher/StorePromo.browser.test.tsx): posters sit directly above the compact row without a surrounding card.
it("spans each plain column with rounded media", async () => {
  await page.viewport(1100, 800);
  // Narrower, equal and wider than the 16:10 frame.
  const apps = ["brave", "open-webui", "filmcraft"];
  await using screen = await render(
    <div style={{ width: 540 }}>
      {apps.map((id) => (
        <PromoCard
          key={id}
          id={id}
          name={id}
          pitch="Example"
          image={featureImage(id)}
          cta="View"
          onSelect={vi.fn()}
        />
      ))}
    </div>,
  );
  for (const id of apps) {
    const tile = screen.container.querySelector<HTMLElement>(`[data-art="${id}"]`)!;
    const image = tile.querySelector("img")!;
    await image.decode();
    const style = getComputedStyle(tile);
    expect(style.backgroundImage, id).toBe("none");
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(parseFloat(getComputedStyle(image.parentElement!).borderRadius)).toBeGreaterThan(0);
    const picture = image.getBoundingClientRect();
    expect(picture.width, id).toBeCloseTo(tile.clientWidth, 0);
    // No strip above a wide picture.
    expect(picture.top - tile.getBoundingClientRect().top, id).toBeCloseTo(0, 0);
  }
});

it.each(["ltr", "rtl"])(
  "renders high contrast artwork and action labels at narrow widths in %s",
  async (dir) => {
    await page.viewport(390, 800);
    const cards = [
      "t3",
      "storybook",
      "photocraft",
      "svgedit",
      "orca",
      "excalidraw",
      "comfyui",
      "openpencil",
      "ghostty",
    ];
    await using screen = await render(
      <div dir={dir} className="bg-background text-foreground">
        {cards.map((id) => (
          <PromoCard
            key={id}
            id={id}
            name={id}
            pitch="A sample description"
            image={featureImage(id)}
            action={<StoreActionButton installed={false}>Get</StoreActionButton>}
            cta="View app"
            onSelect={vi.fn()}
          />
        ))}
      </div>,
    );
    // Theme colors resolve to several color spaces, so read the painted sRGB pixel.
    const canvas = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    function rgb(color: string) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }
    function luminance(channels: number[]) {
      const [r, g, b] = channels.map((value) => {
        const v = value / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
    }
    function contrast(a: number[], b: number[]) {
      const first = luminance(a),
        second = luminance(b);
      return Math.max(first / second, second / first);
    }
    const tiles = screen.container.querySelectorAll("[data-art]");
    expect(tiles).toHaveLength(cards.length);
    for (const dark of [false, true]) {
      screen.container.classList.toggle("dark", dark);
      for (const tile of tiles) {
        const bg = rgb(getComputedStyle(tile.closest("[dir]")!).backgroundColor);
        for (const label of tile.querySelectorAll("button [id]")) {
          const style = getComputedStyle(label);
          expect(style.opacity).toBe("1");
          expect(contrast(rgb(style.color), bg), label.textContent ?? "").toBeGreaterThanOrEqual(
            4.5,
          );
        }
        const pill = getComputedStyle(tile.querySelector("[data-store-action]")!);
        expect(contrast(rgb(pill.color), rgb(pill.backgroundColor))).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);

it("pages Discover by two aligned columns, or one on narrow screens", async () => {
  await page.viewport(1160, 510);
  pending();
  onTestFinished(() => refreshTheme());
  applyThemeColorPreview(getDefaultThemeColors("dark"), "dark", undefined);
  await using screen = await render(store("store"));
  await loadStoreFont();
  const rail = screen.getByRole("region", { name: "Featured", exact: true });
  await expect.element(rail).toBeVisible();
  const main = screen.getByRole("main").element();
  const first = rail.element().querySelector("article")!;
  const track = first.parentElement!;
  const hero = rail.element().querySelector<HTMLElement>('[data-art="excalidraw"]')!;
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
    applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
    await expect.poll(left).toBeLessThan(1);
    await page.screenshot({ element: main, path: `test-results/discover-${width}-${theme}.png` });
    const art = image.getBoundingClientRect();
    const card = hero.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(track).columnGap);
    expect(card.width).toBeCloseTo(
      width === 360 ? track.clientWidth : (track.clientWidth - gap) / 2,
      0,
    );
    expect(art.width).toBeCloseTo(card.width, 0);
    expect(art.width / art.height).toBeCloseTo(image.naturalWidth / image.naturalHeight, 1);
    expect(art.top).toBeGreaterThanOrEqual(card.top - 1);
    expect(art.bottom).toBeLessThanOrEqual(card.bottom + 1);
    const title = rail.getByText("Excalidraw", { exact: true }).element();
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    const pitch = hero.querySelector('[id$="-pitch"]')!;
    const action = hero
      .querySelectorAll(":scope > div:last-child button")[1]!
      .getBoundingClientRect();
    const text = pitch.getBoundingClientRect();
    expect(text.top).toBeGreaterThan(art.bottom);
    expect(text.right).toBeLessThan(action.left);
    expect(title.getBoundingClientRect().left).toBeCloseTo(text.left, 0);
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
  // T3 Code is a Tier 1 app. Its mods still belong in the separate mod shelf.
  expect(featured.element().querySelector('[data-art="t3"]')).toBeTruthy();
  expect(featured.element().querySelector("[data-mod]")).toBeNull();
  const popular = screen.getByRole("region", { name: "Popular mods" });
  await expect.element(popular).toBeVisible();
  expect(popular.element().querySelector('[data-mod^="zen-"]')).toBeNull();
  expect(popular.element().querySelectorAll("article [data-mod]")).toHaveLength(2);
  const tile = popular.element().querySelector('[data-mod="memos-carry-unfinished"]')!;
  // The app's icon sits on the corner of the mod's own icon, beside the name.
  const [photo, art, icon] = tile.querySelectorAll("img");
  await Promise.all([photo!.decode(), art!.decode(), icon!.decode()]);
  const bounds = art!.getBoundingClientRect();
  const badge = icon!.getBoundingClientRect();
  expect(bounds.top).toBeGreaterThan(photo!.getBoundingClientRect().bottom);
  expect(badge.width).toBeCloseTo(badge.height, 0);
  expect(badge.right).toBeGreaterThan(bounds.right);
  expect(badge.left).toBeLessThan(bounds.right);
  expect(badge.bottom).toBeGreaterThan(bounds.bottom);
  expect(badge.top).toBeLessThan(bounds.bottom);
  await expect
    .element(popular.getByRole("button", { name: "View Carry unfinished" }))
    .not.toBeInTheDocument();
  await popular.getByRole("button", { name: "View all mods" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
});

it("keeps installed and queued mods off Discover and Mods highlights", async () => {
  await page.viewport(1280, 800);
  pending(
    [sourcePackages["excalidraw-code"], sourcePackages["excalidraw-slides"]].map<ReviewedMod>(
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
    await expect.element(rail.getByText("Carry unfinished", { exact: true }).first()).toBeVisible();
    expect(rail.element().querySelectorAll("article [data-mod]")).toHaveLength(2);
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
  "opens %s from Discover with three offline screenshots",
  async (id) => {
    using _offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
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
    const imgs = Array.from(
      photos.element().querySelectorAll<HTMLImageElement>("button[aria-pressed] img"),
    ).slice(appPromo(id) ? 1 : 0);
    expect(imgs).toHaveLength(3);
    await Promise.all(imgs.map((img) => img.decode()));
  },
);
