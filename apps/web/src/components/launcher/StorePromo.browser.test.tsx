import { shuffled, weightedShuffle } from "@agent-native/shell/storeShuffle";
import { storePalettes } from "./storePalette";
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
import { FeaturedRail, PromoCard } from "./FeaturedRail";
import { editors } from "./library";
import { LauncherHome } from "./LauncherHome";
import { hasOpenAppIcon } from "./openAppIcons";
import { featureImage } from "./StoreArt";
import { descriptionFor } from "./storeDescriptions";
import { desktopPromoIds, featuredPitch, featuredStoreApps } from "./storeFeatured";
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
          image={featureImage(id)}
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

it("gives creative and developer tools a modest lead without locking out other apps", () => {
  const picks = ["creative", "development", "other"];
  const leads = picks.map(() => 0);
  for (let seed = 1; seed <= 3000; seed++) {
    const first = weightedShuffle(picks, seed, (item) => (item === "other" ? 1 : 1.4))[0]!;
    const index = picks.indexOf(first);
    leads[index] = leads[index]! + 1;
  }
  for (const count of leads.slice(0, 2)) {
    expect(count / leads[2]!).toBeGreaterThan(1.2);
    expect(count / leads[2]!).toBeLessThan(1.6);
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
        {["one", "two"].map((id) => (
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

it("reserves the whole Featured rail and each neighboring pair without changing the picks", () => {
  const ids = ["excalidraw", "photocraft", "hyperframes", "figcraft"];
  const featured = storePalettes(ids);
  const families = featured.map((item) => item.family);
  expect(new Set(families).size).toBe(ids.length);
  expect(featured[1]).toEqual(storePalettes(["photocraft"])[0]);
  for (const pair of [
    ["lightcraft", "svgedit"],
    ["design", "squoosh"],
    ["materialcraft", "cadcraft"],
  ]) {
    const colors = storePalettes(pair, featured);
    expect(new Set([...families, ...colors.map((item) => item.family)]).size).toBe(6);
    expect(storePalettes(pair, featured.toReversed())).toEqual(colors);
    const next = storePalettes(["opencode", "code-server"], colors);
    expect(new Set([...next, ...colors].map((item) => item.family)).size).toBe(4);
  }
  expect(storePalettes(["zen:ask-my-tabs"])).toEqual(storePalettes(["zen-ask-my-tabs"]));
  expect(storePalettes([])).toEqual([]);
  const related = storePalettes([
    "excalidraw",
    "hyperframes",
    "ghostty",
    "openpencil",
    "drawio",
    "memos",
  ]);
  for (let i = 1; i < related.length; i++) expect(related[i]?.tone).not.toBe(related[i - 1]?.tone);
  const following = storePalettes(
    ["openpencil", "hyperframes"],
    storePalettes(["ghostty", "excalidraw"]),
  );
  expect(following.every(({ tone }) => tone !== "purple" && tone !== "coral")).toBe(true);
});

it("keeps distinct Store palettes when moving between Discover, Apps and Mods", async () => {
  await page.viewport(1160, 760);
  pending();
  await using screen = await render(store("store"));
  const colors = (section: Element) =>
    Array.from(
      section.querySelectorAll<HTMLElement>("article [data-palette]"),
      (card) => card.dataset.palette,
    );
  const category = () =>
    screen.getByRole("region", { name: "Creative tools", exact: true }).element();
  const hero = screen.getByRole("region", { name: "Featured", exact: true }).element();
  const creative = colors(category());
  expect(screen.container.querySelector('article [data-art="zen"]')).toBeTruthy();
  expect(screen.container.querySelector('article [data-art="zed"]')).toBeTruthy();
  expect(screen.container.querySelector('article [data-art="storybook"]')).toBeNull();
  expect(creative).toHaveLength(2);
  expect(new Set([...colors(hero), ...creative]).size).toBe(10);
  await screen.getByRole("button", { name: "Next featured app" }).click();
  expect(colors(category())).toEqual(creative);
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  expect(colors(category())).toEqual(creative);
  await screen.getByRole("tab", { name: "Mods", exact: true }).click();
  // oracle-change(apps/web/src/components/launcher/StorePromo.browser.test.tsx): more pairs now appear between compact listings.
  await expect.poll(() => colors(screen.container).length).toBeGreaterThan(2);
  const tiles = colors(screen.container);
  expect(tiles.length % 2).toBe(0);
  for (let i = 0; i < tiles.length; i += 2) expect(tiles[i]).not.toBe(tiles[i + 1]);
  const ids = Array.from(screen.container.querySelectorAll("article [data-mod]"), (tile) =>
    tile.getAttribute("data-mod"),
  );
  expect(new Set(ids).size).toBe(ids.length);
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
      <div dir={dir}>
        {cards.map((id) => (
          <PromoCard
            key={id}
            id={id}
            name={id}
            pitch="A sample description"
            image={featureImage(id)}
            action={<button type="button">Get</button>}
            cta="View app"
            onSelect={vi.fn()}
          />
        ))}
      </div>,
    );
    const rgb = (color: string) => color.match(/[\d.]+/g)!.map(Number);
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
        const ends = getComputedStyle(tile.querySelector("[data-palette]")!).backgroundImage.match(
          /rgb\([^)]+\)/g,
        )!;
        expect(ends.length).toBeGreaterThanOrEqual(2);
        const action = getComputedStyle(tile.querySelector("button:last-child")!);
        const pill = rgb(action.backgroundColor);
        const alpha = pill[3] ?? 1;
        for (const end of ends) {
          const bg = rgb(end);
          for (const label of tile.querySelectorAll("button:first-child > [id]")) {
            const style = getComputedStyle(label);
            expect(style.opacity).toBe("1");
            expect(contrast(rgb(style.color), bg), label.textContent ?? "").toBeGreaterThanOrEqual(
              4.5,
            );
          }
          const button = bg.map((value, i) => value * (1 - alpha) + pill[i]! * alpha);
          expect(contrast(rgb(action.color), button)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  },
);

it("shows one full-width Discover hero with its whole picture and working arrows", async () => {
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
    applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
    await expect.poll(left).toBeLessThan(1);
    await page.screenshot({ element: main, path: `test-results/discover-${width}-${theme}.png` });
    const art = image.getBoundingClientRect();
    const card = hero.getBoundingClientRect();
    expect(card.width).toBeCloseTo(track.clientWidth, 0);
    expect(art.width).toBeGreaterThan(card.width / 2);
    expect(art.width / art.height).toBeCloseTo(image.naturalWidth / image.naturalHeight, 1);
    expect(art.top).toBeGreaterThanOrEqual(card.top - 1);
    expect(art.bottom).toBeLessThanOrEqual(card.bottom + 1);
    const title = rail.getByText("HyperFrames", { exact: true }).element();
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    const pitch = hero.querySelector("button")!.querySelectorAll("span")[1]!;
    const action = hero.querySelectorAll("button")[1]!.getBoundingClientRect();
    const text = pitch.getBoundingClientRect();
    expect(text.bottom).toBeLessThan(action.top);
    if (width === 360) expect(text.top).toBeGreaterThan(art.bottom);
    else expect(text.right).toBeLessThan(art.left);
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
  expect(badge.left - bounds.left).toBeCloseTo(16, 0);
  expect(badge.bottom).toBeGreaterThan(bounds.bottom);
  expect(badge.top).toBeLessThan(bounds.bottom);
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
