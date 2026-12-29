import "../../../test/storeAgent";
import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { Dialog, DialogPopup } from "../ui/dialog";
import { TooltipProvider } from "../ui/tooltip";
import { acquire, editors, requestStoreDetail } from "./library";
import { LauncherHome } from "./LauncherHome";

const { source, scope, ensure } = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  const ensure = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove: vi.fn() });
  return { ensure, source: vi.fn(), scope: { environment: "first" } };
});
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => scope.environment,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.unstubAllGlobals();

function store(entries: readonly ShellAppEntry[] = []) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div style={{ height: "100vh" }}>
          <LauncherHome
            entries={entries}
            initialPage="store"
            onOpenApp={vi.fn()}
            onOpenMods={vi.fn()}
          />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

function directory(catalog: () => Promise<unknown>, community = async () => ({ listings: [] })) {
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "catalog") return catalog();
    if (action === "communityList") return community();
    return { apps: [], reviewedStatus: { items: [], busy: false, canRetry: false } };
  });
}

it.each(["mouse", "keyboard"])(
  "returns from MailCraft to the same Discover rows, rail and focus by %s",
  async (input) => {
    await page.viewport(input === "mouse" ? 1180 : 480, 580);
    const catalog = vi.fn().mockResolvedValue({ mods: [] });
    const community = vi.fn().mockResolvedValue({ listings: [] });
    directory(catalog, community);
    await using screen = await render(store());
    const row = screen.getByRole("button", { name: /^MailCraft / }).first();
    await expect.element(row).toBeVisible();
    const main = screen.getByRole("main").element();
    const rail = screen
      .getByRole("region", { name: "Featured" })
      .element()
      .querySelector("article")!.parentElement!;
    rail.scrollTo({ left: rail.scrollWidth, behavior: "instant" });
    const trigger = row.element() as HTMLButtonElement;
    trigger.scrollIntoView({ block: "center", behavior: "instant" });
    const left = rail.scrollLeft;
    const top = main.scrollTop;
    expect(left).toBeGreaterThan(0);
    expect(top).toBeGreaterThan(0);
    if (input === "keyboard") {
      trigger.focus({ preventScroll: true });
      await userEvent.keyboard("{Enter}");
    } else await row.click();
    const back = screen.getByRole("button", { name: "Back", exact: true });
    await expect.element(back).toBeVisible();
    expect(screen.getByRole("main").element().scrollTop).toBe(0);
    if (input === "keyboard") {
      if (document.activeElement !== back.element()) await userEvent.keyboard("{Tab}");
      await expect.element(back).toHaveFocus();
      await userEvent.keyboard("{Enter}");
    } else await back.click();
    await expect.element(screen.getByRole("tab", { name: "Discover" })).toBeVisible();
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(community).toHaveBeenCalledTimes(1);
    expect(main.isConnected).toBe(true);
    expect(main.scrollTop).toBe(top);
    expect(rail.scrollLeft).toBe(left);
    expect(document.activeElement).toBe(trigger);
    expect(main.querySelector('[data-slot="skeleton"]')).toBeNull();
  },
);

it("keeps cold placeholders out of the way of interactive rows and retains a failed directory through Back", async () => {
  await page.viewport(1080, 640);
  const pending = Promise.withResolvers<{ mods: never[] }>();
  const directoryRead = Promise.withResolvers<{ listings: never[] }>();
  const community = vi
    .fn()
    .mockReturnValueOnce(directoryRead.promise)
    .mockResolvedValue({ listings: [] });
  directory(() => pending.promise, community);
  await using screen = await render(store());
  const main = screen.getByRole("main").element();
  await expect.element(screen.getByText("Loading mods…")).toBeVisible();
  expect(main.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  const row = screen.getByRole("button", { name: /^MailCraft / }).first();
  await expect.element(row).toBeVisible();
  const trigger = row.element();
  const top = trigger.getBoundingClientRect().top;
  await act(async () => {
    pending.resolve({ mods: [] });
    directoryRead.reject(new Error("offline"));
  });
  await expect.element(screen.getByText("Could not load Community apps.")).toBeVisible();
  expect(trigger.getBoundingClientRect().top).toBe(top);
  expect(main.querySelector('[data-slot="skeleton"]')).toBeNull();
  await row.click();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByText("Could not load Community apps.")).toBeVisible();
  expect(community).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.element(screen.getByText("Could not load Community apps.")).not.toBeInTheDocument();
  expect(community).toHaveBeenCalledTimes(2);
});

