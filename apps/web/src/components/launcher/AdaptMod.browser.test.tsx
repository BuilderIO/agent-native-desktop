import { updateAgent } from "../../../test/modUpdateAgent";
import "~/index.css";
import { page } from "vite-plus/test/browser";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { completeConnectAi } from "~/lib/connectAi";
import { render } from "../../../test/render";
import { ReviewedAction } from "./ReviewedAction";
import { useReviewedMods, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";
import { modJobStore } from "./modJobs";

const catalog = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source: catalog }));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: () => ({}) }));

it.each(["Classic UI", "History wipe", "Code window"])(
  "uses the same Get for a legacy conflict on %s",
  async (name) => {
    const item: ReviewedMod = {
      id: "editor:synthetic",
      name,
      appId: "editor",
      description: "",
      phase: "failed",
      canAdapt: true,
      installed: false,
      canUndo: false,
      disabledReason: "This change needs adaptation to the current source",
      error: "private@example.test",
    };
    const controller: ReviewedMods = {
      items: [item],
      busy: false,
      canRetry: false,
      install: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      retry: vi.fn(),
      cancel: vi.fn(),
      refresh: vi.fn(),
      undo: vi.fn(),
    };
    const view = (row: ReviewedMod) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <ReviewedAction item={row} controller={controller} />
      </GTProvider>
    );
    await using screen = await render(view(item));
    expect(screen.getByRole("status").element().textContent).toBe("Get");
    await screen.getByRole("button", { name: "Get " + name }).click();
    expect(controller.install).toHaveBeenCalledExactlyOnceWith([item.id]);
    await screen.rerender(view({ ...item, phase: "waiting" }));
    await expect.element(screen.getByRole("progressbar", { name: "Queued " + name })).toBeVisible();
    await screen.getByRole("button", { name: "Cancel " + name }).click();
    expect(controller.cancel).toHaveBeenCalledExactlyOnceWith(item.id);
    await screen.rerender(view({ ...item, phase: "building", applying: true }));
    await expect
      .element(screen.getByRole("progressbar", { name: "Installing… " + name }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Cancel " + name }))
      .not.toBeInTheDocument();
    const failed: ReviewedMod = {
      id: item.id,
      appId: item.appId,
      name,
      description: "",
      phase: "failed",
      canUndo: false,
      installed: false,
      connectAI: true,
    };
    await screen.rerender(
      view({
        ...failed,
        connectAI: false,
        error: "diff --git a/example b/example\n+private@example.test",
      }),
    );
    await expect
      .element(screen.getByText("Couldn’t verify the installation. Try again."))
      .toBeVisible();
    expect(screen.container.textContent).not.toMatch(/diff --git|private@example/);
    await screen.rerender(view(failed));
    await expect.element(screen.getByRole("button", { name: "Connect AI" })).toBeVisible();
    await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry " + name }).query()).toBeNull();
    await screen.getByRole("button", { name: "Connect AI" }).click();
    expect(controller.retry).not.toHaveBeenCalled();
    completeConnectAi("claude");
    expect(controller.retry).toHaveBeenCalledExactlyOnceWith(item.id);
  },
);

it("sends only the clicked installed revision to Update and retries a failed update", async () => {
  const item: ReviewedMod = {
    id: "t3:previous",
    name: "Inbox",
    appId: "t3",
    description: "",
    installed: true,
    phase: "installed",
    canUndo: false,
    updateAvailable: true,
  };
  using agent = updateAgent(item.appId, item.id);
  const attempt = { requestedId: item.id, operation: "update" } as const;
  let current = item;
  using resume = vi.spyOn(modJobStore, "resume");
  catalog.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedUpdate")
      current =
        current === item
          ? {
              ...item,
              phase: "failed",
              operation: "update",
              error: "Build failed",
              attempt: { ...attempt, id: "first", phase: "failed" },
            }
          : {
              ...item,
              id: "t3:current",
              updateAvailable: false,
              attempt: { ...attempt, id: "second", phase: "committed" },
            };
    return {
      reviewedStatus: { items: [current], busy: false, canRetry: current.phase === "failed" },
    };
  });
  function Card() {
    const controller = useReviewedMods();
    const row = controller.items.find((i) => i.name === item.name);
    return row ? <ReviewedAction item={row} controller={controller} /> : null;
  }
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <Card />
    </GTProvider>,
  );
  const update = screen.getByRole("button", { name: "Update Inbox" });
  await expect.element(update).toBeVisible();
  await page.screenshot({ path: "test-results/reviewed-update.png" });
  const commands = () =>
    catalog.mock.calls.map(([req]) => req).filter((req) => req.action !== "reviewedList");
  expect(commands()).toEqual([]);
  await update.click();
  await expect.element(screen.getByText("Build failed")).toBeVisible();
  await vi.waitFor(() => expect(agent.receipts).toEqual(["failed"]));
  await page.screenshot({ path: "test-results/reviewed-update-failure.png" });
  await screen.getByRole("button", { name: "Retry Inbox" }).click();
  await expect.element(screen.getByText("Manage", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/reviewed-updated.png" });
  await vi.waitFor(() => expect(agent.receipts).toEqual(["failed", "ok"]));
  expect(resume).not.toHaveBeenCalled();
  expect(commands()).toEqual([
    { action: "reviewedUpdate", ids: [item.id] },
    { action: "reviewedUpdate", ids: [item.id] },
  ]);
});
