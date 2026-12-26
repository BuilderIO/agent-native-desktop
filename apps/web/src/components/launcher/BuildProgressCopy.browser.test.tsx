import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ReviewedCard } from "./AppDetailMods";
import { TooltipProvider } from "../ui/tooltip";
import { setGetStage } from "./getProgress";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const mocks = vi.hoisted(() => ({ call: vi.fn(async (_r: { action: string }) => ({}) as never) }));
vi.mock("./sourceClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sourceClient")>()),
  source: mocks.call,
}));
vi.mock("./modAppChat", () => ({ openModChat: vi.fn(async () => {}) }));

const chat = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat-1") };

function card(item: Partial<ReviewedMod>) {
  const base: ReviewedMod = {
    id: "pdfcraft:dark",
    appId: "pdfcraft",
    name: "Dark pages",
    description: "Read on a dark page",
    installed: false,
    phase: "building",
    canUndo: false,
    setupGB: 6,
    operation: "install",
    ...item,
  };
  const mods = {
    items: [base],
    busy: false,
    canRetry: false,
    cancel: vi.fn(),
  } as unknown as ReviewedMods;
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <ReviewedCard item={base} mods={mods} />
      </TooltipProvider>
    </GTProvider>
  );
}

it("warns about a first build only when the host reports a cold one", async () => {
  mocks.call.mockResolvedValue({ coldBuild: true } as never);
  setGetStage("pdfcraft", "building", 1_000_000);
  await using screen = await render(card({}));
  await expect.element(screen.getByText("Slowest the first time. Then seconds.")).toBeVisible();
  await expect
    .element(screen.getByRole("progressbar"))
    .toHaveAttribute("aria-description", "Building app");
  setGetStage("pdfcraft", null);
});

it("quotes the last measured build when the host has one", async () => {
  mocks.call.mockResolvedValue({
    coldBuild: false,
    lastBuild: { outcome: "succeeded", durationMs: 240_000 },
  } as never);
  setGetStage("pdfcraft", "building", 1_000_000);
  await using screen = await render(card({}));
  await expect.element(screen.getByText("Last build took 4 minutes.")).toBeVisible();
  setGetStage("pdfcraft", null);
});

it("names the step an agent is on while it resolves a conflict, with the thread one click away", async () => {
  await using screen = await render(card({ phase: "preparing", adaptationChat: chat, setupGB: 0 }));
  await expect
    .element(screen.getByRole("progressbar", { name: "Resolving conflict with agent Dark pages" }))
    .toBeVisible();
  await expect.element(screen.getByText("Overlap found.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "View chat" })).toBeVisible();
});

it("announces the queued mod without a second status label", async () => {
  await using screen = await render(card({ phase: "waiting", setupGB: 0 }));
  await expect
    .element(screen.getByRole("progressbar", { name: "Queued Dark pages" }))
    .toBeVisible();
});
