import { sourcePackages } from "@agent-native/shell/sourcePackages";
import "../../../test/storeAgent";
import "~/index.css";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { m } from "~/i18n/messages";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { setGetStage } from "./getProgress";
import { LauncherHome } from "./LauncherHome";
import { editors, openEditorMods, recordLaunch, setWorkspaceInstalled, t3App } from "./library";
import { nativeExternalListing } from "./nativeExternalClient";
import { StoreMods } from "./StoreMods";

const { source } = vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  return { source: vi.fn() };
});
vi.mock("./library", async (load) => ({
  ...(await load<typeof import("./library")>()),
  acquireForMod: async () => true,
  openEditorMods: vi.fn(),
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.unstubAllGlobals();

const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const mail = entries.find((entry) => entry.catalogId === "mail-2")!;
const base = "0".repeat(40);
const t3Mod = { name: "Quiet sidebar", instructions: "Hide the footer.", patch: "quiet", base };
const squooshItem = {
  appId: "squoosh",
  id: "squoosh:batch",
  name: "Compress multiple images",
  description: "Compress a folder of photos together.",
  installed: false,
  canUndo: false,
  phase: "idle",
};

function serve({ installerDown = false, editorMods = false } = {}) {
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "localList") return { apps: [] };
    if (action === "catalog") return { base, mods: [t3Mod], editorPatches: ["squoosh"] };
    if (action === "reviewedList") {
      if (installerDown) throw new Error("Installer offline");
      const items = [squooshItem];
      if (editorMods) {
        for (const id of ["openpencil-remap-fonts", "openpencil-spacing-guides"] as const) {
          const { patchId, manifest } = sourcePackages[id];
          items.push({
            ...squooshItem,
            appId: "openpencil",
            id: "openpencil:" + patchId,
            name: manifest.title,
            description: manifest.summary,
          });
        }
      }
      return { reviewedStatus: { items, busy: false, canRetry: false } };
    }
    if (action === "modDirectory") return { publicMods: [] };
    return {};
  });
}

function launcher(page: "home" | "store") {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div style={{ height: 760 }}>
          <ConfirmDialogHost />
          <LauncherHome
            entries={entries}
            initialPage={page}
            onOpenApp={vi.fn()}
            onOpenMods={vi.fn()}
          />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

async function setup(options?: { installerDown?: boolean; editorMods?: boolean }) {
  serve(options);
  await page.viewport(1100, 760);
  onTestFinished(() => {
    setGetStage("squoosh", null);
    setWorkspaceInstalled(mail, false);
    refreshTheme();
  });
}

it("keeps app labels in mixed lists and detail, omitting them under named app headings", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Mods" }).click();
  // Promo cards share the name. The listing card is the one without promo artwork.
  const inbox = screen.getByRole("article", { name: "Priority Inbox" }).last();
  await expect.element(inbox.getByText("for Mail", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(
      screen
        .getByRole("article", { name: "Compress multiple images" })
        .getByText("for Squoosh", { exact: true }),
    )
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("article", { name: t3Mod.name }).getByText("for T3 Code", { exact: true }),
    )
    .not.toBeInTheDocument();
  await inbox.getByRole("button", { name: "Priority Inbox", exact: true }).click();
  const detail = screen.getByRole("article", { name: "Priority Inbox" });
  await expect.element(detail.getByRole("heading", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(detail.getByText("for Mail", { exact: true })).toBeVisible();
});

it("opens a T3 Code mod's detail even while the installer is unavailable", async () => {
  await setup({ installerDown: true });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="" onManage={vi.fn()} />
    </GTProvider>,
  );
  const row = screen.getByRole("button", { name: t3Mod.name, exact: true });
  await expect.element(row).toBeEnabled();
  await row.click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  await expect.element(screen.getByText(t3Mod.instructions)).toBeVisible();
});

it("follows the app download of a mod Get without a caption beforehand", async () => {
  await setup();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="multiple images" onManage={vi.fn()} />
    </GTProvider>,
  );
  const card = screen.getByRole("article", { name: "Compress multiple images" });
  await expect
    .element(card.getByRole("button", { name: "Get Compress multiple images" }))
    .toBeVisible();
  expect(card.element().textContent).not.toMatch(/Installs/);
  expect(page.getByRole("dialog").query()).toBeNull();
  await act(() => setGetStage("squoosh", "downloading"));
  await expect.element(card.getByText("Downloading Squoosh…")).toBeVisible();
  await act(() => setGetStage("squoosh", null));
  await expect.element(card.getByText("Downloading Squoosh…")).not.toBeInTheDocument();
  expect(card.element().textContent).not.toMatch(/Installs/);
});

it("starts a new mod from the Store Mods header", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Mods" }).click();
  await screen.getByRole("button", { name: "Make a mod" }).click();
  await expect.element(page.getByText("Choose an app")).toBeVisible();
  const item = page.getByRole("menuitem", { name: new RegExp(t3App.name) });
  await expect.element(item.getByText("Download required")).toBeVisible();
  await item.click();
  expect(openEditorMods).toHaveBeenCalledWith(t3App, "compose", screen.router);
});