it("discards the old directory and late replies when the environment or workspace catalog changes", async () => {
  const old = Promise.withResolvers<{ listings: never[] }>();
  const community = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue({ listings: [] });
  directory(async () => ({ mods: [] }), community);
  await using screen = await render(store());
  await screen
    .getByRole("button", { name: /^MailCraft / })
    .first()
    .click();
  scope.environment = "second";
  await screen.rerender(store());
  await expect.element(screen.getByText("Could not load Community apps.")).toBeVisible();
  await act(async () => {
    old.resolve({ listings: [] });
  });
  await expect.element(screen.getByText("Could not load Community apps.")).toBeVisible();
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await screen.rerender(store(entries));
  await expect.element(screen.getByText("Could not load Community apps.")).not.toBeInTheDocument();
  expect(community).toHaveBeenCalledTimes(3);
  scope.environment = "first";
});

it("reflects a package installed while Discover is behind app details", async () => {
  directory(async () => ({ mods: [] }));
  const app = editors.find((editor) => editor.id === "figcraft")!;
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  await using screen = await render(store());
  await expect.element(screen.getByRole("button", { name: "Get FigCraft" }).first()).toBeVisible();
  await screen
    .getByRole("button", { name: /^MailCraft / })
    .first()
    .click();
  await act(async () => {
    await acquire(app, "check");
  });
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Open FigCraft" }).first()).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Get FigCraft" }))
    .not.toBeInTheDocument();
});

it.each([370, 1280])(
  "puts fixed highlights and a compact grid between Featured and mods at %i px",
  async (width) => {
    await page.viewport(width, 910);
    const pending = Promise.withResolvers<{ mods: never[] }>();
    directory(() => pending.promise);
    const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
    await using screen = await render(store(entries));
    const shelf = screen.getByRole("region", { name: "Productivity", exact: true });
    await expect.element(shelf).toHaveLength(1);
    const creative = screen.getByRole("region", { name: "Creative tools", exact: true });
    const glyph = screen
      .getByRole("button", { name: "Import", exact: true })
      .element()
      .querySelector("svg");
    expect(glyph?.getAttribute("fill")).toBe("none");
    expect(glyph?.getAttribute("stroke")).toBe("currentColor");
    const hero = screen.container.querySelector("[data-art]")!;
    const loading = screen.getByText("Loading mods…");
    const row = shelf.element();
    expect(hero.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      row.compareDocumentPosition(loading.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    const promos = creative.element().querySelectorAll("article [data-art]");
    expect(promos.length).toBeGreaterThanOrEqual(2);
    const first = promos[0]!;
    const img = first.querySelector("img")!;
    await img.decode();
    const pitch = first.querySelector('[id$="-pitch"]')!;
    const bounds = pitch.getBoundingClientRect();
    const image = img.getBoundingClientRect();
    expect(bounds.top - image.bottom).toBeGreaterThanOrEqual(13);
    const calendar = shelf.getByRole("button", { name: /^Agent-Native Calendar/ });
    await expect.element(calendar).toBeVisible();
    await expect
      .element(calendar.getByText("Fully customizable calendar that syncs with Google Calendar."))
      .toBeVisible();
    expect(calendar.element().textContent).not.toContain("Framework");
    expect(calendar.element().textContent).not.toContain("GitHub stars");
    const top = row.getBoundingClientRect().top;
    pending.resolve({ mods: [] });
    await expect.element(loading).not.toBeInTheDocument();
    expect(shelf.element().getBoundingClientRect().top).toBe(top);
    await calendar.click();
    await expect
      .element(screen.getByRole("heading", { name: "Agent-Native Calendar", exact: true }))
      .toBeVisible();
    const open = screen
      .getByRole("button", { name: "Get Agent-Native Calendar", exact: true })
      .element();
    const heading = screen
      .getByRole("heading", { name: "Agent-Native Calendar", exact: true })
      .element();
    // Every detail page puts its primary action under the title.
    expect(open.getBoundingClientRect().top >= heading.getBoundingClientRect().bottom).toBe(true);
    await screen.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(calendar).toHaveFocus();

    await screen.getByRole("button", { name: /FigCraft View app/ }).click();
    const detail = screen.getByRole("region", { name: "FigCraft", exact: true });
    const action = detail.getByRole("button", { name: /^(Get|Open) FigCraft$/ });
    await expect.element(action).toBeVisible();
    const icon = detail.element().querySelector("img")!;
    await icon.decode();
    expect(
      action.element().getBoundingClientRect().top >= icon.getBoundingClientRect().bottom,
    ).toBe(width === 370);
    await page.screenshot({ path: "test-results/app-header-" + width + ".png" });
  },
);

it("returns to an inline mod tile and restores regular rows on filter", async () => {
  await page.viewport(1280, 850);
  directory(async () => ({ mods: [] }));
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Mods", exact: true }).click();
  await expect.element(screen.getByRole("heading", { name: "Discover more mods" })).toBeVisible();
  // oracle-change(apps/web/src/components/launcher/StoreReturn.browser.test.tsx): only the header is limited to two picks.
  const featured = screen.getByRole("region", { name: "Featured" });
  expect(featured.element().querySelectorAll("article [data-mod]")).toHaveLength(2);
  const tile = screen.getByRole("button", { name: /Trace inputs View mod/ });
  await expect.element(tile).toBeVisible();
  await expect
    .element(screen.getByRole("article", { name: "Trace inputs" }))
    .not.toBeInTheDocument();
  tile.element().scrollIntoView({ block: "center", behavior: "instant" });
  const main = screen.getByRole("main").element();
  const top = main.scrollTop;
  await tile.click();
  await expect.element(screen.getByRole("button", { name: "Get Trace inputs" })).toBeEnabled();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(tile).toHaveFocus();
  expect(main.scrollTop).toBe(top);
  expect(screen.container.querySelector(".snap-x")).toBeNull();
  const filter = screen.getByRole("combobox", { name: "Filter by app" });
  await filter.click();
  await page.getByRole("option", { name: "Memos", exact: true }).click();
  await expect.element(screen.getByRole("region", { name: "Featured" })).not.toBeInTheDocument();
  await expect.element(tile).not.toBeInTheDocument();
  await expect.element(screen.getByRole("article", { name: "Carry unfinished" })).toBeVisible();
});

it("copies the public listing by button or shortcut and leaves editable text alone", async () => {
  directory(async () => ({ mods: [] }));
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  requestStoreDetail({ tab: "apps", app: "calendar" });
  await using screen = await render(store(entries));
  await screen.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Copy link" }).click();
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "https://www.agent-native.com/apps/store/calendar/",
  );
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write).toHaveBeenCalledTimes(2);
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  const search = screen.getByRole("searchbox");
  await search.fill("photo & art");
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write).toHaveBeenCalledTimes(2);
  await screen.getByRole("tab", { name: "Apps" }).click();
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write).toHaveBeenLastCalledWith(
    "https://www.agent-native.com/apps/?tab=apps&q=photo+%26+art",
  );
});

