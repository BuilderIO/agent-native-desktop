import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { CheckpointPopover, type CheckpointHistory } from "./CheckpointPopover";

const now = 1_800_000_000;
const timeline = {
  dirty: true,
  checkpoints: [
    { id: "c".repeat(40), title: "Added dark canvas", at: now - 120, current: true },
    { id: "b".repeat(40), title: "Installed Classic UI", at: now - 3600, current: false },
    { id: "original", title: "Original", current: false },
  ],
};

function fakeHistory(fits = true) {
  return {
    load: vi.fn(async () => timeline),
    save: vi.fn(async () => {}),
    restore: vi.fn(async () => fits),
    ask: vi.fn(async () => {}),
  } satisfies CheckpointHistory;
}

async function open(history: CheckpointHistory) {
  const screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <CheckpointPopover history={history} appName="Excalidraw" />
      </TooltipProvider>
    </GTProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: "History" }));
  await expect.element(page.getByText("Added dark canvas")).toBeVisible();
  return screen;
}

it("lists versions newest first with Original last and marks the current one", async () => {
  const history = fakeHistory();
  await using _ = await open(history);
  const rows = page.getByRole("listitem").elements();
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Added dark canvas"),
    expect.stringContaining("Installed Classic UI"),
    expect.stringContaining("Original"),
  ]);
  expect(rows[0]?.textContent).toContain("Current");
  expect(rows[0]?.querySelector("button")).toBeNull();
  // Versions are plain titles: no commit ids or branch names.
  expect(document.body.textContent).not.toMatch(/[a-f0-9]{7,}/);
});

it("saves a checkpoint and restores a version in one click", async () => {
  const history = fakeHistory();
  await using _ = await open(history);
  await userEvent.click(page.getByRole("button", { name: "Save checkpoint" }));
  expect(history.save).toHaveBeenCalledOnce();
  const restore = page.getByRole("button", { name: "Restore", exact: true });
  await userEvent.click(restore.first());
  expect(history.restore).toHaveBeenCalledWith("b".repeat(40));
  await expect.poll(() => history.load.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it("asks the agent to undo after a version, and to fix one that no longer fits", async () => {
  const history = fakeHistory(false);
  await using _ = await open(history);
  await userEvent.click(page.getByRole("button", { name: "Ask agent to undo" }));
  expect(history.ask).toHaveBeenCalledWith(expect.stringContaining('"Installed Classic UI"'));
  await userEvent.click(page.getByRole("button", { name: "Restore", exact: true }).first());
  await expect.poll(() => history.restore.mock.calls.length).toBe(1);
  await expect
    .element(
      page.getByText("Installed Classic UI no longer fits the current version of Excalidraw."),
    )
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Ask agent to fix" }));
  expect(history.ask).toHaveBeenLastCalledWith(expect.stringContaining("Bring back"));
});
