import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ReviewedAction } from "./ReviewedAction";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const openModChat = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./modAppChat", () => ({ openModChat }));

const chat = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat-1") };
const base: ReviewedMod = {
  id: "excalidraw:dark",
  appId: "excalidraw",
  name: "Dark",
  description: "",
  installed: false,
  canUndo: false,
  phase: "building",
};
const controller = {
  items: [],
  busy: true,
  canRetry: false,
  cancel: vi.fn(),
} as unknown as ReviewedMods;

function view(item: ReviewedMod) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction item={item} controller={controller} />
    </GTProvider>
  );
}

it("shows only the spinner for a patch install with no agent running", async () => {
  await using screen = await render(view({ ...base }));
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  expect(screen.getByRole("button", { name: /progress|chat/i }).query()).toBeNull();
});

it("keeps the spinner first and puts See progress to its right for an agent turn", async () => {
  await using screen = await render(view({ ...base, adaptationChat: chat }));
  const progress = screen.getByRole("progressbar").element();
  const link = screen.getByRole("button", { name: "See progress" });
  await expect.element(link).toBeVisible();
  expect(
    progress.compareDocumentPosition(link.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await link.click();
  expect(openModChat).toHaveBeenCalledWith(expect.anything(), chat);
});