it.each([
  ["mailspring", "Mailspring"],
  ["markmap", "Markmap"],
  ["worldmonitor", "World Monitor"],
  ["mail", "Agent-Native Mail"],
])("keeps an unavailable public %s link shareable until Back", async (app, name) => {
  await page.viewport(370, 650);
  directory(async () => ({ mods: [] }));
  ensure.mockClear();
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  requestStoreDetail({ tab: "apps", app });
  await using screen = await render(store());
  expect(screen.container.querySelector("main h1")?.textContent ?? null).toBe(name);
  await expect.element(screen.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect.element(screen.getByText("This app isn’t available on this device.")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^(Get|Open|Import)\b/ }))
    .not.toBeInTheDocument();
  expect(ensure).not.toHaveBeenCalled();
  const link = "https://www.agent-native.com/apps/store/" + app + "/";
  await screen.getByRole("button", { name: "Share", exact: true }).click();
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write.mock.calls).toEqual([[link], [link]]);
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write).toHaveBeenLastCalledWith("https://www.agent-native.com/apps/?tab=apps");
});

it("keeps Escape in setup when a linked mod opens behind it", async () => {
  directory(async () => ({ mods: [] }));
  ensure.mockClear();
  await using screen = await render(
    <>
      {store()}
      <Dialog defaultOpen>
        <DialogPopup aria-label="Connect AI" />
      </Dialog>
    </>,
  );
  const setup = page.getByRole("dialog", { name: "Connect AI" });
  await expect.element(setup).toBeVisible();
  await act(() => requestStoreDetail({ tab: "mods", mod: "figcraft-agent-mentions" }));
  await expect.element(screen.getByText("Back to mods", { exact: true }).first()).toBeVisible();
  expect(setup.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(setup).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  expect(ensure).not.toHaveBeenCalled();
});

it("opens a linked mod without getting it and copies its URL until Back", async () => {
  directory(async () => ({ mods: [] }));
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  ensure.mockClear();
  requestStoreDetail({ tab: "mods", mod: "figcraft-agent-mentions" });
  await using screen = await render(store());
  const card = screen.getByRole("article", { name: "Agent mentions for FigCraft" });
  await expect.element(card.getByRole("button", { name: /^(Get|Manage)/ })).toBeEnabled();
  expect(ensure).not.toHaveBeenCalled();
  await card.getByRole("button", { name: "Share" }).click();
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write.mock.calls).toEqual([
    ["https://www.agent-native.com/apps/?tab=mods&mod=figcraft-agent-mentions"],
    ["https://www.agent-native.com/apps/?tab=mods&mod=figcraft-agent-mentions"],
  ]);
  await card.getByRole("button", { name: "Back to mods" }).click();
  await userEvent.keyboard("{Meta>}l{/Meta}");
  expect(write).toHaveBeenLastCalledWith("https://www.agent-native.com/apps/?tab=mods");
});

