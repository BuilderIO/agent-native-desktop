import { workspaceAppArtwork } from "@agent-native/shell";
import { descriptionFor } from "./storeDescriptions";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { page, userEvent } from "vite-plus/test/browser";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { univerEditorSpec, univerFormulaHelperSha256 } from "@agent-native/shell/editorSources";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import storeModOrder from "../../../../../agent-native/upstream/packages/mods/desktop/store/store-mod-order.json";
import { appPromo, appSlides } from "./storeAppPromos";
import { inlineModIds, storeModRank } from "./storeModPromos";
import pdfcraftIcon from "./icons/pdfcraft.png";
import { modIcon, modImages, modVideo } from "./ModArtwork";
import { isPromoTile, ModCard, ModGrid } from "./ModCard";
import { galleryImages, ScreenshotGallery } from "./StoreGallery";
import "~/index.css";

it("shows the lead T3 video and packages each new mod with its own media", () => {
  expect(storeModOrder.byApp.t3[0]).toBe("j3-code");
  const ids = [
    "j3-code",
    "foyer",
    "foyer-fleet",
    "foyer-activity",
    "workspace-panel",
    "image-switcher",
    "captains",
  ];
  for (const id of ids) {
    expect(isPromoTile({ appId: "t3", promoId: id })).toBe(true);
    expect(modVideo(id)?.src).toBeTruthy();
  }
  expect(new Set(ids.map(modIcon)).size).toBe(ids.length);
});

it.each([
  ["pireel", "pireel-import-captions", "pireel-correct-all", 3, 2],
  ["actual-budget", "actual-budget-check-balances", "actual-budget-find-repeats", 2, 1],
] as const)(
  "shows distinct, readable artwork for %s and its mods",
  async (id, first, second, count, pictures) => {
    const studio = galleryImages(id) ?? [];
    const imported = modImages(first);
    const corrected = modImages(second);
    expect(modImages(id)).toEqual(imported);
    expect(studio).toHaveLength(count);
    expect(imported).toHaveLength(pictures);
    expect(corrected).toHaveLength(pictures);
    const images = new Set([...studio, ...imported, ...corrected]);
    expect(images.size).toBe(count + pictures * 2);
    for (const url of images) {
      const image = new Image();
      image.src = url;
      await image.decode();
      expect(image.naturalWidth).toBeGreaterThanOrEqual(640);
    }
  },
);

it("keeps Get, cancellation and removal separate from opening a mod", async () => {
  const get = vi.fn();
  const cancel = vi.fn();
  const remove = vi.fn();
  const view = (pending = false, installed = false) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModCard
        name="Compact rows"
        summary="Show more rows."
        icon={null}
        installed={installed}
        pending={pending}
        onGet={get}
        onCancel={cancel}
        onRemove={remove}
      >
        <p>Preview</p>
      </ModCard>
    </GTProvider>
  );
  await using screen = await render(view());
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Compact rows").click();
  await expect.element(screen.getByText("Preview")).toBeVisible();
  expect(get).not.toHaveBeenCalled();
  await button("Get Compact rows").click();
  expect(get).toHaveBeenCalledTimes(1);
  await screen.rerender(view(true));
  await button("Back to mods").click();
  const ring = screen.getByRole("progressbar", { name: "Installing… Compact rows" });
  await expect.element(ring).toBeVisible();
  expect(ring.element().hasAttribute("aria-valuenow")).toBe(false);
  expect(button("Get Compact rows").query()).toBeNull();
  await button("Cancel Compact rows").click();
  expect(cancel).toHaveBeenCalledTimes(1);
  await screen.rerender(view());
  expect(ring.query()).toBeNull();
  await button("Get Compact rows").click();
  await screen.rerender(view(false, true));
  await button("Manage Compact rows").click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  expect(get).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(1);
});

