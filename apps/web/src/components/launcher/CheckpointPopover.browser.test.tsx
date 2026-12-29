import { AppOptionsMenu } from "./AppOptionsMenu";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { CheckpointHistoryHost, type CheckpointHistory } from "./CheckpointPopover";
import { setEditor } from "./library";
import { appControl } from "./liveAppState";
import { rememberSourceDraft } from "./sourceTurn";
import { StoreListingPane } from "./StoreListingPane";
import first from "./gallery/figcraft-1.webp";
import second from "./gallery/figcraft-2.webp";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  source,
}));
vi.mock("./useReviewedMods", async (original) => ({
  ...(await original<typeof import("./useReviewedMods")>()),
  reviewedModsForAgent: { read: async () => ({ items: [] }) },
}));
const track = vi.hoisted(() => vi.fn());
vi.mock("~/lib/publishIntent", () => ({ trackPublishIntent: track }));
const recovery = vi.hoisted(() => ({
  hasBackgroundAction: vi.fn(() => false),
  useBackgroundAction: () => ({ threadId: "restore" }),
  openBackgroundAction: vi.fn(async () => true),
  runBackgroundAction: vi.fn(
    async (request: Parameters<typeof import("./backgroundAction").runBackgroundAction>[0]) => {
      request.onThread?.({} as Parameters<NonNullable<typeof request.onThread>>[0]);
      return request.execute(new AbortController().signal);
    },
  ),
}));
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  ...recovery,
}));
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
  vi.clearAllMocks();
  return {
    restored: vi.fn(),
    load: vi.fn(async () => timeline),
    save: vi.fn(async () => "c".repeat(40)),
    restore: vi.fn<CheckpointHistory["restore"]>(async () => (fits ? {} : "conflict")),
    ask: vi.fn(async () => {}),
  } satisfies CheckpointHistory;
}

// Row actions take no space until the row is hovered or focused, as for a pointer user.
const hoverRow = (index: number) => userEvent.hover(page.getByRole("listitem").nth(index));

async function open(history: CheckpointHistory, appId = "excalidraw") {
  await using stack = new AsyncDisposableStack();
  stack.use(
    await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <CheckpointHistoryHost history={history} appId={appId} appName="Excalidraw">
            {(slot) => (
              <AppOptionsMenu label="More" history={slot}>
                {slot.compare}
                {slot.item}
              </AppOptionsMenu>
            )}
          </CheckpointHistoryHost>
        </TooltipProvider>
      </GTProvider>,
    ),
  );
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "History" }).click();
  await expect.element(page.getByText("Added dark canvas")).toBeVisible();
  return stack.move();
}

it("lists versions newest first and distinguishes unsaved changes from the current saved version", async () => {
  const history = fakeHistory();
  await using _ = await open(history);
  const rows = page.getByRole("listitem").elements();
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Added dark canvas"),
    expect.stringContaining("Installed Classic UI"),
    expect.stringContaining("Original"),
  ]);
  expect(rows[0]?.textContent).toContain("Unsaved changes");
  expect(rows[0]?.textContent).not.toContain("Current");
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
  history.load.mockResolvedValueOnce({
    dirty: false,
    checkpoints: timeline.checkpoints.map((item, index) => ({ ...item, current: index === 1 })),
  });
  const restore = page.getByRole("button", { name: "Restore", exact: true });
  await userEvent.click(restore.first());
  expect(history.restore).toHaveBeenCalledWith("b".repeat(40));
  await expect.element(page.getByRole("listitem").nth(1)).toHaveAttribute("data-current", "true");
  expect(page.getByRole("listitem").elements()[1]?.textContent).toContain("Current");
  expect(history.restored).toHaveBeenCalledOnce();
  expect(recovery.runBackgroundAction).not.toHaveBeenCalled();
});

it("retains the last history and blocks writes when reopening cannot read the app", async () => {
  const history = fakeHistory();
  const saved = { ...timeline, publication: { id: "excalidraw", digest: "d".repeat(64) } };
  history.load.mockResolvedValueOnce(saved);
  await using _ = await open(history);
  const publish = page.getByRole("button", { name: "Publish mod" });
  await expect.element(publish).toBeVisible();
  await userEvent.keyboard("{Escape}");
  history.load.mockRejectedValue(new Error("private workspace path"));
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "History" }).click();
  await expect.element(page.getByRole("button", { name: "Save checkpoint" })).toBeDisabled();
  await expect.element(page.getByText("Added dark canvas")).toBeVisible();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(publish).not.toBeInTheDocument();
  expect(turn).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("private workspace path");
  await page.screenshot({ path: "test-results/history-stale.png" });
});

