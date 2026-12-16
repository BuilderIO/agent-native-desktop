import { descriptionFor } from "./storeDescriptions";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { page, userEvent } from "vite-plus/test/browser";
import german from "../../i18n/translations/de.json";
import { CommentPreview } from "./CommentPreview";
import { modImages } from "./ModArtwork";
import { ModCard } from "./ModCard";
import { galleryImages } from "./StoreGallery";
import thread from "./mod-promo/photocraft-comments-2.webp";
import "~/index.css";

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
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  expect(get).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("shows the selected layer’s thread before the empty composer and enlarges the original", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommentPreview />
    </GTProvider>,
  );
  const lead = screen.container.querySelector<HTMLImageElement>(
    "[data-mod-card] img:not([width])",
  )!;
  await lead.decode();
  expect(lead.getAttribute("src")).toBe(thread);
  await screen.getByRole("button", { name: "Layer comments" }).click();
  const group = screen.getByRole("group", { name: "Screenshots" });
  await expect.element(group.getByText("Leave a note on the selected layer.")).toBeVisible();
  await group.getByRole("button", { name: /Enlarge .*1 of 2/ }).click();
  const dialog = page.getByRole("dialog", { name: "Layer comments" });
  await expect.element(dialog.getByRole("img")).toHaveAttribute("src", thread);
  await dialog.getByRole("button", { name: "Next screenshot" }).click();
  await expect
    .element(dialog.getByRole("img"))
    .toHaveAttribute("src", galleryImages("photocraft-comments")![0]!);
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(screen.getByRole("button", { name: "Layer comments" })).toHaveFocus();
});

it("keeps local drafts in their own galleries and omits unrelated setup views", () => {
  const images = new Set<string>();
  for (const id of [
    "photocraft-comments",
    "photocraft:agent-mentions",
    "figcraft:agent-mentions",
    "local-assistant-mentions",
    "calendar-focus-blocks",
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
  expect(modImages("calendar-meeting-briefs")).toHaveLength(1);
  expect(modImages("photocraft:agent-mentions")).toEqual(galleryImages("photocraft-mentions"));
  expect(modImages("figcraft:agent-mentions")).toEqual(galleryImages("figcraft-mentions"));
  expect(modImages("pdfcraft:agent-mentions")).toEqual([]);
  expect(modImages("mail-compose-dock")).not.toContain(galleryImages("mail-compose-dock")![0]);
});

const de = Object.fromEntries(
  Object.entries(german).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
);

it.each([390, 640])(
  "fits the German layer title and its landscape preview at %i px",
  async (width) => {
    await page.viewport(width + 40, 680);
    await using screen = await render(
      <GTProvider translations={{ en: {}, de }} locale="de">
        <div style={{ width }}>
          <CommentPreview />
        </div>
      </GTProvider>,
    );
    const title = screen.getByRole("button", { name: "Ebenenkommentare" }).element();
    const card = screen.container.querySelector<HTMLElement>("[data-mod-card]")!;
    const image = card.querySelector<HTMLImageElement>("img:not([width])")!;
    await image.decode();
    await document.fonts.ready;
    const rect = title.getBoundingClientRect();
    const preview = image.parentElement!.getBoundingClientRect();
    expect(rect.height).toBeLessThan(
      2 * parseFloat(getComputedStyle(title.firstElementChild!).lineHeight),
    );
    expect(rect.bottom <= preview.top || rect.right <= preview.left).toBe(true);
    expect(card.scrollWidth).toBeLessThanOrEqual(width);
    await page.screenshot({ element: card, path: `test-results/layer-title-${width}.png` });
  },
);

it.each([
  ["calendar-focus-blocks", "Focus Blocks", "Block focus time"],
  ["mail-split-pane", "Split Reading Pane", "Read mail beside your inbox."],
])(
  "keeps the %s landscape lead and localized heading consistent through navigation",
  async (id, name, pitch) => {
    await page.viewport(800, 680);
    const get = vi.fn();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div style={{ width: 720 }}>
          <ModCard name={name} promoId={id} summary={pitch} onGet={get} installed={false} />
        </div>
      </GTProvider>,
    );
    const card = screen.container.querySelector<HTMLElement>("[data-mod-card]")!;
    const image = card.querySelector<HTMLImageElement>("img:not([width])")!;
    await image.decode();
    await expect.element(screen.getByText(pitch)).toBeVisible();
    await page.screenshot({ element: card, path: `test-results/tile-${id}.png` });
    await screen.getByRole("button", { name, exact: true }).click();
    const group = screen.getByRole("group", { name: "Screenshots" }).element();
    const frames = group.querySelectorAll("img");
    expect(frames).toHaveLength(2);
    expect(frames[0]!.src).toBe(image.src);
    expect(screen.getByText(pitch).elements()).toHaveLength(1);
    await Promise.all(Array.from(frames, (frame) => frame.decode()));
    await page.screenshot({ element: group, path: `test-results/frames-${id}.png` });
    expect(get).not.toHaveBeenCalled();
  },
);

it.each([320, 980])(
  "retains the full Picker conversation on the tile, strip and enlarged view at %i px",
  async (width) => {
    await page.viewport(width + 40, 900);
    const id = "browser-element-picker";
    const name = "Browser Element Picker";
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div style={{ width }}>
          <ModCard
            name={name}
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
    expect(getComputedStyle(lead).objectFit).toBe("contain");
    expect(lead.style.transform).toBe("scale(1)");
    await screen.getByRole("button", { name, exact: true }).click();
    const frames = screen.getByRole("button", { name: /^Enlarge / }).elements();
    expect(frames).toHaveLength(2);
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
      if (width === 320 && frame !== frames[0])
        expect(rect.top).toBeGreaterThan(frames[0]!.getBoundingClientRect().bottom);
      else expect(rect.top).toBeCloseTo(frames[0]!.getBoundingClientRect().top);
      expect(rect.width / rect.height).toBeCloseTo(1.6, 2);
      expect(rect.bottom).toBeLessThan(copy.getBoundingClientRect().top);
    }
    expect(copy.scrollHeight).toBeLessThanOrEqual(copy.clientHeight + 1);
    const image = frames[0]!.querySelector("img")!;
    expect(image.src).toBe(lead.src);
    expect(getComputedStyle(image).objectFit).toBe("contain");
    expect(image.style.transform).toBe("scale(1)");
    await screen.getByRole("button", { name: /Enlarge .*1 of 2/ }).click();
    const zoom = page.getByRole("dialog").getByRole("img").element() as HTMLImageElement;
    await zoom.decode();
    expect(zoom.src).toBe(lead.src);
    expect(getComputedStyle(zoom).objectFit).toBe("contain");
    await userEvent.keyboard("{Escape}");
  },
);
