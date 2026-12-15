import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import type { TeamEntry } from "./sourceClient";
import { TeamBrowse } from "./TeamMods";

const mocks = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", () => ({ hasSource: true, source: mocks.source }));

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function freshSource() {
  mocks.source.mockReset();
  return { [Symbol.dispose]() {} };
}

const teamToggle = (screen: { getByRole: (role: "button", o: { name: string }) => any }) =>
  screen.getByRole("button", { name: "Team mods" });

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

function view(items: TeamEntry[], onInstall = vi.fn(async () => {}), refreshKey = 0) {
  mocks.source.mockImplementation(async (request: { action: string }) =>
    request.action === "teamList" ? { team: { available: true, preview: true, items } } : {},
  );
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="w-[360px] p-4">
        <TeamBrowse appId="t3" disabled={false} refreshKey={refreshKey} onInstall={onInstall} />
      </div>
    </GTProvider>
  );
}

it("shows a teammate's saved listing as written, with no withdraw for non-authors", async () => {
  using _source = freshSource();
  const install = vi.fn(async () => {});
  await using screen = await render(view([entry()], install));
  await teamToggle(screen).click();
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
  using _source = freshSource();
  const mine = entry({ isAuthor: true });
  await using screen = await render(view([mine]));
  await teamToggle(screen).click();
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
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

it("makes no team request until the user opens Team, then asks for the scoped list", async () => {
  using _source = freshSource();
  await using screen = await render(view([entry()]));
  await expect.element(teamToggle(screen)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Compact rows");
  expect(mocks.source).not.toHaveBeenCalled();
  await teamToggle(screen).click();
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledExactlyOnceWith({ action: "teamList", id: "t3" });
  await teamToggle(screen).click();
  expect(screen.container.textContent).not.toContain("Compact rows");
});

it("opens and refreshes the list after the author shares a mod", async () => {
  using _source = freshSource();
  await using screen = await render(view([]));
  expect(mocks.source).not.toHaveBeenCalled();
  await screen.rerender(
    view(
      [entry({ isAuthor: true })],
      vi.fn(async () => {}),
      1,
    ),
  );
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledExactlyOnceWith({ action: "teamList", id: "t3" });
});

it("says so when the team service is unavailable, only after Team is opened", async () => {
  using _source = freshSource();
  mocks.source.mockResolvedValue({ team: { available: false } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TeamBrowse appId="t3" disabled={false} refreshKey={0} onInstall={async () => {}} />
    </GTProvider>,
  );
  expect(mocks.source).not.toHaveBeenCalled();
  await teamToggle(screen).click();
  await expect.element(screen.getByText("Team mods are not available right now.")).toBeVisible();
});

function scoped(base: string, onInstall = vi.fn(async () => {})) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="w-[360px] p-4">
        <TeamBrowse appId="t3" base={base} disabled={false} refreshKey={0} onInstall={onInstall} />
      </div>
    </GTProvider>
  );
}

it("never shows or acts on the previous scope's mods while a new scope loads", async () => {
  using _source = freshSource();
  const install = vi.fn(async () => {});
  let release: (value: unknown) => void = () => {};
  mocks.source.mockImplementation(async (request: { teamBase?: string }) =>
    request.teamBase === "rev-1"
      ? { team: { available: true, preview: false, items: [entry({ isAuthor: true })] } }
      : new Promise((resolve) => {
          release = resolve;
        }),
  );
  await using screen = await render(scoped("rev-1", install));
  await teamToggle(screen).click();
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  await screen.rerender(scoped("rev-2", install));
  await expect.element(screen.getByText("Loading team mods…")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Compact rows");
  expect(screen.container.querySelector("li")).toBeNull();
  release({
    team: {
      available: true,
      preview: false,
      items: [entry({ key: "k2", listing: { ...entry().listing, title: "Wide gutters" } })],
    },
  });
  await expect.element(screen.getByText("Wide gutters")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Compact rows");
  expect(install).not.toHaveBeenCalled();
});

it("drops the previous scope's mods when the new scope's request fails, and keeps same-scope mods on a failed refresh", async () => {
  using _source = freshSource();
  let fail = false;
  mocks.source.mockImplementation(async (request: { teamBase?: string }) => {
    if (fail && request.teamBase === "rev-2") throw new Error("unavailable");
    if (fail && request.teamBase === "rev-1") throw new Error("unavailable");
    return { team: { available: true, preview: false, items: [entry()] } };
  });
  await using screen = await render(scoped("rev-1"));
  await teamToggle(screen).click();
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  fail = true;
  await screen.getByRole("button", { name: "Refresh team mods" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  await screen.rerender(scoped("rev-2"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Compact rows");
  expect(screen.container.querySelector("li")).toBeNull();
});

it("opens straight away when a share already happened before it mounted", async () => {
  using _source = freshSource();
  mocks.source.mockResolvedValue({ team: { available: true, preview: false, items: [entry()] } });
  await using screen = await render(
    view(
      [entry({ isAuthor: true })],
      vi.fn(async () => {}),
      1,
    ),
  );
  await expect.element(screen.getByText("Compact rows")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledExactlyOnceWith({ action: "teamList", id: "t3" });
});