it.each(["View progress", "View chat"])(
  "keeps %s clickable without underlining the label",
  async (label) => {
    const open = vi.fn(() => Promise.resolve());
    const pending = label === "View progress";
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ModCard
          name="Compact rows"
          summary="Show more rows."
          installed={!pending}
          pending={pending}
          onGet={vi.fn()}
          viewProgress={open}
        />
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Compact rows", exact: true }).click();
    const link = screen.getByRole("button", { name: label });
    await link.hover();
    expect(getComputedStyle(link.element()).cursor).toBe("pointer");
    expect(getComputedStyle(link.element()).textDecorationLine).toBe("none");
    await link.click();
    expect(open).toHaveBeenCalledOnce();
  },
);

it("keeps local drafts in their own galleries and omits unrelated setup views", () => {
  const saved = "figcraft:" + sourcePackages["figcraft-explode-layers"].patchId;
  expect(modImages(saved)).toHaveLength(2);
  expect(modImages(saved)).toEqual(modImages("figcraft-explode-layers"));
  expect(modIcon(saved)).toBe(modIcon("figcraft-explode-layers"));
  expect(modVideo(saved)).toEqual(modVideo("figcraft-explode-layers"));
  expect(modVideo("figcraft-explode-layers")).toMatchObject({ width: 1280, height: 800 });
  const installed = "pdfcraft:" + sourcePackages["pdfcraft-find-duplicates"].patchId;
  expect(modIcon(installed)).toBeTruthy();
  expect(modIcon(installed)).toBe(modIcon("pdfcraft-find-duplicates"));
  expect(modIcon(installed)).not.toBe(modIcon("pdfcraft-find-blanks"));
  expect(modImages(installed)).toEqual(galleryImages("pdfcraft-find-duplicates"));
  for (const id of [
    "hyperframes-copy-chapters",
    "jspaint-mirror-brush",
    "univer-keep-latest",
    "photocraft-history",
    "vectorcraft-compare-gaps",
    "vectorcraft-flag-fractional-edges",
  ]) {
    expect(modImages(id), id).toHaveLength(1);
  }
  expect(modImages("lightcraft-darkroom")).toHaveLength(3);
  const turbo = modImages("photocraft-turbo");
  expect(turbo).toHaveLength(3);
  expect(new Set(turbo).size).toBe(3);
  expect(modVideo("photocraft-turbo")).toMatchObject({ width: 1280, height: 800 });
  const images = new Set<string>();
  for (const id of [
    "photocraft:agent-mentions",
    "figcraft:agent-mentions",
    "figcraft-simulate-colorblindness",
    "excalidraw-agent-mentions",
    "local-assistant-mentions",
    "posthog-pin-baseline",
    "opendaw-select-alternates",
    "univer-agent-mentions",
    "univer-compare-sheets",
    "univer-split-rows",
    "univer-quick-pivot",
    "univer-highlight-duplicates",
    "univer-formula-auditor",
    "univer-unpivot-columns",
    "univer-match-names",
    "openpencil-remap-fonts",
    "pdfcraft-find-blanks",
    "pdfcraft-find-duplicates",
    "deckcraft-estimate-pacing",
    "deckcraft-flag-overflow",
    "wordcraft-find-repeats",
    "wordcraft-check-acronyms",
    "designcraft-size-cover",
    "designcraft-weigh-copies",
    "cadcraft-total-paths",
    "cadcraft-group-circles",
    "filmcraft-copy-chapters",
    "filmcraft-zoom-clicks",
    "soundcraft-select-alternates",
    "soundcraft-strum-chords",
    "materialcraft-find-dead-ends",
    "materialcraft-trace-impact",
    "effectcraft-find-gaps",
    "effectcraft-find-busy-frames",
    "gridcraft-unpivot-columns",
    "gridcraft-compare-sheets",
    "notecraft-show-backlinks",
    "notecraft-find-broken-links",
    "mailcraft-split-inbox",
    "mailcraft-check-audience",
    "lightcraft-focus-peaking",
    "lightcraft-blink-compare",
    "excalidraw-run-diagram",
    "solidcraft-check-bed-fit",
    "solidcraft-compare-blanks",
    "texturecraft-check-seams",
    "texturecraft-budget-maps",
    "calendar-focus-blocks",
    "code-server:route-comments",
    "code-server:modern-workbench",
    "code-server:vertical-tabs",
    "brave:ask-my-tabs",
    "zen:smart-history",
    "memos:carry-unfinished",
    "memos:split-headings",
    "comfyui:trace-inputs",
    "comfyui:compare-workflows",
    "open-webui:compare-answers",
    "open-webui:collect-code",
    "openclaw:prompt-preflight",
    "openclaw:session-brief-export",
    "svgedit:select-matching-paint",
    "svgedit:merge-shades",
    "graphviz:trace-branch",
    "graphviz:shortest-route",
    "jsoncrack:create-patch",
    "jsoncrack:find-outliers",
    "dbeaver:query-studio",
    "mail-priority-inbox",
    "mail-split-pane",
    "mail-compose-dock",
  ]) {
    const frames = modImages(id);
    expect(frames, id).toHaveLength(2);
    for (const frame of frames) {
      expect(images.has(frame), id).toBe(false);
      images.add(frame);
    }
  }
  expect(modImages("univer-formula-auditor")).toEqual(galleryImages("univer-formula-auditor"));
  expect(modImages("univer-unpivot-columns")).toEqual(galleryImages("univer-unpivot-columns"));
  expect(modImages("univer-match-names")).toEqual(galleryImages("univer-match-names"));
  expect(modImages("openpencil-remap-fonts")).toEqual(galleryImages("openpencil-remap-fonts"));
  expect(modImages("pdfcraft-find-blanks")).toEqual(galleryImages("pdfcraft-find-blanks"));
  expect(modImages("deckcraft-estimate-pacing")).toEqual(
    galleryImages("deckcraft-estimate-pacing"),
  );
  expect(modImages("deckcraft-flag-overflow")).toEqual(galleryImages("deckcraft-flag-overflow"));
  expect(modImages("wordcraft-find-repeats")).toEqual(galleryImages("wordcraft-find-repeats"));
  expect(modImages("wordcraft-check-acronyms")).toEqual(galleryImages("wordcraft-check-acronyms"));
  expect(modImages("designcraft-size-cover")).toEqual(galleryImages("designcraft-size-cover"));
  expect(modImages("designcraft-weigh-copies")).toEqual(galleryImages("designcraft-weigh-copies"));
  expect(modImages("cadcraft-total-paths")).toEqual(galleryImages("cadcraft-total-paths"));
  expect(modImages("cadcraft-group-circles")).toEqual(galleryImages("cadcraft-group-circles"));
  expect(modImages("filmcraft-copy-chapters")).toEqual(galleryImages("filmcraft-copy-chapters"));
  expect(modImages("filmcraft-zoom-clicks")).toEqual(galleryImages("filmcraft-zoom-clicks"));
  expect(modImages("soundcraft-select-alternates")).toEqual(
    galleryImages("soundcraft-select-alternates"),
  );
  expect(modImages("soundcraft-strum-chords")).toEqual(galleryImages("soundcraft-strum-chords"));
  expect(modImages("materialcraft-find-dead-ends")).toEqual(
    galleryImages("materialcraft-find-dead-ends"),
  );
  expect(modImages("materialcraft-trace-impact")).toEqual(
    galleryImages("materialcraft-trace-impact"),
  );
  expect(modImages("effectcraft-find-gaps")).toEqual(galleryImages("effectcraft-find-gaps"));
  expect(modImages("effectcraft-find-busy-frames")).toEqual(
    galleryImages("effectcraft-find-busy-frames"),
  );
  expect(modImages("gridcraft-unpivot-columns")).toEqual(
    galleryImages("gridcraft-unpivot-columns"),
  );
  expect(modImages("gridcraft-compare-sheets")).toEqual(galleryImages("gridcraft-compare-sheets"));
  for (const id of [
    "notecraft-show-backlinks",
    "notecraft-find-broken-links",
    "mailcraft-split-inbox",
    "mailcraft-check-audience",
    "vectorcraft-compare-gaps",
    "vectorcraft-flag-fractional-edges",
    "lightcraft-focus-peaking",
    "lightcraft-blink-compare",
    "lightcraft-darkroom",
  ]) {
    expect(modImages(id)).toEqual(galleryImages(id));
  }
  expect(modImages("solidcraft-check-bed-fit")).toEqual(galleryImages("solidcraft-check-bed-fit"));
  expect(modImages("solidcraft-compare-blanks")).toEqual(
    galleryImages("solidcraft-compare-blanks"),
  );
  expect(modImages("texturecraft-check-seams")).toEqual(galleryImages("texturecraft-check-seams"));
  expect(modImages("texturecraft-budget-maps")).toEqual(galleryImages("texturecraft-budget-maps"));
  // oracle-change: Meeting Briefs uses its icon until it has a new capture.
  expect(modImages("calendar-meeting-briefs")).toEqual([]);
  expect(galleryImages("plannotator")).toHaveLength(1);
  expect(modImages("univer:" + univerEditorSpec.reviewedPatchSha256)).toHaveLength(1);
  expect(modImages("univer:" + univerFormulaHelperSha256)).toHaveLength(1);
  expect(modImages("t3:independent-theme")).toHaveLength(2);
  expect(modImages("figcraft:independent-theme")).toEqual([]);
  expect(modImages("helio:custom-scale")).toEqual(galleryImages("helio"));
  expect(modImages("figcraft:color-variants")).toHaveLength(1);
  expect(modImages("figcraft:photo-copy")).toHaveLength(1);
  expect(modImages("appflowy:assistant")).toHaveLength(1);
  expect(modImages("zed:agent-tasks")).toHaveLength(1);
  expect(modImages("ghostty:assistant-handoff")).toHaveLength(1);
  expect(modImages("photocraft:agent-mentions")).toEqual(galleryImages("photocraft-mentions"));
  expect(modImages("figcraft:agent-mentions")).toEqual(galleryImages("figcraft-mentions"));
  expect(modImages("pdfcraft:agent-mentions")).toEqual([]);
  expect(modImages("mail-compose-dock")).not.toContain(galleryImages("mail-compose-dock")![0]);
});