it("keeps explicit undo separate and automatically diagnoses a conflict without replaying it", async () => {
  await page.viewport(360, 640);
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
  await expect.element(page.getByRole("button", { name: "View restore chat" })).toBeVisible();
  for (const name of ["View restore chat", "Save checkpoint"]) {
    const bounds = page.getByRole("button", { name }).element().getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
  }
  expect(history.restore).toHaveBeenCalledOnce();
  expect(history.restored).not.toHaveBeenCalled();
  expect(history.ask).toHaveBeenCalledOnce();
  expect(recovery.openBackgroundAction).not.toHaveBeenCalled();
  expect(recovery.runBackgroundAction).toHaveBeenCalledOnce();
  await page.screenshot({ path: "test-results/history-conflict.png" });
  expect(await recovery.runBackgroundAction.mock.results[0]?.value).toMatchObject({
    status: "failed",
  });
});

it("recovers a failed read and reveals the same scoped conversation on remount", async () => {
  const history = fakeHistory();
  history.load.mockRejectedValueOnce(new Error("private path"));
  {
    await using _ = await open(history);
    expect(history.load).toHaveBeenCalledTimes(2);
    expect(history.restore).not.toHaveBeenCalled();
    expect(history.ask).not.toHaveBeenCalled();
    expect(recovery.openBackgroundAction).not.toHaveBeenCalled();
    expect(await recovery.runBackgroundAction.mock.results[0]?.value).toMatchObject({
      status: "ok",
    });
  }
  recovery.hasBackgroundAction.mockReturnValueOnce(true);
  history.load.mockRejectedValueOnce(new Error("Still reconnecting"));
  await using _ = await open(history);
  await page.getByRole("button", { name: "View restore chat" }).click();
  expect(recovery.runBackgroundAction).toHaveBeenCalledOnce();
  expect(recovery.openBackgroundAction).toHaveBeenCalledWith(
    { appId: "excalidraw", action: "restore", modId: "checkpoint-history" },
    expect.anything(),
  );
});

it.each(["unchanged", "unrelated", "lost reply"])(
  "does not repeat an unverified restore (%s)",
  async (scenario) => {
    const history = fakeHistory();
    await using _ = await open(history);
    if (scenario === "lost reply")
      history.restore.mockRejectedValueOnce(new Error("private failure"));
    if (scenario === "unrelated")
      history.load.mockResolvedValue({
        dirty: false,
        checkpoints: [{ id: "a".repeat(40), title: "Concurrent edit", current: true, at: now }],
      });
    await hoverRow(1);
    await page.getByRole("button", { name: "Restore", exact: true }).first().click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(history.restore).toHaveBeenCalledOnce();
    expect(history.restored).not.toHaveBeenCalled();
    expect(recovery.runBackgroundAction).toHaveBeenCalledOnce();
    expect(history.ask).not.toHaveBeenCalled();
  },
);

it("respects a declined setup without starting recovery", async () => {
  const history = fakeHistory();
  history.restore.mockResolvedValueOnce("declined");
  await using _ = await open(history);
  await hoverRow(1);
  await page.getByRole("button", { name: "Restore", exact: true }).first().click();
  await expect.element(page.getByRole("button", { name: "Save checkpoint" })).toBeEnabled();
  expect(history.restore).toHaveBeenCalledOnce();
  expect(recovery.runBackgroundAction).not.toHaveBeenCalled();
});

