import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ReviewedCard } from "./AppDetailMods";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const note = "Downloading source and tools (first time only)";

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
  await expect.element(screen.getByText(note)).toBeVisible();
  await screen.rerender(card({ phase: "installed", installed: true, setupGB: 6 }));
  await expect.element(screen.getByText(note)).not.toBeInTheDocument();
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