it.each([
  ["pdfcraft-find-duplicates", "Find duplicate pages", "Spot repeats in a merged PDF.", "pdfcraft"],
  ["calendar-focus-blocks", "Focus Blocks", "Block focus time", "calendar-2"],
  ["mail-split-pane", "Split Reading Pane", "Read mail beside your inbox.", "mail-2"],
])(
  "keeps the %s landscape lead and localized heading consistent through navigation",
  async (id, name, pitch, appId) => {
    await page.viewport(800, 680);
    const get = vi.fn();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div style={{ width: 720 }}>
          <ModCard
            name={name}
            appId={appId}
            promoId={id}
            summary={pitch}
            onGet={get}
            installed={false}
          />
        </div>
      </GTProvider>,
    );
    const card = screen.container.querySelector<HTMLElement>("[data-mod-card]")!;
    const image = card.querySelector<HTMLImageElement>("img:not([width])")!;
    await image.decode();
    await expect.element(screen.getByText(pitch)).toBeVisible();
    await page.screenshot({ element: card, path: `test-results/tile-${id}.png` });
    const appIcon = card.querySelector<HTMLImageElement>("[aria-hidden] img");
    expect(appIcon?.getAttribute("src")).toBe(
      appId === "pdfcraft" ? pdfcraftIcon : workspaceAppArtwork(appId),
    );
    await screen.getByRole("button", { name, exact: true }).click();
    const group = screen.getByRole("group", { name: "Screenshots" }).element();
    const frames = group.querySelectorAll<HTMLImageElement>('img:not([alt=""])');
    expect(frames).toHaveLength(2);
    expect(frames[0]!.src).toBe(image.src);
    expect(screen.getByText(pitch).elements()).toHaveLength(1);
    await Promise.all(Array.from(frames, (frame) => frame.decode()));
    await page.screenshot({ element: group, path: `test-results/frames-${id}.png` });
    expect(get).not.toHaveBeenCalled();
  },
);

