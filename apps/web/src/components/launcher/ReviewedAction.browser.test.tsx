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

const idle: ReviewedMod = { ...base, name: "Code window", phase: "idle", setupGB: 4 };

it("offers Update, not Get, for an installed older version, and Get only when not installed", async () => {
  const update = vi.fn(async () => {});
  const withUpdate = { ...controller, busy: false, update } as unknown as ReviewedMods;
  const show = (item: ReviewedMod) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction item={item} controller={withUpdate} />
    </GTProvider>
  );
  await using older = await render(show({ ...idle, installed: true, updateAvailable: true }));
  expect(older.getByRole("button", { name: /^Get / }).query()).toBeNull();
  await older.getByRole("button", { name: "Update Code window" }).click();
  expect(update).toHaveBeenCalledWith(idle.id);
  await using current = await render(show({ ...idle, installed: true }));
  expect(current.getByRole("button", { name: /^(Get|Update) / }).query()).toBeNull();
  await using fresh = await render(show(idle));
  await expect.element(fresh.getByRole("button", { name: "Get Code window" })).toBeVisible();
});

it("puts Queued to the right of the spinner", async () => {
  await using screen = await render(view({ ...base, phase: "waiting" }));
  const spinner = screen.getByRole("progressbar").element().getBoundingClientRect();
  const label = screen.getByText("Queued", { exact: true }).element().getBoundingClientRect();
  expect(label.left).toBeGreaterThanOrEqual(spinner.right);
});
