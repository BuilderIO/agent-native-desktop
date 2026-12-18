import "~/index.css";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { setGetStage } from "./getProgress";
import { LauncherHome } from "./LauncherHome";
import {
  editors,
  openEditorMods,
  recordLaunch,
  rememberNativeInstall,
  removeEditor,
  setAppHidden,
  t3App,
} from "./library";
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
  name: "Batch compression",
  description: "Compress a folder of photos together.",
  installed: false,
  canUndo: false,
  phase: "idle",
};
const libraryKey = "agent-native:launcher-library:v1";

function serve({ installerDown = false } = {}) {
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "localList") return { apps: [] };
    if (action === "catalog") return { base, mods: [t3Mod], editorPatches: ["squoosh"] };
    if (action === "reviewedList") {
      if (installerDown) throw new Error("Installer offline");
      return { reviewedStatus: { items: [squooshItem], busy: false, canRetry: false } };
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

async function setup(options?: { installerDown?: boolean }) {
  serve(options);
  await page.viewport(1100, 760);
  onTestFinished(() => {
    setGetStage("squoosh", null);
    setAppHidden(mail.profileId, false);
  });
}

it("names the app on every Store mod card and detail header", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Mods" }).click();
  // Promo cards share the name. The listing card is the one without promo artwork.
  const inbox = screen.getByRole("article", { name: "Priority Inbox" }).last();
  await expect.element(inbox.getByText("for Mail", { exact: true })).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("article", { name: "Batch compression" })
        .getByText("for Squoosh", { exact: true }),
    )
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("article", { name: t3Mod.name }).getByText("for T3 Code", { exact: true }),
    )
    .toBeVisible();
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

it("says which app a mod Get installs first and follows its download", async () => {
  await setup();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="batch" onManage={vi.fn()} />
    </GTProvider>,
  );
  const card = screen.getByRole("article", { name: "Batch compression" });
  await expect.element(card.getByText("Installs Squoosh")).toBeVisible();
  expect(page.getByRole("dialog").query()).toBeNull();
  await act(() => setGetStage("squoosh", "downloading"));
  await expect.element(card.getByText("Downloading Squoosh…")).toBeVisible();
  await act(() => setGetStage("squoosh", null));
  await expect.element(card.getByText("Installs Squoosh")).toBeVisible();
});

it("starts a new mod from the Store Mods header", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Mods" }).click();
  await screen.getByRole("button", { name: "Make a mod" }).click();
  await expect.element(page.getByText("Choose an app")).toBeVisible();
  await page.getByRole("menuitem", { name: t3App.name }).click();
  expect(openEditorMods).toHaveBeenCalledWith(t3App);
});