it.each([
  [1, 0],
  [3, 2],
])("shows an app with %i mods as %i tiles, then rows", async (count, tiles) => {
  await page.viewport(1100, 900);
  const ids = [
    "univer-split-rows",
    "univer-quick-pivot",
    "univer-keep-latest",
    "univer-compare-sheets",
  ].slice(0, count);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="@container" style={{ width: 1000 }}>
        <ModGrid
          items={ids.map((id) => ({
            key: id,
            promo: isPromoTile({ promoId: id }),
            node: (
              <ModCard
                name={id}
                appId="univer"
                promoId={id}
                summary={id}
                installed={false}
                onGet={vi.fn()}
              />
            ),
          }))}
        />
      </div>
    </GTProvider>,
  );
  expect(screen.container.querySelectorAll("[data-mod-card]")).toHaveLength(tiles);
  for (const id of ids)
    await expect.element(screen.getByRole("button", { name: "Get " + id })).toBeVisible();
});

it.each([320, 980])(
  "retains the full Picker conversation on the tile, strip and enlarged view at %i px",
  async (width) => {
    await page.viewport(width + 40, 900);
    const theme = width === 320 ? "dark" : "light";
    applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
    onTestFinished(() => refreshTheme());
    const id = "browser-element-picker";
    const name = "Browser Element Picker";
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div
          className={width === 320 ? "dark bg-background text-foreground" : ""}
          style={{ width }}
        >
          <ModCard
            name={name}
            appId="t3"
            promoId={id}
            summary="Point at an element."
            installed={false}
            onGet={vi.fn()}
          />
        </div>
      </GTProvider>,
    );
    const lead = screen.container.querySelector<HTMLImageElement>(
      "[data-mod-card] img:not([width])",
    )!;
    await lead.decode();
    expect(lead.naturalWidth / lead.naturalHeight).toBeCloseTo(1.6, 2);
    const card = screen.getByRole("article").element();
    const cover = card.getBoundingClientRect();
    const leadFrame = lead.getBoundingClientRect();
    expect(leadFrame.width / leadFrame.height).toBeCloseTo(
      lead.naturalWidth / lead.naturalHeight,
      2,
    );
    const badge = card.querySelector<HTMLImageElement>("[aria-hidden] img")!;
    await badge.decode();
    const icon = badge.getBoundingClientRect();
    expect(icon.bottom).toBeLessThanOrEqual(cover.bottom);
    expect(icon.top).toBeGreaterThan(leadFrame.bottom);
    // oracle-change(apps/web/src/components/launcher/ModCard.browser.test.tsx): the compact row fits Get alongside the icon at both widths.
    const install = screen.getByRole("button", { name: "Get " + name }).element();
    expect(install.getBoundingClientRect().top).toBeLessThan(icon.bottom);
    await page.screenshot({ element: card, path: `test-results/picker-${width}.png` });
    await screen.getByRole("button", { name, exact: true }).click();
    const frames = screen.getByRole("button", { name: /^Enlarge / }).elements();
    expect(frames).toHaveLength(2);
    await Promise.all(frames.map((button) => button.querySelector("img")!.decode()));
    await page.screenshot({
      element: screen.getByRole("article").element(),
      path: `test-results/detail-${width}.png`,
    });
    const title = screen
      .getByRole("heading", { name, exact: true })
      .element()
      .getBoundingClientRect();
    const get = screen
      .getByRole("button", { name: "Get " + name })
      .element()
      .getBoundingClientRect();
    expect(get.top >= title.bottom).toBe(width === 320);
    expect(screen.getByRole("button", { name: "Show more" }).query()).toBeNull();
    const copy = screen.getByText(descriptionFor(id)!, { exact: true }).element();
    for (const frame of frames) {
      const rect = frame.getBoundingClientRect();
      const img = frame.querySelector("img")!;
      // oracle-change: The app badge identifies the gallery once on its lead image.
      expect(frame.querySelector<HTMLImageElement>("[aria-hidden] img")?.src).toBe(
        frame === frames[0] ? badge.src : undefined,
      );
      await img.decode();
      expect(rect.top).toBeCloseTo(frames[0]!.getBoundingClientRect().top);
      expect(rect.width / rect.height).toBeCloseTo(img.naturalWidth / img.naturalHeight, 2);
      expect(rect.bottom).toBeLessThan(copy.getBoundingClientRect().top);
    }
    expect(copy.scrollHeight).toBeLessThanOrEqual(copy.clientHeight + 1);
    const image = frames[0]!.querySelector("img")!;
    expect(image.src).toBe(lead.src);
    expect(getComputedStyle(image).objectFit).toBe("contain");
    expect(getComputedStyle(image).transform).toBe("none");
    await screen.getByRole("button", { name: /Enlarge .*1 of 2/ }).click();
    const zoom = page.getByRole("dialog").getByRole("img").element() as HTMLImageElement;
    await zoom.decode();
    expect(zoom.src).toBe(lead.src);
    expect(getComputedStyle(zoom).objectFit).toBe("contain");
    await userEvent.keyboard("{Escape}");
  },
);

