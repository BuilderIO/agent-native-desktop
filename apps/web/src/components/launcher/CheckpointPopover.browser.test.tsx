import { AppOptionsMenu } from "./AppOptionsMenu";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { CheckpointHistoryHost, type CheckpointHistory } from "./CheckpointPopover";

const track = vi.hoisted(() => vi.fn());
vi.mock("~/lib/publishIntent", () => ({ trackPublishIntent: track }));
const turn = vi.hoisted(() => vi.fn());
vi.mock("./publicationChat", () => ({ publicationTurn: turn }));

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

// Row actions take no space until the row is hovered or focused, as for a pointer user.
const hoverRow = (index: number) => userEvent.hover(page.getByRole("listitem").nth(index));

async function open(history: CheckpointHistory) {
  const screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <CheckpointHistoryHost history={history} appName="Excalidraw">
          {(slot) => (
            <AppOptionsMenu label="More" history={slot}>
              {slot.compare}
              {slot.item}
            </AppOptionsMenu>
          )}
        </CheckpointHistoryHost>
      </TooltipProvider>
    </GTProvider>,
  );
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "History" }).click();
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
  await hoverRow(1);
  const restore = page.getByRole("button", { name: "Restore", exact: true });
  await userEvent.click(restore.first());
  expect(history.restore).toHaveBeenCalledWith("b".repeat(40));
  await expect.poll(() => history.load.mock.calls.length).toBeGreaterThanOrEqual(3);
});

it("asks the agent to undo after a version, and to fix one that no longer fits", async () => {
  const history = fakeHistory(false);
  await using _ = await open(history);
  await hoverRow(1);
  await userEvent.click(page.getByRole("button", { name: "Ask agent to undo" }));
  expect(history.ask).toHaveBeenCalledWith(expect.stringContaining('"Installed Classic UI"'));
  await hoverRow(1);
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

it("starts publication for only the current authored change, leaving older versions alone", async () => {
  await page.viewport(380, 730);
  const publication = { id: "figcraft", digest: "d".repeat(64) };
  const history = { ...fakeHistory(), load: async () => ({ ...timeline, publication }) };
  await using _ = await open(history);
  const button = page.getByRole("button", { name: "Publish mod" });
  await expect.element(button).toBeVisible();
  await expect
    .poll(() => button.element().getBoundingClientRect().right)
    .toBeLessThanOrEqual(window.innerWidth);
  await button.click();
  expect(track).toHaveBeenCalledExactlyOnceWith("mod", "mod_history");
  expect(turn).toHaveBeenCalledOnce();
  const [id, workspace, , , instructions] = turn.mock.calls[0]!;
  expect(id).toBe(publication.id);
  expect(workspace).toBeUndefined();
  expect(instructions()).toContain(publication.digest);
  expect(instructions()).toContain("app_open_publish_mod");
  expect(history.ask).not.toHaveBeenCalled();
  expect(history.restore).not.toHaveBeenCalled();
});
