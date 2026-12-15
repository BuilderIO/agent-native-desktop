import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import type { TeamEntry } from "./sourceClient";
import { TeamBrowse, TeamShare } from "./TeamMods";

const mocks = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", () => ({ hasSource: true, source: mocks.source }));

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function entry(over: Partial<TeamEntry> = {}): TeamEntry {
  return {
    key: "k1",
    id: "id1",
    app: "t3",
    base: "rev",
    revision: 2,
    visibleAt: "2026-12-14T20:00:00.000Z",
    updatedAt: "2026-12-14T20:00:00.000Z",
    author: { email: "a@example.test", name: "Avery A" },
    isAuthor: false,
    listing: {
      title: "Compact rows",
      summary: "Single-line thread cards.",
      tags: ["layout", "density"],
      screenshots: [png],
      extras: { icon: "🪄", whatsChanged: "Rows are 28px.", howToTry: "Open the sidebar." },
    },
    packageSummary: { name: "Compact rows", files: ["a.css"] },
    ...over,
  } as TeamEntry;
}

function view(items: TeamEntry[], onInstall = vi.fn(async () => {})) {
  mocks.source.mockImplementation(async (request: { action: string }) =>
    request.action === "teamList" ? { team: { available: true, preview: true, items } } : {},
  );
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="w-[360px] p-4">
        <TeamBrowse appId="t3" disabled={false} refreshKey={0} onInstall={onInstall} />
      </div>
    </GTProvider>
  );
}

it("shows a teammate's saved listing as written, with no withdraw for non-authors", async () => {
  const install = vi.fn(async () => {});
  await using screen = await render(view([entry()], install));
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  await expect.element(screen.getByText("Single-line thread cards.")).toBeVisible();
  await expect.element(screen.getByText("Rows are 28px.")).toBeVisible();
  await expect.element(screen.getByText(/Open the sidebar\./)).toBeVisible();
  await expect.element(screen.getByText("layout")).toBeVisible();
  await expect.element(screen.getByText("density")).toBeVisible();
  await expect.element(screen.getByText("Preview")).toBeVisible();
  expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(png);
  expect(screen.container.textContent).toContain("Avery A");
  expect(screen.container.textContent).toContain("2");
  expect(screen.getByRole("button", { name: "Withdraw" }).elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Open Compact rows" }).click();
  expect(install).toHaveBeenCalledOnce();
});

it("lets only the author withdraw and then drops the listing", async () => {
  const mine = entry({ isAuthor: true });
  await using screen = await render(view([mine]));
  mocks.source.mockImplementation(async (request: { action: string }) =>
    request.action === "teamList"
      ? { team: { available: true, preview: true, items: [] } }
      : { team: { available: true, preview: true } },
  );
  await screen.getByRole("button", { name: /Withdraw/ }).click();
  await expect.element(screen.getByText("Compact rows")).not.toBeInTheDocument();
  expect(mocks.source).toHaveBeenCalledWith(
    expect.objectContaining({ action: "teamWithdraw", teamKey: "k1" }),
  );
});

it("renders nothing when the team service is unavailable", async () => {
  mocks.source.mockResolvedValue({ team: { available: false } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TeamBrowse appId="t3" disabled={false} refreshKey={0} onInstall={async () => {}} />
    </GTProvider>,
  );
  await expect.poll(() => mocks.source.mock.calls.length).toBeGreaterThan(0);
  expect(screen.container.textContent).toBe("");
});

it("confirms immediate team sharing separately from public review and sends only a reviewed reference", async () => {
  mocks.source
    .mockReset()
    .mockResolvedValueOnce({ team: { available: true, preview: false, items: [] } })
    .mockResolvedValueOnce({
      team: { available: true, preview: false, submitted: { revision: 1 } },
    });
  const digest = "a".repeat(64);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TeamShare workspace="/local/app" digest={digest} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Share with team" }).click();
  expect(mocks.source).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Confirm team sharing" }).click();
  await expect.element(screen.getByText("Shared with the team")).toBeVisible();
  const request = mocks.source.mock.calls[1]?.[0];
  expect(request).toMatchObject({
    action: "teamSubmit",
    id: "t3",
    workspace: "/local/app",
    reviewedDigest: digest,
  });
  expect(request).not.toHaveProperty("mod");
  expect(mocks.source).toHaveBeenCalledTimes(2);
});

it("allows retry when the team service becomes unavailable after preview", async () => {
  mocks.source
    .mockReset()
    .mockResolvedValueOnce({ team: { available: true, preview: false, items: [] } })
    .mockResolvedValueOnce({ team: { available: false } })
    .mockResolvedValueOnce({
      team: { available: true, preview: false, submitted: { revision: 1 } },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TeamShare workspace="/local/app" digest={"b".repeat(64)} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Share with team" }).click();
  const confirm = screen.getByRole("button", { name: "Confirm team sharing" });
  await confirm.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The team service is not reachable right now.");
  await expect.element(confirm).toBeEnabled();
  await confirm.click();
  await expect.element(screen.getByText("Shared with the team")).toBeVisible();
});