it("stacks sidebar screenshots and reveals the remaining frame without changing the zoom order", async () => {
  const images = galleryImages("mail-2")!;
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div style={{ width: 268 }}>
        <ScreenshotGallery images={images} name="Mail" stacked />
      </div>
    </GTProvider>,
  );
  const frames = screen.getByRole("button", { name: /^Enlarge / });
  expect(frames.elements()).toHaveLength(2);
  await Promise.all(frames.elements().map((frame) => frame.querySelector("img")!.decode()));
  const [first, second] = frames.elements();
  expect(second!.getBoundingClientRect().top).toBeGreaterThan(
    first!.getBoundingClientRect().bottom,
  );
  await screen.getByRole("button", { name: "Show more" }).click();
  expect(frames.elements()).toHaveLength(3);
  await screen.getByRole("button", { name: /Enlarge .*3 of 3/ }).click();
  await expect
    .element(page.getByRole("dialog").getByRole("img"))
    .toHaveAttribute("src", images[2]!);
  await userEvent.keyboard("{Escape}");
});

it("keeps installed mods compact and puts sidebar actions below the title", async () => {
  applyThemeColorPreview(getDefaultThemeColors("dark"), "dark", undefined);
  onTestFinished(() => refreshTheme());
  const name = "Split Reading Pane";
  const view = (width: number) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="dark bg-background text-foreground" style={{ width }}>
        <ModCard
          name={name}
          summary="Read mail beside your inbox."
          appId="mail-2"
          promoId="mail-split-pane"
          sidebar
          installed
          onGet={vi.fn()}
          onRemove={vi.fn()}
        />
      </div>
    </GTProvider>
  );
  await page.viewport(600, 950);
  await using screen = await render(view(268));
  const row = screen.getByRole("article").element();
  await page.screenshot({ element: row, path: "test-results/narrow.png" });
  expect(row.hasAttribute("data-mod-card")).toBe(false);
  expect(row.scrollWidth).toBeLessThanOrEqual(268);
  await screen.getByRole("button", { name, exact: true }).click();
  for (const width of [268, 512]) {
    await screen.rerender(view(width));
    const title = screen.getByRole("heading", { name, exact: true }).element();
    const manage = screen.getByRole("button", { name: "Manage " + name }).element();
    expect(manage.getBoundingClientRect().top).toBeGreaterThan(
      title.getBoundingClientRect().bottom,
    );
    const frames = screen.getByRole("button", { name: /^Enlarge / }).elements();
    await Promise.all(frames.map((button) => button.querySelector("img")!.decode()));
    expect(frames[1]!.getBoundingClientRect().top).toBeGreaterThan(
      frames[0]!.getBoundingClientRect().bottom,
    );
    await page.screenshot({
      element: screen.getByRole("article").element(),
      path: `test-results/sidebar-${width}.png`,
    });
  }
});