it("keeps the same viewport and focus when a local workspace arrives while paging Discover", async () => {
  await page.viewport(1120, 620);
  const pending = Promise.withResolvers<{ mods: never[] }>();
  directory(() => pending.promise);
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await using screen = await render(store(entries));
  const main = screen.getByRole("main").element();
  const next = screen.getByRole("button", { name: "Next in Creative tools" });
  await expect.element(next).toBeEnabled();
  next.element().scrollIntoView({ block: "center", behavior: "instant" });
  const top = main.scrollTop;
  expect(top).toBeGreaterThan(0);
  const creative = screen.getByRole("region", { name: "Creative tools" });
  const grid = () => creative.element().querySelector("[data-discover-grid]")!;
  const picks = () =>
    Array.from(creative.element().querySelectorAll("[data-art]"), (tile) =>
      tile.getAttribute("data-art"),
    );
  const initial = picks();
  expect(initial).toHaveLength(2);
  await next.click();
  await vi.waitFor(() => expect(grid().scrollLeft).toBeGreaterThan(0));
  const local = {
    ...entries[0]!,
    workspaceId: "local",
    profileId: "local-app",
    appId: "local-app",
  };
  await screen.rerender(store([...entries.toReversed(), local]));
  await act(async () => pending.resolve({ mods: [] }));
  await expect.element(screen.getByText("Loading mods…")).not.toBeInTheDocument();
  expect(screen.getByRole("main").element().scrollTop).toBe(top);
  await expect.element(next).toHaveFocus();
  let lastLeft = -1;
  await vi.waitFor(() => {
    const el = grid();
    const gap = parseFloat(getComputedStyle(el).columnGap);
    const stride = (el.firstElementChild?.getBoundingClientRect().width ?? 0) + gap;
    const target = Math.min(
      Math.max(1, Math.round((el.clientWidth + gap) / stride)) * stride,
      el.scrollWidth - el.clientWidth,
    );
    const settled = el.scrollLeft === lastLeft;
    lastLeft = el.scrollLeft;
    expect(settled).toBe(true);
    expect(Math.abs(el.scrollLeft - target)).toBeLessThanOrEqual(2);
  });
  const left = grid().scrollLeft;
  const all = screen.getByRole("button", { name: "View all Creative tools apps" });
  creative.element().scrollIntoView({ block: "start", behavior: "instant" });
  const beforeDrill = main.scrollTop;
  await all.click();
  await expect.element(creative).toHaveFocus();
  expect(picks()).toEqual(initial);
  const developer = screen.getByRole("region", { name: "Developer tools" });
  expect(developer.element().querySelectorAll("[data-art]")).toHaveLength(2);
  expect(creative.element().querySelector("[data-discover-grid]")).toBeNull();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(all).toHaveFocus();
  expect(grid().scrollLeft).toBe(left);
  expect(screen.getByRole("main").element().scrollTop).toBe(beforeDrill);
  expect(picks()).toEqual(initial);
  await screen.getByRole("button", { name: "View all Developer tools apps" }).click();
  await expect.element(developer).toHaveFocus();
  const offset =
    developer.element().getBoundingClientRect().top -
    screen.getByRole("main").element().getBoundingClientRect().top;
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(offset).toBeLessThan(40);
});
