import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";
import { ReviewedCard } from "./AppDetailMods";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
import { TooltipProvider } from "../ui/tooltip";
import { render } from "../../../test/render";
import { ReviewedAction, ReviewedGroupUndo } from "./ReviewedAction";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const failure = "Could not undo the last change. Try again.";
const mod = (appId: string, name: string, extra: Partial<ReviewedMod> = {}): ReviewedMod => ({
  id: `${appId}:${name}`,
  appId,
  name,
  description: name,
  installed: true,
  canUndo: true,
  phase: "idle",
  ...extra,
});
const controller = (items: ReviewedMod[]) =>
  ({
    items,
    busy: false,
    canRetry: false,
    undo: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    install: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    refresh: vi.fn(),
  }) as unknown as ReviewedMods;
const page = (children: React.ReactNode) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <TooltipProvider>{children}</TooltipProvider>
  </GTProvider>
);

it("shows a failed Undo on the group's own panel and leaves Undo available", async () => {
  const items = [
    mod("squoosh", "One", { undoError: failure }),
    mod("squoosh", "Two", { undoError: failure }),
  ];
  const mods = controller(items);
  await using screen = await render(
    page(<ReviewedGroupUndo controller={mods} appId="squoosh" appName="Squoosh" />),
  );
  await expect.element(screen.getByText(failure)).toBeVisible();
  const undo = screen.getByRole("button", { name: "Undo last change" });
  await expect.element(undo).toBeEnabled();
  await undo.click();
  expect(mods.undo).toHaveBeenCalledWith("squoosh");
});

const surfaces = [
  [
    "Installed",
    (item: ReviewedMod, mods: ReviewedMods) => (
      <ReviewedAction item={item} controller={mods} management />
    ),
  ],
  [
    "App details",
    (item: ReviewedMod, mods: ReviewedMods) => <ReviewedCard item={item} mods={mods} />,
  ],
  [
    "Sidebar",
    (item: ReviewedMod, mods: ReviewedMods) => (
      <SidebarModCard listing={sidebarListing(item)} mods={mods} />
    ),
  ],
] as const;

it.each(surfaces)("%s shows one failed Undo and retries only Squoosh", async (surface, card) => {
  const failed = mod("squoosh", "One", { undoError: failure });
  const sibling = mod("pdfcraft", "Other");
  const mods = controller([failed, sibling]);
  const view = (item: ReviewedMod) =>
    page(
      <>
        <section aria-label="Squoosh">{card(item, mods)}</section>
        <section aria-label="PDF">{card(sibling, mods)}</section>
      </>,
    );
  await using screen = await render(view(failed));
  const mine = screen.getByRole("region", { name: "Squoosh" });
  await expect.element(mine.getByText(failure)).toBeVisible();
  expect(screen.getByText(failure).elements()).toHaveLength(1);
  if (surface !== "Sidebar") {
    await mine.getByRole("button", { name: "Manage One" }).click();
    await browserPage.getByRole("menuitem", { name: "Undo last change", exact: true }).click();
  } else {
    await mine.getByRole("button", { name: "Roll back" }).click();
  }
  expect(mods.undo).toHaveBeenCalledExactlyOnceWith("squoosh");
  await screen.rerender(view(mod("squoosh", "One", { canUndo: false })));
  expect(screen.getByText(failure).query()).toBeNull();
});

it.each(surfaces)("%s keeps a partially filtered undo group together", async (_, card) => {
  const shown = mod("squoosh", "One", { undoError: failure });
  const hidden = mod("squoosh", "Two", { undoError: failure });
  const mods = controller([shown, hidden, mod("pdfcraft", "Other")]);
  await using screen = await render(
    page(
      <>
        <section aria-label="Filtered card">{card(shown, mods)}</section>
        <ReviewedGroupUndo controller={mods} appId="squoosh" />
      </>,
    ),
  );
  expect(
    screen.getByRole("region", { name: "Filtered card" }).getByText(failure).query(),
  ).toBeNull();
  expect(screen.getByText(failure).elements()).toHaveLength(1);
  await screen.getByRole("button", { name: "Undo last change" }).click();
  expect(mods.undo).toHaveBeenCalledExactlyOnceWith("squoosh");
});

it("shows no undo failure when nothing failed", async () => {
  const items = [mod("squoosh", "One"), mod("squoosh", "Two")];
  await using screen = await render(
    page(<ReviewedGroupUndo controller={controller(items)} appId="squoosh" />),
  );
  expect(screen.getByText(failure).query()).toBeNull();
});

it.each([
  [
    "a new version that could not be downloaded",
    { phase: "failed", failure: { kind: "network" }, undoReplaced: true },
    0,
  ],
  [
    "a new version that conflicts with another mod",
    { phase: "failed", failure: { kind: "conflict" }, canAdapt: true, undoReplaced: true },
    1,
  ],
  ["a removed mod that is no longer offered", { undoOnly: true }, 0],
] as const)("offers Roll back on the card of %s", async (_, extra, gets) => {
  const item = mod("squoosh", "One", { installed: false, ...extra });
  const mods = controller([item]);
  await using screen = await render(
    page(<SidebarModCard listing={sidebarListing(item)} mods={mods} />),
  );
  await expect.element(screen.getByRole("button", { name: "Roll back" })).toBeVisible();
  expect(screen.getByRole("button", { name: /^Get/ }).elements()).toHaveLength(gets);
  await screen.getByRole("button", { name: "Roll back" }).click();
  expect(mods.undo).toHaveBeenCalledWith("squoosh");
  // A refused Roll back is the newest news on the card.
  const refused = { ...item, undoError: failure };
  await screen.rerender(
    page(<SidebarModCard listing={sidebarListing(refused)} mods={controller([refused])} />),
  );
  await expect.element(screen.getByText(failure)).toBeVisible();
});