it("loads two distinct 16:10 previews for each local diagram and writing command", async () => {
  const seen = new Set<string>();
  for (const id of [
    "drawdb:copy-join",
    "drawdb:find-unindexed-keys",
    "stackedit:paste-table",
    "stackedit:check-anchors",
    "mermaid:rename-node",
    "mermaid:number-edges",
  ]) {
    const images = modImages(id);
    expect(images, id).toHaveLength(2);
    for (const url of images) {
      const image = new Image();
      image.src = url;
      await image.decode();
      expect(image.naturalWidth * 10).toBe(image.naturalHeight * 16);
      expect(image.naturalWidth).toBeGreaterThanOrEqual(1280);
      seen.add(url);
    }
  }
  expect(seen.size).toBe(12);
});

it("retains illustrated mods in the native app tab after installation", async () => {
  const renderCard = (installed: boolean) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModCard
        name="Cursor mode"
        summary="Use familiar shortcuts."
        appId="zed"
        promoId="zed:cursor-mode"
        sidebar
        installed={installed}
        onGet={vi.fn()}
        onRemove={vi.fn()}
      />
    </GTProvider>
  );
  await using screen = await render(renderCard(false));
  const card = screen.container.querySelector('[data-mod-card="zed:cursor-mode"]');
  expect(card).toBeTruthy();
  await screen.rerender(renderCard(true));
  expect(screen.container.querySelector('[data-mod-card="zed:cursor-mode"]')).toBe(card);
  await expect.element(screen.getByRole("button", { name: "Manage Cursor mode" })).toBeEnabled();
});

