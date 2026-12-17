import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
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
    {children}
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

it("shows a failed Undo once on a single mod's card, never on another app's card", async () => {
  const failed = mod("squoosh", "One", { undoError: failure });
  const sibling = mod("pdfcraft", "Other");
  const mods = controller([failed, sibling]);
  await using screen = await render(
    page(
      <>
        <ReviewedAction item={failed} controller={mods} />
        <ReviewedAction item={sibling} controller={mods} />
      </>,
    ),
  );
  await expect.element(screen.getByText(failure)).toBeVisible();
  expect(screen.getByText(failure).elements()).toHaveLength(1);
});

it("shows no undo failure when nothing failed", async () => {
  const items = [mod("squoosh", "One"), mod("squoosh", "Two")];
  await using screen = await render(
    page(<ReviewedGroupUndo controller={controller(items)} appId="squoosh" />),
  );
  expect(screen.getByText(failure).query()).toBeNull();
});
