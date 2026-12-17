import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import { setGetStage } from "./getProgress";
import { TooltipProvider } from "../ui/tooltip";
import { ReviewedCard } from "./AppDetailMods";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const note = "Downloading source and tools. This can take a few minutes.";

function card(item: Partial<ReviewedMod>) {
  const base: ReviewedMod = {
    id: "excalidraw:code",
    appId: "excalidraw",
    name: "Code window",
    description: "Format snippets",
    installed: false,
    phase: "idle",
    canUndo: false,
    ...item,
  };
  const mods: ReviewedMods = {
    items: [base],
    busy: false,
    canRetry: false,
    install: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    undo: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    refresh: vi.fn(),
  };
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <ReviewedCard item={base} mods={mods} singleUndo={false} />
      </TooltipProvider>
    </GTProvider>
  );
}

it("explains the first-time source download only while it runs", async () => {
  await using screen = await render(card({ phase: "preparing", setupGB: 6 }));
  await expect.element(screen.getByText(note)).toBeVisible();
  await screen.rerender(card({ phase: "building", setupGB: 6, operation: "install" }));
  await expect.element(screen.getByText("Integrating… This can take a few minutes.")).toBeVisible();
  await screen.rerender(card({ phase: "installed", installed: true, setupGB: 6 }));
  await expect.element(screen.getByText(note)).not.toBeInTheDocument();
});

it("keeps the card the same size and the title on one line at 390px", async () => {
  await page.viewport(390, 800);
  await using screen = await render(card({ phase: "idle", setupGB: 6 }));
  const title = () =>
    screen.getByText("Code window", { exact: true }).element().getBoundingClientRect();
  const article = () => screen.container.firstElementChild!.getBoundingClientRect().height;
  const before = { title: title().height, card: article() };
  await screen.rerender(card({ phase: "building", setupGB: 6, operation: "install" }));
  await expect.element(screen.getByText("Integrating… This can take a few minutes.")).toBeVisible();
  expect(title().height).toBe(before.title);
  expect(Math.abs(article() - before.card)).toBeLessThanOrEqual(2);
  await page.viewport(1120, 800);
  expect(title().height).toBe(before.title);
});

it("shows no explanation when the source and tools are already prepared", async () => {
  await using screen = await render(card({ phase: "building", operation: "install" }));
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  await expect.element(screen.getByText(note)).not.toBeInTheDocument();
  await screen.rerender(card({ phase: "building", setupGB: 6, operation: "update" }));
  await expect.element(screen.getByText(note)).not.toBeInTheDocument();
  await screen.rerender(card({ phase: "idle", setupGB: 6 }));
  await expect.element(screen.getByText(note)).not.toBeInTheDocument();
});

it("shows the host's stage, a compact ring with elapsed time, and keeps Cancel", async () => {
  using _clock = fakeTimers({ now: 1_000_000 });
  await using screen = await render(card({ phase: "preparing", setupGB: 6, operation: "install" }));
  await expect.element(screen.getByText(note)).toBeVisible();
  // A long Rust-style compile: the host moved on to building, so the note must follow it.
  act(() => setGetStage("excalidraw", "building", 1_000_000));
  await act(() => {
    vi.advanceTimersByTime(125_000);
  });
  await expect.element(screen.getByText("Integrating… This can take a few minutes.")).toBeVisible();
  expect(screen.getByText(note).query()).toBeNull();
  await expect.element(screen.getByText("2m 05s")).toBeInTheDocument();
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Cancel Code window" })).toBeVisible();
  act(() => setGetStage("excalidraw", null));
});