it("starts publication for only the current authored change, leaving older versions alone", async () => {
  await page.viewport(380, 730);
  const publication = { id: "figcraft", digest: "d".repeat(64) };
  const history = { ...fakeHistory(), load: async () => ({ ...timeline, publication }) };
  await using _ = await open(history, publication.id);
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

  const digest = turn.mock.calls[0]![6];
  expect(digest).toBe(publication.digest);
  const checkout = "/fixture/figcraft";
  const context = {
    threadId: "history",
    threadKey: "local:history",
    current: () => true,
    installReviewed: vi.fn(),
  };
  const review = () => appControl({ action: "publish", app: id }, context);
  let stage = "update";
  source.mockImplementation(async ({ action }) => {
    if (action === "editorStatus") throw new Error("Status unavailable");
    if (action === "sourceDraft") return { draftDigest: "unrelated", proposalStamp: "listing" };
    if (action !== "modProposal") return {};
    if (stage === "update") return { updatePending: true };
    if (stage === "screenshots") return { incompleteMod: { missingScreenshots: [2] } };
    return {
      proposalDigest: (stage === "changed" ? "c" : "a").repeat(64),
      ...(stage !== "ready" && {
        includedChanges: [
          { id: "canvas", savedAt: "2026-01-01T12:01:00Z", files: ["Canvas.tsx"] },
          { id: "palette", savedAt: "2026-01-01T12:02:00Z", files: ["Palette.tsx"] },
        ],
      }),
      destination: { account: "a".repeat(64), repo: "example/mods" },
      modDraft: {
        mod: { app: id, base: "a".repeat(40), patch: "-light\n+dark" },
        listing: {
          title: "Dark canvas",
          summary: "Switch the canvas to dark colors.",
          extras: { icon: "🌙" },
          tags: [],
          screenshots: [first, second],
        },
      },
    };
  });
  setEditor(id, true);
  try {
    await rememberSourceDraft(
      checkout,
      "history-click",
      id,
      undefined,
      context.threadId,
      true,
      digest,
    );
    expect(await review()).toMatchObject({
      status: "needs_listing",
      publishBlockReason: "app_update",
      message: expect.stringContaining("Update FigCraft"),
    });
    const panel = (
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <StoreListingPane id={id} workspace={checkout} close={vi.fn()} />
        </TooltipProvider>
      </GTProvider>
    );
    {
      await using _update = await render(panel);
      await expect.element(page.getByRole("button", { name: "Update FigCraft" })).toBeVisible();
      expect(page.getByRole("button", { name: "Publish on GitHub" }).query()).toBeNull();
    }
    stage = "screenshots";
    expect(await review()).toMatchObject({
      status: "needs_listing",
      publishBlockReason: "screenshots_missing",
      message: expect.stringContaining("tile-2.png"),
    });
    stage = "ready";
    expect(await review()).toMatchObject({
      status: "ok",
      message: expect.stringContaining("Opened the mod listing"),
    });
    await using _listing = await render(panel);
    const publish = page.getByRole("button", { name: "Publish on GitHub" });
    await expect.element(publish).toBeVisible();
    await expect.element(publish).toBeEnabled();
    stage = "combined";
    await review();
    const check = page.getByRole("checkbox", { name: "Include these changes together" });
    await expect.element(check).toBeVisible();
    await expect.element(page.getByText(/Canvas.tsx/)).toBeVisible();
    await expect.element(page.getByText(/Palette.tsx/)).toBeVisible();
    const zip = page.getByRole("button", { name: "Export ZIP" });
    await expect.element(zip).toBeDisabled();
    await expect.element(publish).toBeDisabled();
    await check.click();
    await expect.element(publish).toBeEnabled();
    await zip.click();
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "modExportZip",
        selectedChange: digest,
        reviewedDigest: "a".repeat(64),
      }),
    );
    stage = "changed";
    await review();
    await expect.element(check).not.toBeChecked();
    await expect.element(publish).toBeDisabled();
    await page.screenshot({ path: "test-results/history-bundle.png" });
    const requests = source.mock.calls.map(([request]) => request);
    for (const request of requests.filter((request) => request.action === "modProposal"))
      expect(request.selectedChange).toBe(digest);
    expect(requests.some((request) => ["modSubmit", "modPublish"].includes(request.action))).toBe(
      false,
    );
  } finally {
    setEditor(null);
    source.mockReset();
  }
});

it("reports a running MailCraft without asking for checkpoint repair", async () => {
  const history = fakeHistory();
  const reason = "Quit MailCraft first so it can save your work.";
  history.restore.mockRejectedValueOnce(new Error(reason));
  await using _ = await open(history, "mailcraft");
  await hoverRow(1);
  await page.getByRole("button", { name: "Restore", exact: true }).first().click();
  await expect.element(page.getByRole("button", { name: "Save checkpoint" })).toBeEnabled();
  expect(document.body.textContent).toContain(reason);
  expect(recovery.runBackgroundAction).not.toHaveBeenCalled();
});

it.each([
  ["blocked", "This version contains a blocked mod. Your current version is unchanged."],
  ["unverified", "This older version couldn’t be verified. Your current version is unchanged."],
  [
    "offline",
    "Couldn’t check for blocked mods. Check your connection and try again. Your current version is unchanged.",
  ],
] as const)(
  "explains a %s history version without starting a recovery chat",
  async (issue, message) => {
    const history = fakeHistory();
    history.restore.mockResolvedValueOnce(issue);
    await using _ = await open(history);
    await hoverRow(1);
    await userEvent.click(page.getByRole("button", { name: "Restore", exact: true }).first());
    await expect.element(page.getByText(message)).toBeVisible();
    expect(history.restored).not.toHaveBeenCalled();
    expect(recovery.runBackgroundAction).not.toHaveBeenCalled();
    expect(history.load).toHaveBeenCalledOnce();
  },
);
