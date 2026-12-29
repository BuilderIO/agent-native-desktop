import { descriptionFor } from "./storeDescriptions";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import pickerFirst from "../../../../../agent-native/upstream/mods/t3/browser-element-picker/assets/preview-1.webp?url";
import pickerSecond from "../../../../../agent-native/upstream/mods/t3/browser-element-picker/assets/preview-2.webp?url";
import { ModScreenshot, modScreenshots } from "./ModScreenshot";
import { galleryImages, StoreGallery } from "./StoreGallery";
import { StoreModArt } from "./StoreModArt";
import { T3ModCard, T3ModComparison } from "./T3ModCard";

it("shows just the installed layout for Compact rows at both widths", async () => {
  const preview = (width: number) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div style={{ width }}>
        <T3ModComparison name="Compact rows" />
      </div>
    </GTProvider>
  );
  await using screen = await render(preview(320));
  await expect
    .element(screen.getByText("The single-line layout hides project and computer names."))
    .toBeVisible();
  const enlarge = screen.getByRole("button", { name: "Enlarge Compact rows" });
  await expect.element(enlarge).toBeVisible();
  await screen.rerender(preview(780));
  await expect.element(enlarge).toBeVisible();
  expect(screen.container.querySelectorAll("img")).toHaveLength(1);
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
});

it("never illustrates a different patch with a copied name and instructions", async () => {
  const select = vi.fn();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <T3ModCard
        installed={false}
        onSelect={select}
        mod={{
          version: 1,
          app: "t3",
          base: "38bf07b48706076ac2138b0cb508312acc2feb15",
          name: "Compact rows",
          instructions: "Show each sidebar thread card on a single line.",
          patch: "+different",
        }}
      />
    </GTProvider>,
  );
  await expect
    .element(screen.getByText("Show each sidebar thread card on a single line."))
    .toBeVisible();
  await expect.element(screen.getByRole("img")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Get Compact rows" }).click();
  expect(select).toHaveBeenCalledOnce();
});

it.each([
  ["simple-sidebar", "Simple Sidebar"],
  ["browser-element-picker", "Browser Element Picker"],
] as const)(
  "opens %s for review and keeps its installed state readable at narrow widths",
  async (kind, name) => {
    const select = vi.fn();
    const card = (installed: boolean) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="@container" style={{ width: 310 }}>
          <T3ModCard
            featured
            kind={kind}
            installed={installed}
            onSelect={select}
            mod={{
              version: 1,
              app: "t3",
              base: "38bf07b48706076ac2138b0cb508312acc2feb15",
              name,
              instructions: "Keep chats in order while agents work.",
              patch: "fixture",
            }}
          />
        </div>
      </GTProvider>
    );
    await using screen = await render(card(false));
    await expect.element(screen.getByText("Featured")).not.toBeInTheDocument();
    const get = screen.getByRole("button", { name: `Get ${name}` });
    await expect.element(get).toBeVisible();
    const screenshot = screen.container.querySelector<HTMLImageElement>(
      "[data-mod-card] img:not([width])",
    )!;
    await screenshot.decode();
    expect(screenshot.naturalWidth).toBeGreaterThan(800);
    const src = screenshot.src;
    expect(get.element().scrollWidth).toBeLessThanOrEqual(310);
    await screen.getByText(name, { exact: true }).click();
    expect(select).not.toHaveBeenCalled();
    const gallery = screen.getByRole("group", { name: "Screenshots" });
    await expect.element(gallery).toBeVisible();
    expect(gallery.element().querySelector("img")?.src).toBe(src);
    for (const frame of gallery.element().querySelectorAll("button")) {
      const img = frame.querySelector("img")!;
      await img.decode();
      const { width, height } = frame.getBoundingClientRect();
      expect(width / height).toBeCloseTo(img.naturalWidth / img.naturalHeight, 2);
    }
    await get.click();
    expect(select).toHaveBeenCalledOnce();
    await screen.rerender(card(true));
    await expect.element(get).not.toBeInTheDocument();
    await expect.element(screen.getByText("Installed")).toBeVisible();
    await screen.getByRole("button", { name: "Back to mods" }).click();
    await expect.element(screen.getByRole("button", { name, exact: true })).toBeVisible();
    expect(select).toHaveBeenCalledOnce();
  },
);

it("browses the picker screenshots by keyboard and restores focus to the chosen thumbnail", async () => {
  const name = "Browser Element Picker";
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div style={{ width: 298 }}>
        <StoreModArt modId="browser-element-picker" name={name} detail />
      </div>
    </GTProvider>,
  );
  const group = screen.getByRole("group", { name: "Screenshots" });
  const first = group.getByRole("button", {
    name: "Enlarge Browser Element Picker screenshot 1 of 2",
  });
  const second = group.getByRole("button", {
    name: "Enlarge Browser Element Picker screenshot 2 of 2",
  });
  await expect.element(first).toBeVisible();
  expect(group.element().scrollWidth).toBeLessThanOrEqual(298);
  first.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(second).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog", { name });
  const image = dialog.getByRole("img");
  await expect.element(image).toHaveAttribute("src", pickerSecond);
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(image).toHaveAttribute("src", pickerFirst);
  await dialog.getByRole("button", { name: "Next screenshot" }).click();
  await expect.element(image).toHaveAttribute("src", pickerSecond);
  await userEvent.keyboard("{Escape}");
  await expect.element(second).toHaveFocus();
});