it("keeps My Apps personal and recommends only Store apps below it", async () => {
  await setup();
  await using screen = await render(launcher("home"));
  await expect.element(screen.getByRole("heading", { name: "No apps yet" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Browse Store" }).first()).toBeVisible();
  const recommended = screen.getByRole("region", { name: "Recommended apps" });
  await expect
    .element(recommended.getByRole("heading", { name: "Recommended apps" }))
    .toBeVisible();
  await expect.element(recommended.getByText("Agent-Native Mail", { exact: true })).toBeVisible();
  for (const hidden of [
    "Agent-Native Docs",
    "Agent-Native Forms",
    "Agent-Native Team Chat",
    "Agent-Native Tasks",
  ])
    expect(recommended.getByText(hidden, { exact: true }).query()).toBeNull();
  const empty = screen.getByRole("heading", { name: "No apps yet" }).element();
  expect(empty.getBoundingClientRect().top).toBeLessThan(
    recommended.element().getBoundingClientRect().top,
  );
});

it("shows bookmarks and blank guest receipts in My Apps and hides them from Installed", async () => {
  await setup();
  const bookmarks = [
    ["jspaint", "web", "JS Paint"],
    ["worldmonitor", "web", "World Monitor"],
    ["drawdb", "", "drawDB"],
  ] as const;
  const installs = [
    ["hyperframes", "0.7.0", "HyperFrames"],
    ["opencode", "1.4.0", "OpenCode"],
    ["excalidraw", "0.18.0", "Excalidraw"],
    ["zen", "1.20.0b", "Zen Browser"],
    ["photocraft", "0.3.0", "PhotoCraft"],
  ] as const;
  const receipts = [...bookmarks, ...installs];
  try {
    for (const [id, version] of receipts) rememberNativeInstall(id, version);
    {
      await using home = await render(launcher("home"));
      for (const [, , name] of receipts) {
        await expect.element(home.getByRole("button", { name, exact: true })).toBeEnabled();
      }
    }
    await using store = await render(launcher("store"));
    await store.getByRole("tab", { name: "Installed" }).click();
    const open = (name: string) => store.getByRole("button", { name: `Open ${name}`, exact: true });
    for (const [, , name] of installs) await expect.element(open(name)).toBeVisible();
    for (const [, , name] of bookmarks) expect(open(name).query()).toBeNull();

    await store.getByRole("button", { name: "Manage PhotoCraft", exact: true }).click();
    await expect.element(page.getByRole("menuitem", { name: "Check now" })).toBeEnabled();
  } finally {
    for (const [id] of receipts) await removeEditor(editors.find((app) => app.id === id)!);
  }
});

// Keep this order: the library is module state, and the tests below add Mail to My Apps.
it("shows short built-in names in My Apps, hides one and brings it back from Installed", async () => {
  await setup();
  recordLaunch(mail);
  {
    await using screen = await render(launcher("home"));
    const tile = screen.getByRole("button", { name: "Agent-Native Mail", exact: true });
    await expect.element(tile.getByText("Mail", { exact: true })).toBeVisible();
    expect(screen.getByText("AN Mail").query()).toBeNull();
    const recommended = screen.getByRole("region", { name: "Recommended apps" });
    expect(recommended.getByText("Agent-Native Mail", { exact: true }).query()).toBeNull();
    await screen.getByRole("searchbox", { name: "Search" }).fill("figcraft");
    await expect.element(screen.getByText("No apps found.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Recommended apps" }).query()).toBeNull();
    await screen.getByRole("searchbox", { name: "Search" }).fill("");
    await tile.click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Hide", exact: true }).click();
    await expect.element(tile).not.toBeInTheDocument();
    await expect.element(screen.getByRole("heading", { name: "No apps yet" })).toBeVisible();
  }
  await using store = await render(launcher("store"));
  await store.getByRole("tab", { name: "Installed" }).click();
  await expect.element(store.getByRole("heading", { name: "Apps", exact: true })).toBeVisible();
  await expect.element(store.getByRole("heading", { name: "Mods", exact: true })).toBeVisible();
  // A hidden app stays listed here, so it can come back.
  await expect.element(store.getByRole("button", { name: "Open Agent-Native Mail" })).toBeVisible();
  await expect.element(store.getByText("Hidden from My Apps")).toBeVisible();
  expect(JSON.parse(localStorage.getItem(libraryKey)!).hidden).toEqual([mail.profileId]);
  await store.getByRole("button", { name: "Manage Agent-Native Mail" }).click();
  await page.getByRole("menuitem", { name: "Show in My Apps" }).click();
  await expect.element(store.getByText("Hidden from My Apps")).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(libraryKey)!).hidden).toEqual([]);
  await store.getByRole("button", { name: "Manage Agent-Native Mail" }).click();
  await page.getByRole("menuitem", { name: "Hide from My Apps" }).click();
  await expect.element(store.getByText("Hidden from My Apps")).toBeVisible();
  expect(JSON.parse(localStorage.getItem(libraryKey)!).hidden).toEqual([mail.profileId]);
});

it("leaves a hidden built-in app out of My Apps and its recommendations", async () => {
  await setup();
  setAppHidden(mail.profileId, true);
  await using screen = await render(launcher("home"));
  await expect.element(screen.getByRole("heading", { name: "No apps yet" })).toBeVisible();
  const recommended = screen.getByRole("region", { name: "Recommended apps" });
  await expect.element(recommended).toBeVisible();
  expect(recommended.getByText("Agent-Native Mail", { exact: true }).query()).toBeNull();
});

it("points a search to matches on the other Store tab", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await screen.getByRole("tab", { name: "Apps" }).click();
  await screen.getByRole("searchbox", { name: "Search" }).fill("priority inbox");
  await expect.element(screen.getByText(/mods? also match/)).toBeVisible();
  await screen.getByRole("button", { name: "View mods" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("article", { name: "Priority Inbox" }).first())
    .toBeVisible();
  await screen.getByRole("searchbox", { name: "Search" }).fill("figcraft");
  await expect.element(screen.getByText(/apps? also match/)).toBeVisible();
  await screen.getByRole("button", { name: "View apps" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
});

it("lists a featured app once per Discover category", async () => {
  await setup();
  await using screen = await render(launcher("store"));
  await expect.element(screen.getByRole("tab", { name: "Discover" })).toBeVisible();
  const sections = [...screen.container.querySelectorAll("section[aria-label]")].filter(
    (section) => section.querySelector("[data-art]") && section.querySelector(".border-b"),
  );
  expect(sections.length).toBeGreaterThan(0);
  for (const section of sections) {
    const featured = [...section.querySelectorAll("[data-art]")].map(
      (card) => editors.find((app) => app.id === card.getAttribute("data-art"))?.name,
    );
    const rows = [...section.querySelectorAll(".border-b > button .font-semibold")].map(
      (title) => title.textContent,
    );
    for (const name of featured) expect(rows).not.toContain(name);
  }
});