it("introduces Check tap zones once and keeps both screenshots accessible", async () => {
  await page.viewport(1120, 760);
  const summary = "Highlight small or overlapping touch targets.";
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModCard
        detailOnly
        name="Check tap zones"
        appName="Design"
        appId="design"
        promoId="design-check-tap-zones"
        summary={summary}
        installed={false}
        onGet={vi.fn()}
      />
    </GTProvider>,
  );
  const group = screen.getByRole("group", { name: "Screenshots" });
  expect(group.getByRole("button", { name: /Enlarge/ }).elements()).toHaveLength(2);
  expect(group.element().textContent).not.toContain("Screenshots");
  expect(screen.getByText(summary, { exact: true }).elements()).toHaveLength(1);
  await Promise.all(Array.from(group.element().querySelectorAll("img"), (img) => img.decode()));
  await page.screenshot({
    element: screen.getByRole("article").element(),
    path: "test-results/design-gallery.png",
  });
});

it("couples FigCraft ordering and video previews to synced agent-native metadata and includes Anarlog gallery", async () => {
  const expectedTopFour = [
    "figcraft-explode-layers",
    "figcraft-classic",
    "figcraft-stress-test-text",
    "figcraft-compare-gaps",
  ];
  expect(storeModOrder.byApp.figcraft.slice(0, 4)).toEqual(expectedTopFour);
  expect(inlineModIds).toContain(expectedTopFour[0]);
  expect(inlineModIds).toContain(expectedTopFour[1]);
  expect([...expectedTopFour].sort((a, b) => storeModRank(a) - storeModRank(b))).toEqual(
    expectedTopFour,
  );

  for (const id of expectedTopFour) {
    expect(modVideo(id), id).toMatchObject({ width: 1280, height: 800 });
    const shots = modImages(id);
    expect(shots.length, id).toBeGreaterThanOrEqual(2);
    for (const url of shots) {
      const image = new Image();
      image.src = url;
      await image.decode();
      expect(image.naturalWidth * 10, id).toBe(image.naturalHeight * 16);
      expect(image.naturalWidth, id).toBeGreaterThanOrEqual(1280);
    }
  }

  const anarlogPromo = appPromo("anarlog");
  expect(anarlogPromo).toBeTruthy();
  expect(anarlogPromo?.poster).toBeTruthy();
  const slides = appSlides("anarlog") ?? [];
  expect(slides).toHaveLength(3);
  expect(slides[0]?.clip?.src).toBeTruthy();
  expect(slides[1]?.src).toContain("anarlog-memo.webp");
  expect(slides[2]?.src).toContain("anarlog-playback.webp");
});