it("omits stock controls and never borrows screenshots for unknown mods", () => {
  for (const id of [
    "simple-sidebar",
    "figcraft-classic",
    "photocraft-history",
    "squoosh-batch",
    "excalidraw-code",
    "mail-unanswered-questions",
    "mail-compose-dock",
    "mail-priority-inbox",
    "calendar-conflict-preview",
    "merge-review-draft-tray",
  ]) {
    const frames = galleryImages(id)!;
    expect(frames).toHaveLength(2);
    expect(modScreenshots(id)).toEqual([frames[1]]);
  }
  expect(modScreenshots("hyperframes-narration")).toEqual(galleryImages("hyperframes-narration"));
  for (const id of ["pdfcraft-ocr", "squoosh-presets", "super-productivity-focus3"]) {
    expect(modScreenshots(id)).toHaveLength(2);
  }
  expect(modScreenshots("super-productivity-quick-capture")).toHaveLength(1);
  const plans = galleryImages("super-productivity-freshstart");
  expect(plans).toHaveLength(2);
  expect(modScreenshots("super-productivity-freshstart")).toEqual(plans);
  expect(modScreenshots("t3")).toEqual([]);
  const mentions = galleryImages("local-assistant-mentions");
  expect(mentions).toHaveLength(1);
  expect(modScreenshots("local-assistant-mentions")).toEqual(mentions);
  expect(modScreenshots("agent-inbox")).toEqual([]);
  expect(modScreenshots("sidebar")).toEqual([galleryImages("needs-you")![1]]);
});

it("enlarges a single mod with no toggles or unrelated navigation", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModScreenshot id="photocraft-history" name="History wipe" />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Enlarge History wipe" }).click();
  const dialog = page.getByRole("dialog", { name: "History wipe" });
  await expect
    .element(dialog.getByRole("img"))
    .toHaveAttribute("src", galleryImages("photocraft-history")![1]!);
  await expect
    .element(
      dialog.getByRole("button", { name: /^(Before|After|Previous screenshot|Next screenshot)$/ }),
    )
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
});

it("keeps Plannotator and Calendar descriptions on the page without tinted panels or obsolete navigation", async () => {
  const details = (id: string, name: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreGallery id={id} name={name} />
    </GTProvider>
  );
  await using screen = await render(details("plannotator", "Plannotator"));
  await expect
    .element(screen.getByText("Inline comments anchored to specific passages"))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Agents tab");
  function checkDescription() {
    const about = screen.container.querySelector("section")!;
    expect(about.querySelectorAll("h3")).toHaveLength(0);
    for (const block of about.querySelectorAll("div, dt, dd, p, li")) {
      const style = getComputedStyle(block);
      expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(style.backgroundImage).toBe("none");
      expect(style.boxShadow).toBe("none");
    }
  }
  checkDescription();
  await screen.rerender(details("calendar-2", "Calendar"));
  expect(screen.container.querySelectorAll("dt")).toHaveLength(2);
  expect(screen.container.querySelectorAll("dd")).toHaveLength(2);
  checkDescription();
});

it.each([320, 1100])(
  // oracle-change(apps/web/src/components/launcher/ModComparison.browser.test.tsx): app details show one selection and a wrapping set of thumbnails.
  "keeps the offline gallery selectable without horizontal scrolling at %i px",
  async (width) => {
    using _offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await page.viewport(width + 40, 820);
    const view = (id: string) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <div style={{ width }}>
          <StoreGallery id={id} name={id} />
        </div>
      </GTProvider>
    );
    await using screen = await render(view("figcraft"));
    for (const [id, count] of [
      ["figcraft", 4],
      ["designcraft", 3],
      ["drawdb", 1],
      ["forms-2", 0],
    ] as const) {
      await screen.rerender(view(id));
      const text = screen.getByText(descriptionFor(id)!, { exact: true }).element();
      expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight + 1);
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(width + 40);
      const thumbs = screen.container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]");
      if (!count) {
        expect(thumbs).toHaveLength(0);
        continue;
      }
      expect(thumbs).toHaveLength(count + 1);
      expect(thumbs[0]!.getAttribute("aria-pressed")).toBe("true");
      const video = screen.container.querySelector("video")!;
      const main = video.getBoundingClientRect();
      const first = thumbs[0]!.getBoundingClientRect();
      if (width === 320) expect(first.top).toBeGreaterThan(main.bottom);
      else expect(first.left).toBeGreaterThan(main.right);
      thumbs[0]!.focus();
      await userEvent.keyboard("{ArrowRight}");
      expect(thumbs[1]).toBe(document.activeElement);
      expect(thumbs[1]!.getAttribute("aria-pressed")).toBe("true");
      expect(video.isConnected).toBe(false);
      const image = screen
        .getByRole("button", { name: /^Enlarge / })
        .element()
        .querySelector("img")!;
      await image.decode();
      expect(image.src).toBe(thumbs[1]!.querySelector("img")!.src);
      expect(image.getBoundingClientRect().bottom).toBeLessThan(text.getBoundingClientRect().top);
    }
  },
);