it("keeps My Apps personal and recommends only Store apps below it", async () => {
  await setup();
  await using screen = await render(launcher("home"));
  await expect
    .element(screen.getByRole("heading", { name: "Add your first app to My Apps" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Browse Apps & Mods" }).first())
    .toBeVisible();
  expect(screen.getByRole("region", { name: "Ready to open" }).query()).toBeNull();
  const recommended = screen.getByRole("region", { name: "Recommended apps" });
  await expect
    .element(recommended.getByRole("heading", { name: "Recommended apps" }))
    .toBeVisible();
  await expect.element(recommended.getByRole("button", { name: "Get Excalidraw" })).toBeVisible();
  expect(recommended.element().textContent).not.toContain("Agent-Native");
  for (const hidden of [
    "Agent-Native Docs",
    "Agent-Native Forms",
    "Agent-Native Team Chat",
    "Agent-Native Tasks",
  ])
    expect(recommended.getByText(hidden, { exact: true }).query()).toBeNull();
  const empty = screen.getByRole("heading", { name: "Add your first app to My Apps" }).element();
  expect(empty.getBoundingClientRect().top).toBeLessThan(
    recommended.element().getBoundingClientRect().top,
  );
});

it("installs a workspace app from search, uninstalls from the tile and Installed, and gets again from search", async () => {
  await setup();
  await using screen = await render(launcher("home"));
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const tile = button("Agent-Native Mail");
  const get = button("Get Agent-Native Mail");
  const open = button("Open Agent-Native Mail");
  async function capture(view: string) {
    for (const theme of ["light", "dark"] as const) {
      applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
      await page.screenshot({
        element: screen.getByRole("main").element(),
        path: "test-results/workspace-" + view + "-" + theme + ".png",
      });
    }
  }
  const confirm = () =>
    page.getByRole("alertdialog").getByRole("button", { name: "Uninstall" }).click();
  await expect.element(screen.getByRole("heading", { name: "Recommended apps" })).toBeVisible();
  expect(get.query()).toBeNull();
  await capture("empty");
  const search = screen.getByRole("searchbox");
  await search.fill("mail");
  await get.click();
  await search.fill("");
  await expect.element(tile.getByText("Mail", { exact: true })).toBeVisible();
  expect(get.query()).toBeNull();
  await capture("installed");
  await search.fill("mail");
  await expect.element(open).toBeVisible();
  await search.fill("");
  await tile.click({ button: "right" });
  expect(page.getByRole("menuitem", { name: "Hide", exact: true }).query()).toBeNull();
  await page.getByRole("menuitem", { name: "Uninstall..." }).click();
  await confirm();
  await expect.element(tile).not.toBeInTheDocument();
  await act(() => recordLaunch(mail));
  expect(get.query()).toBeNull();
  await search.fill("mail");
  await expect.element(screen.getByText("No matches in My Apps")).toBeVisible();
  await get.click();
  await expect.element(open).toBeVisible();
  expect(get.query()).toBeNull();
  await search.fill("");
  await tile.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Uninstall..." }).click();
  await confirm();
  await expect.element(tile).not.toBeInTheDocument();
  await screen.rerender(launcher("store"));
  await screen.getByRole("tab", { name: "Installed" }).click();
  await expect.element(open).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Apps" }).click();
  await search.fill("mail");
  await screen
    .getByRole("button", { name: /^Agent-Native Mail / })
    .first()
    .click();
  await expect.element(get).toBeVisible();
  await capture("detail");
  await get.click();
  await expect.element(open).toBeVisible();
  await button("More actions").click();
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await button("More actions").click();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await button("Back").click();
  await screen.getByRole("tab", { name: "Installed" }).click();
  await expect.element(open).toBeVisible();
  await button("Manage Agent-Native Mail").click();
  await page.getByRole("menuitem", { name: "Uninstall" }).click();
  await confirm();
  await expect.element(open).not.toBeInTheDocument();
});

it("shows only matching Discover groups and restores the search after opening a result", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  const search = screen.getByRole("searchbox");
  const apps = screen.getByRole("heading", { name: "Apps", exact: true });
  const mods = screen.getByRole("heading", { name: "Mods", exact: true });
  const clear = screen.getByRole("button", { name: "Clear search" });
  await search.fill("JS Paint");
  await expect.element(apps).toBeVisible();
  await expect.element(mods).not.toBeInTheDocument();
  await search.fill("priority inbox");
  await expect.element(apps).not.toBeInTheDocument();
  await expect.element(mods).toBeVisible();
  await expect.element(clear).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Get Priority Inbox" })).toBeVisible();
  await search.fill("t3 cod");
  const app = screen.getByRole("button", { name: /^T3 Code / });
  const mod = screen.getByRole("button", { name: t3Mod.name, exact: true });
  await expect.element(app).toBeVisible();
  await expect.element(mod).toBeVisible();
  await expect.element(screen.getByText(/also match/)).not.toBeInTheDocument();
  await app.click();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(app).toHaveFocus();
  await expect.element(search).toHaveValue("t3 cod");
  (mod.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toHaveFocus();
  await expect.element(app).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(mod).toHaveFocus();
  await expect.element(search).toHaveValue("t3 cod");
  await search.fill("no-such-result-99999");
  await expect.element(screen.getByRole("heading", { name: "No results found." })).toBeVisible();
  await expect.element(apps).not.toBeInTheDocument();
  await expect.element(mods).not.toBeInTheDocument();
  await clear.click();
  await expect.element(search).toHaveValue("");
  await expect
    .element(screen.getByRole("tab", { name: "Discover" }))
    .toHaveAttribute("aria-selected", "true");
});

it("shares semantic matches across Apps and Mods", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Apps" }).click();
  const search = screen.getByRole("searchbox");
  await search.fill("mic pops");
  await screen.getByRole("button", { name: "View mods" }).click();
  const plosives = nativeExternalListing("audacity")!.mods.filter(
    (mod) => mod.id === "detect-plosives",
  );
  expect(plosives).toHaveLength(1);
  await expect
    .element(screen.getByRole("article", { name: m(plosives[0]!.name), exact: true }))
    .toBeVisible();
  await search.fill("fotoshop");
  await screen.getByRole("button", { name: "View apps" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get PhotoCraft" }).first())
    .toBeVisible();
});

it("finds local web mods by title or Claude mention in the Mods tab", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Mods" }).click();
  const search = screen.getByRole("searchbox", { name: "Search" });
  for (const query of [
    "Route comments",
    "@Claude",
    "Compare answers",
    "Collect code",
    "Copy a handoff",
    "Check before sending",
  ]) {
    const name = query === "@Claude" ? "Route comments" : query;
    await search.fill(query);
    const card = screen.getByRole("article", { name });
    await expect.element(card).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Get " + name })).toBeVisible();
  }
});

it("points a search to matches on the other Store tab", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Apps" }).click();
  await screen.getByRole("searchbox", { name: "Search" }).fill("priority inbox");
  const viewMod = screen.getByRole("button", { name: "View 1 matching mod" });
  await expect.element(viewMod).toBeVisible();
  expect(screen.getByText("No matches in My Apps").query()).toBeNull();
  expect(screen.getByText(/also matches/).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Import from GitHub" }).query()).toBeNull();
  await viewMod.click();
  await expect.element(screen.getByRole("searchbox")).toHaveValue("priority inbox");
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("article", { name: "Priority Inbox" }).first())
    .toBeVisible();
  await screen.getByRole("searchbox", { name: "Search" }).fill("JS Paint");
  await screen.getByRole("button", { name: "View 1 matching app" }).click();
  await expect.element(screen.getByRole("searchbox")).toHaveValue("JS Paint");
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
});

it("lists a featured app once per Discover category", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await expect.element(screen.getByRole("tab", { name: "Discover" })).toBeVisible();
  const sections = [...screen.container.querySelectorAll("section[aria-label]")].filter(
    (section) =>
      section.querySelector("[data-art]") && section.querySelector('[data-store-row="compact"]'),
  );
  expect(sections.length).toBeGreaterThan(0);
  for (const section of sections) {
    const featured = [...section.querySelectorAll("[data-art]")].map(
      (card) => editors.find((app) => app.id === card.getAttribute("data-art"))?.name,
    );
    const rows = [
      ...section.querySelectorAll('[data-store-row="compact"] > button .font-semibold'),
    ].map((title) => title.textContent);
    for (const name of featured) expect(rows).not.toContain(name);
  }
});

it.each([
  ["OpenPencil", "FigCraft", 1080, "light"],
  ["PhotoCraft", "LightCraft", 450, "dark"],
] as const)(
  "opens a related editor from %s and returns to the same row and search",
  async (name, other, width, theme) => {
    await setup({ editorMods: true });
    applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
    await page.viewport(width, 760);
    await using screen = await render(launcher("store"));
    await screen.getByRole("tab", { name: "Apps" }).click();
    const search = screen.getByRole("searchbox");
    await search.fill(name);
    const original = screen.getByRole("button", { name: new RegExp("^" + name + " ") }).first();
    await original.click();
    const main = screen.getByRole("main").element();
    const region = screen.getByRole("region", { name, exact: true });
    const links = region.getByRole("region", { name: "Related apps" });
    const target = links.getByRole("button", { name: new RegExp("^" + other + " ") });
    const section = links.element();
    if (name === "OpenPencil")
      await expect.element(region.getByText("Remap fonts", { exact: true }).first()).toBeVisible();
    section.scrollIntoView({ block: "center" });
    await expect
      .element(region.getByRole("tab", { name: "Overview" }))
      .toHaveAttribute("aria-selected", "true");
    await page.screenshot({
      element: main,
      path: "test-results/related-" + name + "-after.png",
    });
    await expect.element(target).toBeVisible();
    expect(links.getByRole("button", { name: /^Get / }).query()).toBeNull();
    expect(links.getByRole("button", { name: new RegExp("^" + name + " ") }).query()).toBeNull();
    const top = main.scrollTop;
    await target.click();
    const next = screen.getByRole("region", { name: other, exact: true });
    await expect.element(next).toBeVisible();
    expect(main.scrollTop).toBe(0);
    await next.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(target).toHaveFocus();
    expect(main.scrollTop).toBeCloseTo(top, 0);
    await region.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(search).toHaveValue(name);
    await expect.element(original).toHaveFocus();
    await search.fill(other);
    await screen
      .getByRole("button", { name: new RegExp("^" + other + " ") })
      .first()
      .click();
    await next.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(search).toHaveValue(other);
  },
);
