import "../../../test/storeAgent";
import "~/index.css";
import { appTier } from "../../../../../agent-native/upstream/packages/mods/desktop/store/storeTiers";
import sidebarPatch from "../../../../../agent-native/upstream/mods/t3/simple-sidebar/changes.patch?raw";
import pickerPatch from "../../../../../agent-native/upstream/mods/t3/browser-element-picker/changes.patch?raw";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { starCount, repo } from "./ProjectLinks";
import { LauncherHome } from "./LauncherHome";
import { ModsPage } from "../mods/ModsPage";
import {
  acquire,
  activeEditor,
  closeEditor,
  editors,
  editorMatchesTheme,
  removeEditor,
  setWorkspaceInstalled,
  requestStoreDetail,
  rememberNativeInstall,
  t3App,
} from "./library";

const { source, ensure, remove } = vi.hoisted(() => {
  const ensure = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove });
  return { source: vi.fn().mockResolvedValue({ apps: [] }), ensure, remove };
});
// Card interactions have a ready prerequisite. AppGet exercises the real acquisition handoff.
vi.mock("./library", async (load) => ({
  ...(await load<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
// The fixture controls tool callbacks. AppInstallChat covers the provider lifecycle.
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: { createThread: async () => null },
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));

const confirmRemoval = vi.hoisted(() => vi.fn());
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirmRemoval }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
// The library captures its runtime during import. Restore the global before any tests.
vi.unstubAllGlobals();

it("retries the same editor after a failed first download without installing extra mods", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const pending = Promise.withResolvers<never>();
  ensure.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  try {
    await page.viewport(960, 520);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div style={{ height: 500 }}>
            <LauncherHome
              entries={[]}
              initialPage="store"
              onOpenApp={vi.fn()}
              onOpenMods={vi.fn()}
            />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const get = screen.getByRole("button", { name: "Get FigCraft" }).first();
    await get.click();
    await expect.element(screen.getByText("Downloading FigCraft…")).toBeVisible();
    await expect.element(get).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("progressbar", { name: /Preparing.*FigCraft/ }).first())
      .toBeVisible();
    // A second entry point must share the pending Get, even before the first download fails.
    await acquire(app, "get");
    expect(ensure).toHaveBeenCalledExactlyOnceWith(app.id, "weekly");
    expect(activeEditor()).toBeNull();
    const list = screen.getByRole("main").element();
    list.scrollTop = list.scrollHeight;
    expect(list.scrollTop).toBeGreaterThan(200);
    const progress = screen.getByText("Downloading FigCraft…").element().getBoundingClientRect();
    expect(progress.top).toBeGreaterThanOrEqual(list.getBoundingClientRect().top);
    pending.reject(new Error("Editor download interrupted"));
    expect(screen.container.textContent).not.toContain("Editor download interrupted");
    expect(screen.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(ensure.mock.calls).toEqual([
      [app.id, "weekly"],
      [app.id, "weekly"],
    ]);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft.mods,
    ).toEqual(["original-tabs"]);
    await expect
      .element(screen.getByText("Could not install FigCraft. Try again."))
      .not.toBeInTheDocument();
    expect(ensure).toHaveBeenCalledTimes(2);
  } finally {
    pending.reject(new Error("Fixture closed"));
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("changes FigCraft appearance and manages its mods without downloading the editor again", async () => {
  const app = await installFigCraft();
  ensure.mockClear();
  try {
    await page.viewport(960, 520);
    await using screen = await renderStore("store");
    await screen.getByRole("button", { name: /FigCraft View app/ }).click();
    await screen.getByText("Source and Desktop changes").click();
    const appearance = screen.getByRole("combobox", { name: "Editor appearance" });
    await expect.element(appearance).toHaveTextContent("Use Desktop setting");
    await appearance.click();
    await page.getByRole("option", { name: "Use editor theme" }).click();
    expect(editorMatchesTheme(app.id)).toBe(false);
    await appearance.click();
    await page.getByRole("option", { name: "Use Desktop setting" }).click();
    expect(editorMatchesTheme(app.id)).toBe(true);
    await screen.getByRole("tab", { name: "Mods" }).click();
    const getTabs = screen.getByRole("button", { name: "Get Use Agent-Native tabs" });
    const manageTabs = screen.getByRole("button", { name: "Manage Use Agent-Native tabs" });
    await expect.element(getTabs).toBeEnabled();
    for (const name of [
      "Agent mentions for FigCraft",
      "Edit copy in PhotoCraft",
      "Preview color variant",
    ]) {
      await expect
        .element(screen.getByRole("button", { name: "Get " + name, exact: true }))
        .toBeEnabled();
    }
    await getTabs.click();
    await screen.getByRole("button", { name: "Back", exact: true }).click();
    await screen.getByRole("button", { name: /FigCraft View app/ }).click();
    await screen.getByRole("tab", { name: "Mods" }).click();
    await expect.element(manageTabs).toBeEnabled();
    await manageTabs.click();
    await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
    await expect.element(getTabs).toBeEnabled();
    await expect
      .element(screen.getByRole("heading", { name: "Recommended", exact: true }))
      .not.toBeInTheDocument();

    await expect.element(screen.getByText("Agent mentions for FigCraft")).toBeVisible();
    expect(ensure).not.toHaveBeenCalled();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("shows a failed T3 start with its safe detail behind Show details and keeps Retry", async () => {
  source.mockImplementation(async ({ action }) => {
    if (action === "open")
      throw new Error(
        "T3 stopped before it finished starting.\n\nDetails:\nT3 exited with code 78.",
      );
    return { apps: [] };
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await act(() => acquire(t3App, "open"));
    await expect.element(screen.getByText("T3 stopped before it finished starting.")).toBeVisible();
    await expect.element(screen.getByText("T3 exited with code 78.")).not.toBeVisible();
    await screen.getByText("Show details").click();
    await expect.element(screen.getByText("T3 exited with code 78.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy help draft" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  } finally {
    source.mockResolvedValue({ apps: [] });
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("links the unofficial T3 listing to the guest README and repository", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await act(() => requestStoreDetail("t3"));
  await expect.element(screen.getByText(/native T3 Connect sign-in/)).toBeVisible();
  await expect.element(screen.getByText(/unofficial edition/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Project README" }))
    .toHaveAttribute("href", t3Guest.source + "#readme");
  await expect
    .element(screen.getByRole("link", { name: "GitHub repository" }))
    .toHaveAttribute("href", t3Guest.source);
});

it("explains the local Plannotator review and how feedback leaves it", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("tab", { name: "Apps" }).click();
  await screen.getByRole("button", { name: /^Plannotator .*Review a local Markdown plan/ }).click();
  await expect.element(screen.getByRole("heading", { name: "About Plannotator" })).toBeVisible();
  await expect.element(screen.getByText(/one local plan/)).toBeVisible();
  await expect
    .element(screen.getByText(/Consolidated review notes ready to copy and share/))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Project README" }))
    .toHaveAttribute("href", "https://github.com/backnotprop/plannotator#readme");
});

it("opens Excalidraw from Discover and browses its gallery offline", async () => {
  await using screen = await renderStore("store");
  await expect.element(screen.getByRole("button", { name: /Excalidraw View app/ })).toBeVisible();
  const cards = [...screen.container.querySelectorAll("article [data-art]")].slice(0, 4);
  expect(cards.map((card) => appTier(card.getAttribute("data-art")!))).toEqual([1, 1, 1, 1]);
  await Promise.all(cards.map((card) => card.querySelector("img")!.decode()));
  for (const card of cards) {
    expect(getComputedStyle(card).backgroundImage).toBe("none");
    expect(card.querySelector('[id^="feature-scope-"]')).toBeNull();
    expect(card.textContent).not.toMatch(
      /Reviewed mods|Mods in Preview|Local review|Source only|Website only/,
    );
  }
  await expect.element(screen.getByRole("button", { name: /Orca/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /website/i })).not.toBeInTheDocument();
  const get = screen.getByRole("button", { name: "Get Excalidraw", exact: true });
  await expect.element(get.first()).toBeVisible();
  expect(get.first().element().textContent?.trim()).toBe("Get");
  using _offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await screen
    .getByRole("button", { name: /^Excalidraw .*Sketch diagrams and whiteboards/ })
    .click();
  await expect
    .element(page.getByRole("link", { name: "Project website" }))
    .toHaveAttribute("href", "https://excalidraw.com/");
  await expect
    .element(page.getByRole("link", { name: "GitHub repository" }))
    .toHaveAttribute("href", "https://github.com/excalidraw/excalidraw");
  const about = screen.container.querySelector("main section");
  const features = [...about!.querySelectorAll("ul")];
  expect(about?.querySelectorAll("h3")).toHaveLength(0);
  expect(features).toHaveLength(1);
  expect(features[0]!.querySelectorAll("li").length).toBeGreaterThanOrEqual(4);
  expect(features[0]?.textContent).toContain("Real-time shared boards");
  expect(about?.nextElementSibling?.querySelectorAll("a")).toHaveLength(2);
  await expect.element(screen.getByText(/Save your file before switching/)).toBeVisible();
  await expect.element(screen.getByText("Website or local app")).toBeVisible();
  const hosted = screen.getByText("Hosted app", { exact: true });
  await expect.element(hosted).not.toBeInTheDocument();
  await expect.element(get).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Mods" })).toBeVisible();
  await page.getByRole("button", { name: "Excalidraw screenshot 1 of 2", exact: true }).click();
  await page.getByRole("button", { name: /Enlarge Excalidraw screenshot 1/ }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  // Arrow keys only reach the gallery once the opening dialog has taken focus.
  await expect.poll(() => dialog.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(dialog.getByRole("img"))
    .toHaveAttribute("alt", "Excalidraw screenshot 2 of 2");
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("gets Excalidraw by building its local edition, then labels it by its live edition", async () => {
  const app = editors.find((editor) => editor.id === "excalidraw")!;
  ensure.mockClear();
  remove.mockClear();
  source.mockClear();
  source.mockImplementation(async ({ action }) =>
    action === "editorInstall"
      ? { editionUrl: "t3code://excalidraw.artcraft.invalid/", activeVersion: "0.18.1" }
      : action === "editorStatus"
        ? { prepared: true, version: "0.18.1", saved: false }
        : { apps: [] },
  );
  try {
    requestStoreDetail(app.id);
    await using screen = await renderStore("store");
    const get = screen.getByRole("button", { name: "Get Excalidraw", exact: true });
    const hosted = screen.getByText("Hosted app", { exact: true });
    await expect.element(screen.getByRole("heading", { name: app.name })).toBeVisible();
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(source).toHaveBeenCalledWith({
      action: "editorInstall",
      id: app.id,
      authorized: true,
      requestId: expect.any(String),
    });
    const open = screen.getByRole("button", { name: "Open Excalidraw", exact: true });
    await expect.element(open).toHaveTextContent("Open");
    await expect.element(screen.getByRole("button", { name: /website/i })).not.toBeInTheDocument();
    // Get opens the local edition it built, never the website.
    await expect.element(screen.getByText("Local app", { exact: true })).toBeVisible();
    await expect.element(hosted).not.toBeInTheDocument();
    await act(() => closeEditor(app.id));

    // A saved edition can differ from the last version recorded in My Apps.
    source.mockImplementation(async ({ action }) =>
      action === "editorStatus"
        ? {
            editionUrl: "t3code://excalidraw.artcraft.invalid/",
            activeVersion: "0.18.1",
            saved: true,
          }
        : { apps: [] },
    );
    await expect.element(open).toBeVisible();
    await open.click();
    await expect.element(screen.getByText("Local app", { exact: true })).toBeVisible();
    await expect.element(open).toBeVisible();
    await expect.element(hosted).not.toBeInTheDocument();
    await expect.element(open).toBeVisible();
    remove.mockRejectedValueOnce(new Error("Finish editing before uninstalling."));
    confirmRemoval.mockResolvedValueOnce(true);
    const actions = screen.getByRole("button", { name: "More actions", exact: true });
    const uninstall = page.getByRole("menuitem", { name: "Uninstall", exact: true });
    await actions.click();
    await uninstall.click();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(app.id));
    await actions.click();
    await expect.element(uninstall).toBeEnabled();
    expect(installedIds()).toContain(app.id);
    expect(activeEditor()).toBe(app.id);

    confirmRemoval.mockResolvedValueOnce(true);
    await uninstall.click();
    await vi.waitFor(() => expect(installedIds()).not.toContain(app.id));
    expect(confirmRemoval).toHaveBeenCalledWith(
      expect.stringMatching(/^Uninstall Excalidraw\?\n/),
      expect.objectContaining({ variant: "destructive", confirmLabel: "Uninstall" }),
    );
    await actions.click();
    await expect.element(uninstall).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(ensure).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(installedIds()).not.toContain(app.id);
    expect(activeEditor()).not.toBe(app.id);
    await expect.element(get).toBeVisible();
    source.mockImplementation(async ({ action }) =>
      action === "editorInstall"
        ? { editionUrl: "t3code://excalidraw.artcraft.invalid/", activeVersion: "0.18.1" }
        : { apps: [] },
    );
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(installedIds()).toContain(app.id);
    expect(
      source.mock.calls.filter(([request]) => request.action === "editorInstall"),
    ).toHaveLength(2);
    const requests = source.mock.calls.map(([request]) => request);
    // The open Store checks for newly reviewed mods.
    expect(requests).toContainEqual({ action: "modRefresh" });
    // List the unexpected requests, so a failure names them.
    expect(
      requests.filter(
        (request) =>
          !(
            request.action === "localList" ||
            request.action === "communityList" ||
            request.action === "catalog" ||
            request.action === "reviewedList" ||
            (request.action === "modRefresh" && Object.keys(request).length === 1) ||
            (["editorStatus", "editorStock", "editorInstall"].includes(request.action) &&
              request.id === "excalidraw")
          ),
      ),
    ).toEqual([]);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it.each([
  { id: "hyperframes", button: "Get HyperFrames", version: "0.10.42" },
  { id: "plannotator", button: "Get Plannotator", version: "0.29.29" },
])("retries a failed $id launch from the Store", async ({ id, button, version }) => {
  const app = editors.find((editor) => editor.id === id)!;
  let attempts = 0;
  source.mockImplementation(async ({ action, id }) => {
    if (action === "open" && id === app.id) {
      if (++attempts === 1) throw new Error("Download failed");
      return { version };
    }
    return { apps: [] };
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("tab", { name: "Apps" }).click();
    await screen.getByRole("button", { name: button, exact: true }).click();
    expect(screen.container.textContent).not.toContain("Download failed");
    expect(screen.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(attempts).toBe(2);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it("keeps unlisted apps, unsupported websites and source-only projects out of the Store", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("tab", { name: "Apps" }).click();
  for (const id of [
    "pixelorama",
    "readest",
    "marimo",
    "markmap",
    "worldmonitor",
    "fontcraft",
    "mailspring",
    "skyline",
    "orca",
  ]) {
    const name = editors.find((entry) => entry.id === id)?.name ?? "Orca";
    await expect
      .element(screen.getByRole("button", { name: new RegExp("^" + name + " ") }))
      .not.toBeInTheDocument();
  }
  await expect.element(screen.getByText("More open-source projects")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /website/i })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Get / }).first()).toBeVisible();
});

it.each(["Mailspring", "Skyline", "Telegram"])("omits %s from Store search", async (name) => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("searchbox", { name: "Search" }).fill(name);
  await expect.element(screen.getByText("No results found.")).toBeVisible();
});

it.each(["pixelorama", "readest", "marimo"])(
  "keeps a saved %s out of Store browsing but openable from search with its project links",
  async (id) => {
    const app = editors.find((entry) => entry.id === id)!;
    rememberNativeInstall(app.id, "hosted");
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <LauncherHome
              entries={[]}
              initialPage="store"
              onOpenApp={vi.fn()}
              onOpenMods={vi.fn()}
            />
          </TooltipProvider>
        </GTProvider>,
      );
      const row = screen.getByRole("button", {
        name: new RegExp("^" + app.name + " .*GitHub stars"),
      });
      await expect.element(row).not.toBeInTheDocument();
      await screen.getByRole("searchbox", { name: "Search" }).fill(app.name);
      await expect
        .element(screen.getByRole("button", { name: "Get " + app.name, exact: true }))
        .not.toBeInTheDocument();
      await row.first().click();
      await expect
        .element(screen.getByRole("heading", { name: "About " + app.name }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Open " + app.name, exact: true }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("link", { name: "GitHub repository" }))
        .toHaveAttribute("href", app.source);
      await expect.element(screen.getByText("Hosted app", { exact: true })).toBeVisible();
      await expect.element(screen.getByText(/You can’t edit its source here/)).toBeVisible();
      await expect.element(screen.getByText(/prompt edits/)).not.toBeInTheDocument();
      await expect
        .element(screen.getByText("Editable source", { exact: true }))
        .not.toBeInTheDocument();
      await screen.getByRole("button", { name: "Open " + app.name, exact: true }).click();
      await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    } finally {
      closeEditor(app.id);
      await removeEditor(app);
    }
  },
);

it.each([
  { id: "excalidraw", reply: { setupIssue: "cancelled" }, error: null },
  {
    id: "squoosh",
    reply: { setupIssue: "failed" },
    error: "Could not set up Squoosh source. Check your connection and free space, then try again.",
  },
])("leaves $id uninstalled when its setup returns $reply", async ({ id, reply, error }) => {
  const app = editors.find((entry) => entry.id === id)!;
  source.mockImplementation(async ({ action }) =>
    action === "editorInstall" ? reply : { apps: [] },
  );
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("tab", { name: "Apps" }).click();
    await screen
      .getByRole("button", { name: "Get " + app.name, exact: true })
      .first()
      .click();
    if (error) await expect.element(screen.getByText(error)).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "editorInstall",
        id,
        authorized: true,
        requestId: expect.any(String),
      }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Get " + app.name, exact: true }).first())
      .toBeVisible();
    expect(activeEditor()).toBeNull();
    expect(localStorage.getItem("agent-native:launcher-library:v1") ?? "").not.toContain(`"${id}"`);
  } finally {
    source.mockResolvedValue({ apps: [] });
  }
});

const renderStore = (
  initialPage: "home" | "store" | "mods" | "updates",
  entries: readonly ShellAppEntry[] = [],
  onOpenApp = vi.fn(),
) =>
  render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome
          entries={entries}
          initialPage={initialPage}
          onOpenApp={onOpenApp}
          onOpenMods={vi.fn()}
        />
      </TooltipProvider>
    </GTProvider>,
  );

it("opens the Store on Discover with its four tabs and no duplicate My Apps button", async () => {
  await using screen = await renderStore("store");
  await expect
    .element(screen.getByRole("heading", { name: "Apps & Mods", level: 1 }))
    .toBeVisible();
  await expect.element(screen.getByText(/Listings do not imply affiliation/)).toBeVisible();
  expect(
    [...screen.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
  ).toEqual(["Discover", "Apps", "Mods", "Installed"]);
  await expect
    .element(screen.getByRole("tab", { name: "Discover" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("button", { name: "My Apps", exact: true }))
    .not.toBeInTheDocument();
});

it("keeps removal of a blocked mod above the Store listings even without a community catalog", async () => {
  source.mockImplementation(async ({ action }) =>
    action === "modRevoked"
      ? { revoked: [{ title: "Bold lines", app: "excalidraw", sha: "a".repeat(64), latest: true }] }
      : { apps: [] },
  );
  try {
    await using screen = await renderStore("store");
    await screen.getByRole("tab", { name: "Mods" }).click();
    const remove = screen.getByRole("button", { name: "Remove mod", exact: true });
    await expect.element(remove).toBeVisible();
    const catalog = screen.container.querySelector('[class~="group/store-mods"]')!;
    expect(
      remove.element().compareDocumentPosition(catalog) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await screen.getByRole("tab", { name: "Installed" }).click();
    await expect.element(remove).toBeVisible();
  } finally {
    source.mockResolvedValue({ apps: [] });
  }
});

it("sends each Discover View all link to its full list", async () => {
  await using screen = await renderStore("store");
  await screen.getByRole("button", { name: "View all mods" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
  await screen.getByRole("tab", { name: "Discover" }).click();
  await screen
    .getByRole("button", { name: /^View all .* apps$/ })
    .first()
    .click();
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Discover" }))
    .toHaveAttribute("aria-selected", "true");
});

it.each([
  ["mods", "Mods"],
  ["updates", "Installed"],
] as const)("opens the legacy %s page on the %s tab", async (page, tab) => {
  await using screen = await renderStore(page);
  await expect
    .element(screen.getByRole("tab", { name: tab }))
    .toHaveAttribute("aria-selected", "true");
});

it("shows progress on the launching My Apps tile through failure, retry and cancellation", async () => {
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  const launch = Promise.withResolvers<never>();
  const retry = Promise.withResolvers<{ version: string }>();
  setWorkspaceInstalled(
    entries.find((entry) => entry.catalogId === "content-2")!,
    true,
  );
  const workspace = Promise.withResolvers<null>();
  const open = vi.fn().mockReturnValueOnce(workspace.promise);
  await acquire(t3App, "get");
  closeEditor(t3App.id);
  try {
    await page.viewport(1100, 700);
    await using screen = await renderStore("home", entries, open);
    const t3 = screen.getByRole("button", { name: "T3 Code", exact: true });
    const docs = screen.getByRole("button", { name: "Agent-Native Docs", exact: true });
    source.mockClear().mockReturnValueOnce(launch.promise).mockReturnValueOnce(retry.promise);
    await t3.click();
    await expect.element(t3).toHaveAttribute("aria-busy", "true");
    await expect.element(t3).toHaveFocus();
    await expect.element(t3.getByRole("status")).toBeVisible();
    await expect.element(docs).toHaveAttribute("aria-busy", "false");
    await expect.element(docs.getByRole("status")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(source).toHaveBeenCalledOnce();
    await act(() => launch.reject(new Error("Startup failed")));
    await expect.element(t3).toHaveAttribute("aria-busy", "false");
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.element(t3.getByRole("status")).toBeVisible();
    expect(source).toHaveBeenLastCalledWith({ action: "open", retryStartup: true });
    await act(() => retry.resolve({ version: "test" }));
    await expect.element(t3.getByRole("status")).not.toBeInTheDocument();
    expect(activeEditor()).toBe("t3");
    await act(() => closeEditor("t3"));
    await docs.click();
    await expect.element(docs).toHaveAttribute("aria-busy", "true");
    await expect.element(docs).toHaveFocus();
    await expect.element(docs.getByRole("status")).toBeVisible();
    await expect.element(t3).toHaveAttribute("aria-busy", "false");
    await userEvent.keyboard("{Enter}");
    expect(open).toHaveBeenCalledOnce();
    await act(() => workspace.resolve(null));
    await expect.element(docs).toHaveAttribute("aria-busy", "false");
    await docs.click();
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    closeEditor("t3");
    await removeEditor(t3App);
  }
});

it("keeps My Apps outside the Store tabs", async () => {
  await using screen = await renderStore("home");
  await expect.element(screen.getByRole("heading", { name: "My Apps", level: 1 })).toBeVisible();
  expect(screen.container.querySelector('[role="tab"]')).toBeNull();
});

it.each([
  [
    "Discover",
    /^PhotoCraft View app/,
    /^Open source Adobe Photoshop alternative/,
    /Mods run in a local copy of the web app/,
  ],
  [
    "Discover",
    /^HyperFrames View app/,
    /^Preview motion graphics/,
    /Rendering and export aren’t available/,
  ],
  ["Apps", /^PdfCraft (?!View app)/, null, /Mods run in a local copy of the web app/],
  ["Apps", /^Squoosh (?!View app)/, null, /Save your file before switching/],
  ["Apps", /^JS Paint (?!View app)/, null, /Mods run in a local copy of the web app/],
  ["Apps", /^FilmCraft (?!View app)/, null, /Mods run in a local copy of the web app/],
  ["Apps", /^SoundCraft (?!View app)/, null, /Mods run in a local copy of the web app/],
  ["Apps", /^EffectCraft (?!View app)/, null, /Mods run in a local copy of the web app/],
] as const)(
  "keeps the %s listing %s free of badges and shows limits on both detail tabs",
  async (tab, name, scope, note) => {
    await using screen = await renderStore("store");
    await screen.getByRole("tab", { name: tab }).click();
    const listing = screen.getByRole("button", { name }).first();
    // Rows carry no capability badge. Each app's limits stay on its page.
    if (scope) await expect.element(listing).toHaveAccessibleDescription(scope);
    else {
      await expect.element(listing).not.toHaveAccessibleDescription();
      expect(listing.element().textContent).not.toMatch(
        /Reviewed mods|Mods in Preview|Local review|Source only|Website only|Preview/,
      );
    }
    await listing.click();
    await expect.element(screen.getByText(note)).toBeVisible();
    await screen.getByRole("tab", { name: "Mods" }).click();
    await expect.element(screen.getByText(note)).toBeVisible();
    await screen.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(listing).toBeVisible();
  },
);

it("keeps app rows stable when the local mod section is slow to load", async () => {
  const initial = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<void>();
  let reads = 0;
  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action !== "catalog") return { apps: [] };
    await (++reads === 1 ? initial : refresh).promise;
    return { mods: [] };
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome initialPage="store" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    const rows = screen.getByText("Creative tools", { exact: true });
    await expect.element(screen.getByRole("button", { name: /Excalidraw View app/ })).toBeVisible();
    await expect.element(screen.getByText("Loading mods…")).toBeVisible();
    await expect.element(rows).toBeVisible();
    await expect.element(screen.getByText("Loading mods…")).toBeVisible();
    const original = rows.element();
    const top = original.getBoundingClientRect().top;
    initial.resolve();
    await expect.element(screen.getByText("Loading mods…")).not.toBeInTheDocument();
    expect(rows.element()).toBe(original);
    expect(original.getBoundingClientRect().top).toBe(top);
    await act(() => {
      window.dispatchEvent(new Event("launcher-mods-changed"));
    });
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(rows.element()).toBe(original);
    refresh.resolve();
    await expect.element(rows).toBeVisible();
  } finally {
    initial.resolve();
    refresh.resolve();
    source.mockResolvedValue({ apps: [] });
  }
});

it("shows an Installed apps load failure and retries before showing an empty list", async () => {
  const initial = Promise.withResolvers<never>();
  const readApps = vi
    .fn()
    .mockReturnValueOnce(initial.promise)
    .mockResolvedValueOnce({ apps: [{ id: "notes", name: "Notes Workspace" }] });
  source.mockImplementation(async ({ action }) =>
    action === "localList" ? readApps() : { apps: [] },
  );
  try {
    await using screen = await renderStore("updates");
    const empty = screen.getByText("Apps you add or create will appear here.");
    await expect.element(screen.getByRole("status", { name: "Loading apps…" })).toBeVisible();
    await expect.element(empty).not.toBeInTheDocument();

    await act(() => initial.reject(new Error("HTTP 503")));
    const banner = screen.getByRole("alert").filter({ hasText: "Could not load local apps." });
    await expect.element(banner).toBeVisible();
    await expect.element(empty).not.toBeInTheDocument();
    await banner.getByRole("button", { name: "Retry" }).click();
    await expect.element(screen.getByRole("heading", { name: "Notes Workspace" })).toBeVisible();
    await expect.element(banner).not.toBeInTheDocument();
    expect(readApps).toHaveBeenCalledTimes(2);
  } finally {
    initial.reject(new Error("Fixture closed"));
    source.mockResolvedValue({ apps: [] });
  }
});

it("shows the reviewed T3 cards before Get without expanding or syncing the catalog", async () => {
  const pending = Promise.withResolvers<void>();
  const items = [
    ["a4122f8d558fa30dbdc1ab822c26e81aaf8f19d029a7fdc7dd5e1943cbdfe5e0", "Inbox"],
    ["52c4b73d3565dcaef85e105329a6a46bc45c6e3c1e2cbfdfc958f9514a2eb168", "Browser Element Picker"],
    ["3dad47ac443b0444f35c45e2302421cedbfd9d9eb905e0ac316e413db911058a", "Simple Sidebar"],
  ].map(([digest, name]) => ({
    id: "t3:" + digest,
    appId: "t3",
    name,
    description: "Long installation instructions",
    installed: false,
    canUndo: false,
    phase: "idle",
  }));
  const requests: string[] = [];
  source.mockImplementation(async ({ action }: { action: string }) => {
    requests.push(action);
    if (action !== "reviewedList") return { apps: [] };
    await pending.promise;
    return { reviewedStatus: { items, busy: false, canRetry: false } };
  });
  const connection = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome initialPage="store" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await act(() => requestStoreDetail("t3"));
    await screen.getByRole("tab", { name: "Mods" }).click();
    await expect.element(screen.getByText("Loading mods…")).toBeVisible();
    await expect.element(screen.getByText("No mods yet.")).not.toBeInTheDocument();
    pending.resolve();
    await expect.element(screen.getByText("You appear to be offline.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Get Inbox" })).toBeVisible();
    expect(screen.container.querySelector("details")?.open).toBe(false);
    expect(
      Array.from(screen.container.querySelectorAll("article[aria-label]"), (el) =>
        el.getAttribute("aria-label"),
      ).slice(0, 3),
    ).toEqual(["Simple Sidebar", "Browser Element Picker", "Inbox"]);
    await expect.element(screen.getByText("Find chats that need a response.")).toBeVisible();
    await expect
      .element(screen.getByText("Long installation instructions"))
      .not.toBeInTheDocument();
    connection.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await expect.element(screen.getByText("You appear to be offline.")).not.toBeInTheDocument();
    expect(requests).not.toContain("sync");
    expect(requests).not.toContain("reviewedInstall");
  } finally {
    pending.resolve();
    connection.mockRestore();
    source.mockResolvedValue({ apps: [] });
  }
});

function mockReviewedStore() {
  const first = "t3:" + sourcePackages["simple-sidebar"].patchId;
  const second = "t3:" + sourcePackages["browser-element-picker"].patchId;
  const photo = "photocraft:" + editorSourceById("photocraft")!.reviewedPatchSha256;
  const phases = new Map<string, string>();
  const commands: [string, string][] = [];
  source.mockImplementation(async ({ action, ids }: { action: string; ids?: string[] }) => {
    if (action === "catalog") {
      const mods = (
        [
          ["simple-sidebar", sidebarPatch],
          ["browser-element-picker", pickerPatch],
        ] as const
      ).map(([slug, patch]) => {
        const { manifest } = sourcePackages[slug];
        return {
          name: manifest.title,
          base: manifest.base,
          patch,
          instructions: manifest.description,
        };
      });
      return { base: mods[0]!.base, mods };
    }
    if (!action.startsWith("reviewed")) return { apps: [] };
    const id = ids?.[0];
    if (id) {
      commands.push([action, id]);
      if (action === "reviewedInstall")
        phases.set(id, phases.get(id) === "failed" ? "installed" : "building");
      if (action === "reviewedCancel") phases.set(id, "cancelled");
      if (action === "reviewedRemove") phases.set(id, "idle");
    }
    const items = (
      [
        [first, "Simple Sidebar"],
        [second, "Browser Element Picker"],
        [photo, "History wipe"],
        ["photocraft:custom", "Existing adjustment"],
        ["pdfcraft:" + editorSourceById("pdfcraft")!.reviewedPatchSha256, "Compare scanned text"],
      ] as const
    ).map(([key, name]) => {
      const phase = phases.get(key) ?? "idle";
      return {
        id: key,
        appId: key.split(":")[0],
        name,
        description: "Optional change",
        ...(key === "photocraft:custom" && { disabledReason: "Adapt to the saved version first." }),
        setupGB: 6,
        installed: phase === "installed",
        phase,
        canUndo: phase === "installed",
        ...(phase === "failed" && { error: "Local build failed" }),
      };
    });
    return {
      reviewedStatus: { items, busy: items.some((i) => i.phase === "building"), canRetry: true },
    };
  });
  return { first, second, photo, phases, commands };
}

it("shows both pending Gets and opens only the most recently selected app", async () => {
  const app = editors.find((editor) => editor.id === "photocraft")!;
  const second = editors.find((editor) => editor.id === "figcraft")!;
  const download = Promise.withResolvers<void>();
  const other = Promise.withResolvers<void>();
  ensure.mockImplementationOnce(async () => {
    await download.promise;
    return {
      url: "t3code://photocraft.artcraft.invalid/",
      version: app.web!.version,
      checkedAt: 1000,
    };
  });
  ensure.mockImplementationOnce(async () => {
    await other.promise;
    return {
      url: "t3code://figcraft.artcraft.invalid/",
      version: second.web!.version,
      checkedAt: 1001,
    };
  });
  const { commands } = mockReviewedStore();
  try {
    await page.viewport(1120, 800);
    await using screen = await renderStore("store");
    await screen.getByRole("searchbox").fill("craft");
    await screen.getByRole("button", { name: "Get PhotoCraft", exact: true }).first().click();
    const notice = screen
      .getByRole("status", { includeHidden: true })
      .filter({ hasText: "Downloading PhotoCraft" })
      .first();
    await expect.element(notice).toBeVisible();
    // No extensions sheet, and nothing in the Store is hidden from the keyboard or screen readers.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(screen.container.closest("[aria-hidden='true']")).toBeNull();
    const getFig = screen.getByRole("button", { name: "Get FigCraft", exact: true }).first();
    await expect.element(getFig).toBeEnabled();
    await getFig.click();
    const spinner = (name: string) =>
      screen.getByRole("progressbar", { name: new RegExp(name) }).first();
    await expect.element(spinner("PhotoCraft")).toBeVisible();
    await expect.element(spinner("FigCraft")).toBeVisible();
    download.resolve();
    await expect
      .element(screen.getByRole("button", { name: "Open PhotoCraft", exact: true }).first())
      .toBeVisible();
    expect(activeEditor()).toBeNull();
    await expect.element(spinner("FigCraft")).toBeVisible();
    other.resolve();
    await vi.waitFor(() => expect(activeEditor()).toBe(second.id));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await expect.element(notice).not.toBeInTheDocument();
    expect(commands).toEqual([]);
  } finally {
    download.resolve();
    other.resolve();
    await removeEditor(second);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it("lists the T3 Code guest but keeps the host out of Discover, Apps and search", async () => {
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await page.viewport(1100, 760);
  const { commands } = mockReviewedStore();
  try {
    await using screen = await renderStore("store", entries);
    const host = screen.getByRole("button", { name: /^(Get|Open|Install) Agent[ -]Native$/ });
    const get = screen.getByRole("button", { name: "Get T3 Code", exact: true });
    const search = screen.getByRole("searchbox");
    const listing = screen.getByRole("button", { name: /^T3 Code / });
    for (const tab of ["Discover", "Apps"]) {
      await screen.getByRole("tab", { name: tab }).click();
      await expect.element(listing.first()).toBeVisible();
      expect(host.query()).toBeNull();
      for (const query of ["t3", "t3 cod", "T3 Code"]) {
        await search.fill(query);
        await expect.element(get).toBeVisible();
        const viewMods = screen.getByRole("button", { name: "View mods" });
        if (tab === "Apps") {
          await expect.element(viewMods).toBeVisible();
        } else {
          await expect
            .element(screen.getByRole("button", { name: "Get Simple Sidebar" }))
            .toBeVisible();
          await expect.element(viewMods).not.toBeInTheDocument();
          await expect
            .element(screen.getByRole("button", { name: "Get Browser Element Picker" }))
            .toBeVisible();
        }
      }
      await search.fill("Agent Native");
      expect(host.query()).toBeNull();
      await search.fill("");
    }
    await listing.first().click();
    await expect.element(screen.getByRole("heading", { name: "T3 Code" })).toBeVisible();
    await expect.element(get).toBeEnabled();
    await screen.getByRole("tab", { name: "Mods" }).click();
    await expect.element(screen.getByRole("button", { name: "Get Simple Sidebar" })).toBeVisible();
    expect(commands).toEqual([]);
  } finally {
    source.mockResolvedValue({ apps: [] });
  }
});

it("scopes reviewed mods and their previews to the selected Store app", async () => {
  const { commands } = mockReviewedStore();
  try {
    await page.viewport(1120, 800);
    await using screen = await renderStore("store");
    const button = (name: string | RegExp) => screen.getByRole("button", { name, exact: true });
    const tab = screen.getByRole("tab", { name: "Mods" });
    await act(() => requestStoreDetail("t3"));
    await screen.getByRole("tab", { name: "Overview" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tab).toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText(/6 GB/)).not.toBeInTheDocument();
    await expect.element(button("Get Simple Sidebar")).toBeVisible();
    await button("Back").click();
    await button(/PhotoCraft View app/).click();
    await tab.click();
    await expect
      .element(screen.getByText("Layer comments", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(button("Agent mentions for PhotoCraft")).toBeVisible();
    await expect.element(button("Get Existing adjustment")).toBeDisabled();
    await expect.element(screen.getByText("Adapt to the saved version first.")).toBeVisible();
    await expect.element(button("Enlarge Existing adjustment")).not.toBeInTheDocument();
    await button("History wipe").click();
    await button(/^Enlarge History wipe/)
      .first()
      .click();
    const image = page.getByRole("dialog").getByRole("img");
    await expect.element(image).toBeVisible();
    expect(image.element().getAttribute("src")).toContain(
      "photocraft-history/assets/preview-1.webp",
    );
    await userEvent.keyboard("{Escape}");
    await button("Back to mods").click();
    await button("Back").click();
    await act(() => requestStoreDetail("pdfcraft"));
    await tab.click();
    await expect.element(button("Get Compare scanned text")).toBeVisible();
    await expect.element(button("Get History wipe")).not.toBeInTheDocument();
    expect(commands).toEqual([]);
  } finally {
    source.mockResolvedValue({ apps: [] });
  }
});

it("queues Gets from uninstalled Store entries and restores progress on return", async () => {
  const { first, second, photo, phases, commands } = mockReviewedStore();
  try {
    await page.viewport(1120, 800);
    await using screen = await renderStore("store");
    const button = (name: string | RegExp) => screen.getByRole("button", { name, exact: true });
    const tab = screen.getByRole("tab", { name: "Mods" });
    const search = screen.getByRole("searchbox");
    await search.fill("t3 cod");
    expect(commands).toEqual([]);
    await button("Get Simple Sidebar").click();
    await button("Get Browser Element Picker").click();
    await expect.element(button("Cancel Browser Element Picker")).toBeVisible();
    await search.fill("");
    await button(/PhotoCraft View app/).click();
    await tab.click();
    await button("History wipe").click();
    await button("Get History wipe").click();
    await button("Back to mods").click();
    await vi.waitFor(() =>
      expect(commands).toEqual([
        ["reviewedInstall", first],
        ["reviewedInstall", photo],
      ]),
    );
    await button("Cancel History wipe").click();
    await button("Back").click();
    await act(() => requestStoreDetail("t3"));
    await tab.click();
    await button("Cancel Browser Element Picker").click();
    await expect.element(button("Get Browser Element Picker")).toBeEnabled();
    expect(commands.some(([, id]) => id === second)).toBe(false);
    phases.set(first, "failed");
    await act(() => {
      window.dispatchEvent(new Event("launcher-mods-changed"));
    });
    const sidebar = screen.getByRole("article", { name: "Simple Sidebar" });
    await expect
      .element(sidebar.getByText("Couldn’t verify the installation. Try again."))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Local build failed");
    await button("Get Simple Sidebar").click();
    await expect
      .element(sidebar.getByRole("button", { name: "Manage Simple Sidebar" }))
      .toBeVisible();
    expect(commands.slice(2)).toEqual([
      ["reviewedCancel", photo],
      ["reviewedInstall", first],
    ]);
  } finally {
    source.mockResolvedValue({ apps: [] });
    await removeEditor(t3App);
    await removeEditor(editors.find((entry) => entry.id === "photocraft")!);
  }
});

it("keeps an installed mod manageable except during a sibling install", async () => {
  const { first, second, phases, commands } = mockReviewedStore();
  phases.set(first, "installed");
  try {
    await page.viewport(1120, 800);
    requestStoreDetail("t3");
    await using screen = await renderStore("store");
    await expect.element(screen.getByRole("heading", { name: "T3 Code" })).toBeVisible();
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    const tab = screen.getByRole("tab", { name: "Mods" });
    await tab.click();
    const sidebar = screen.getByRole("article", { name: "Simple Sidebar" });
    // A mod receipt alone cannot authorize opening a missing parent.
    await expect.element(button("Get T3 Code")).toBeEnabled();
    await expect.element(button("Open T3 Code")).not.toBeInTheDocument();
    await act(() => rememberNativeInstall(t3App.id, "1"));
    await expect.element(button("Open T3 Code")).toBeVisible();
    await expect.element(button("Get T3 Code")).not.toBeInTheDocument();
    await button("Back").click();
    await screen.getByRole("searchbox").fill("t3");
    await expect.element(button("Open T3 Code")).toBeVisible();
    await act(() => requestStoreDetail("t3"));
    await tab.click();
    await button("Get Browser Element Picker").click();
    await vi.waitFor(() => expect(phases.get(second)).toBe("building"));
    await expect
      .element(sidebar.getByRole("button", { name: "Manage Simple Sidebar" }))
      .toBeVisible();
    await expect.element(button("Manage Simple Sidebar")).toBeDisabled();
    await button("Cancel Browser Element Picker").click();
    await expect.element(button("Undo")).not.toBeInTheDocument();
    await button("Manage Simple Sidebar").click();
    await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
    await expect.element(button("Get Simple Sidebar")).toBeVisible();
    expect(commands).toEqual([
      ["reviewedInstall", second],
      ["reviewedCancel", second],
      ["reviewedRemove", first],
    ]);
  } finally {
    source.mockResolvedValue({ apps: [] });
    await removeEditor(t3App);
  }
});

it("only counts stars for apps with a repository", () => {
  for (const app of editors) {
    // Projects hosted elsewhere have no GitHub stars to show.
    if (repo(app).startsWith("https://")) expect(starCount(app), app.name).toBeUndefined();
    else expect(starCount(app), app.name).toBeGreaterThanOrEqual(0);
    expect(app.summary.trim(), app.name).not.toBe("");
    expect(app.summary, app.name).not.toBe(app.category);
  }
  expect(starCount()).toBeUndefined();
});

it("keeps first-party apps searchable and out of category highlights", async () => {
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await using screen = await renderStore("store", entries);
  const featured = () => [...screen.container.querySelectorAll("article [data-art]")].slice(0, 2);
  const featuredIds = () => featured().map((card) => card.getAttribute("data-art")!);
  await vi.waitFor(() => expect(featuredIds().map(appTier)).toEqual([1, 1]));
  const opening = featuredIds();
  expect(new Set(opening).size).toBe(2);
  await Promise.all(featured().map((card) => card.querySelector("img")!.decode()));
  expect(screen.getByRole("button", { name: "View all Communication apps" }).query()).toBeNull();
  await screen.getByRole("tab", { name: "Apps" }).click();
  await screen.getByRole("searchbox").fill("Gmail");
  const mail = screen.getByRole("button", { name: /^Agent-Native Mail / });
  await expect.element(mail).toBeVisible();
  expect(mail.element().textContent).not.toContain("GitHub stars");
  await mail.click();
  await expect
    .element(screen.getByRole("heading", { name: "About Agent-Native Mail" }))
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Framework on GitHub" })).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(mail).toBeVisible();
  await screen.getByRole("searchbox").fill("");
  const creative = featuredIds();
  expect(new Set(creative).size).toBe(2);
  for (const id of creative) {
    expect(appTier(id)).toBeLessThanOrEqual(2);
    expect(opening).not.toContain(id);
  }
  for (const id of ["mail-2", "calendar-2", "design", "clips"]) {
    expect(screen.container.querySelector(`[data-art="${id}"]`)).toBeNull();
  }
  await expect
    .element(screen.getByRole("button", { name: "Get Agent-Native Calendar" }))
    .toBeVisible();
  for (const name of [
    "Productivity",
    "Communication",
    "Developer tools",
    "Creative tools",
    "Data and diagrams",
    "Audio and video",
  ]) {
    await expect.element(screen.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  for (const id of ["stackedit", "opencode"]) {
    const app = editors.find((entry) => entry.id === id)!;
    const row = screen.getByRole("button", {
      name: new RegExp("^" + app.name + " .*GitHub stars"),
    });
    await expect.element(row.getByText(app.summary, { exact: true })).toBeVisible();
  }
  const allApps = screen.getByRole("heading", { name: "All apps", exact: true });
  for (const sort of ["Name", "GitHub stars"]) {
    await screen.getByRole("combobox", { name: "Sort by" }).click();
    await page.getByRole("option", { name: sort, exact: true }).click();
    await expect.element(allApps).toBeVisible();
    const section = allApps.element().closest("section")!;
    if (sort === "GitHub stars") {
      const rows = [...section.querySelectorAll("button.group")];
      const unranked = rows.filter((row) => !row.textContent?.includes("GitHub stars"));
      expect(rows.slice(-unranked.length)).toEqual(unranked);
      const names = unranked.map((row) => row.querySelector(".font-semibold")!.textContent);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    }
    for (const name of ["Agent-Native Calendar", "Agent-Native Mail", "AppFlowy"]) {
      const row = screen.getByRole("button", { name: new RegExp("^" + name + " (?!View app)") });
      expect(row.element().textContent?.includes("GitHub stars")).toBe(name === "AppFlowy");
      expect(section.contains(row.element())).toBe(true);
    }
  }
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Import mod", exact: true }))
    .toBeEnabled();
});

it("ranks newly listed tools without surfacing excluded workspace apps", async () => {
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await using screen = await renderStore("store", entries);
  const search = screen.getByRole("searchbox");
  for (const [query, name] of [
    ["vscode", "VS Code (OSS)"],
    ["terminal emulator", "Ghostty"],
    ["folder sync", "Syncthing"],
    ["make slides", "DeckCraft"],
  ] as const) {
    await search.fill(query);
    await expect
      .element(screen.getByRole("button", { name: /^Get / }).first())
      .toHaveAccessibleName("Get " + name);
  }
  await search.fill("Agent-Native Forms");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
});

it("searches eligible apps by intent and clears a carried query on the Mods tab", async () => {
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await using screen = await renderStore("store", entries);
  const search = screen.getByRole("searchbox");
  for (const [query, name] of [
    ["fotoshop", "PhotoCraft"],
    ["figma", "FigCraft"],
    ["compress png", "Squoosh"],
    ["excalidrw", "Excalidraw"],
  ] as const) {
    await search.fill(query);
    await expect
      .element(screen.getByRole("button", { name: /^Get / }).first())
      .toHaveAccessibleName("Get " + name);
  }
  await search.fill("unknownzzzz");
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("No mods found matching your search")).toBeVisible();
  await screen.getByRole("button", { name: "Clear search" }).click();
  await expect.element(search).toHaveValue("");
  await search.fill("important mail");
  await expect.element(screen.getByText("Priority Inbox", { exact: true }).first()).toBeVisible();
});

it("shows the connected service and Design pitch in narrow workspace search results", async () => {
  await page.viewport(414, 800);
  const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  await using screen = await renderStore("store", entries);
  for (const [query, app] of [
    ["Gmail", "Mail"],
    ["Google Calendar", "Calendar"],
    ["infinite canvas", "Design"],
  ] as const) {
    await screen.getByRole("searchbox").fill(query);
    const row = screen.getByRole("button", {
      name: new RegExp("^Agent-Native " + app + " .*" + query),
    });
    await expect.element(row).toBeVisible();
    const subtitle = row.getByText(new RegExp(query)).element();
    expect(subtitle.scrollWidth).toBeLessThanOrEqual(subtitle.clientWidth);
    expect(subtitle.scrollHeight).toBeLessThanOrEqual(subtitle.clientHeight);
  }
  for (const name of ["Notion", "Agent-Native Merge"]) {
    await screen.getByRole("searchbox").fill(name);
    await expect
      .element(screen.getByRole("button", { name: /^(Agent-Native Docs|Agent-Native Merge) / }))
      .not.toBeInTheDocument();
  }
});

it("keeps a connected Mail namesake out of first-party promotions", async () => {
  const mail = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (app) => app.catalogId === "mail-2",
  )!;
  await using screen = await renderStore("store", [
    { ...mail, workspaceName: "Studio", url: "https://example.org/mail-2" },
  ]);
  await expect
    .element(screen.getByRole("button", { name: "Mail View app" }))
    .not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Apps" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Mail Studio Inbox and replies" }))
    .toBeVisible();
  await expect.element(screen.getByText("Framework")).not.toBeInTheDocument();
});

it("lists Super Productivity with Get, its mod limits and both remaining mod cards", async () => {
  const app = editors.find((entry) => entry.id === "super-productivity")!;
  const reviewedItems = [
    {
      id: "super-productivity:" + editorSourceById("super-productivity")!.reviewedPatchSha256,
      appId: "super-productivity",
      name: "Super Productivity",
      description: "",
      installed: false,
      canUndo: false,
      phase: "idle",
    },
    {
      id: "super-productivity:be49910c972835484cdd267d7e6f100f1db703dc17d3d4de154dd704587303d4",
      appId: "super-productivity",
      name: "Reschedule overdue tasks",
      description: "Move missed plans together without changing deadlines.",
      installed: false,
      canUndo: false,
      phase: "idle",
    },
  ];
  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action === "reviewedList") {
      return { reviewedStatus: { items: reviewedItems, busy: false, canRetry: false } };
    }
    if (action === "editorInstall") {
      return {
        activeVersion: "20.3.2",
        editionUrl: "t3code://super-productivity.artcraft.invalid/",
      };
    }
    if (action === "editorStatus") {
      return {
        prepared: true,
        version: "20.3.2",
        saved: false,
        editionUrl: "t3code://super-productivity.artcraft.invalid/",
      };
    }
    return { apps: [] };
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("tab", { name: "Apps" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Get Super Productivity", exact: true }))
      .toBeVisible();
    await screen
      .getByRole("button", { name: new RegExp("^" + app.name + " ") })
      .first()
      .click();
    await expect
      .element(screen.getByRole("heading", { name: "About Super Productivity" }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/^Mods run in a local copy of the web app/))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Reviewed mods");
    await expect.element(screen.getByText("Built on this device", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Source only");
    await screen.getByRole("tab", { name: "Mods" }).click();
    const suggestions = ["Today three", "Reschedule overdue tasks"];
    for (const modName of suggestions) {
      await screen.getByRole("button", { name: modName, exact: true }).click();
      await expect
        .element(screen.getByRole("heading", { name: modName, exact: true }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: new RegExp("^Enlarge " + modName) }).first())
        .toBeVisible();
      await screen.getByRole("button", { name: "Back to mods" }).click();
    }

    source.mockClear();
    await screen.getByRole("button", { name: "Get Super Productivity", exact: true }).click();
    await vi.waitFor(() => expect(activeEditor()).toBe("super-productivity"));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "reviewedInstall" }));
    expect(source).toHaveBeenCalledWith({
      action: "editorInstall",
      requestId: expect.any(String),
      id: "super-productivity",
      authorized: true,
    });
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

async function installFigCraft(keepOpen = false) {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  await acquire(app, "get");
  if (!keepOpen) closeEditor(app.id);
  return app;
}

const installedIds = () =>
  Object.keys(JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed);

it("uninstalls an app from its My Apps right-click menu and keeps cancel harmless", async () => {
  const app = await installFigCraft();
  try {
    await page.viewport(1100, 700);
    await using screen = await renderStore("home");
    const tile = screen.getByRole("button", { name: "FigCraft", exact: true });
    await tile.click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
    confirmRemoval.mockResolvedValueOnce(false);
    await page.getByRole("menuitem", { name: "Uninstall..." }).click();
    expect(confirmRemoval).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Uninstall FigCraft\?\n.+local files/),
      expect.objectContaining({ variant: "destructive" }),
    );
    expect(remove).not.toHaveBeenCalled();
    expect(installedIds()).toContain(app.id);
    await tile.click({ button: "right" });
    confirmRemoval.mockResolvedValueOnce(true);
    await page.getByRole("menuitem", { name: "Uninstall..." }).click();
    await expect.element(tile).not.toBeInTheDocument();
    expect(remove).toHaveBeenCalledWith(app.id);
    expect(installedIds()).not.toContain(app.id);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("shares an app from its My Apps right-click menu instead of a header button", async () => {
  const app = await installFigCraft();
  try {
    await page.viewport(1100, 700);
    await using screen = await renderStore("home");
    await expect
      .element(screen.getByRole("button", { name: "Share", exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "FigCraft", exact: true }).click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Publish app" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("opens the app menu with a right click and closes the running editor on uninstall", async () => {
  const app = await installFigCraft(true);
  try {
    await page.viewport(1100, 700);
    await using screen = await renderStore("home");
    expect(activeEditor()).toBe(app.id);
    await screen.getByRole("button", { name: "FigCraft", exact: true }).click({ button: "right" });
    confirmRemoval.mockResolvedValueOnce(true);
    await page.getByRole("menuitem", { name: "Uninstall..." }).click();
    await expect
      .element(screen.getByRole("button", { name: "FigCraft", exact: true }))
      .not.toBeInTheDocument();
    expect(activeEditor()).toBeNull();
    expect(installedIds()).not.toContain(app.id);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("offers JS Paint as a local static edition Get that needs no AI connection or GitHub import", async () => {
  const app = editors.find((editor) => editor.id === "jspaint")!;
  source.mockImplementation(async ({ action }) =>
    action === "editorInstall"
      ? { editionUrl: "t3code://jspaint.artcraft.invalid/", activeVersion: "1.1.0" }
      : { apps: [] },
  );
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("tab", { name: "Apps" }).click();
    const get = screen.getByRole("button", { name: "Get JS Paint", exact: true }).first();
    await expect.element(get).toBeVisible();
    await expect.element(screen.getByText(/Connect ChatGPT or Claude/)).not.toBeInTheDocument();
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(source).toHaveBeenCalledWith({
      action: "editorInstall",
      id: app.id,
      authorized: true,
      requestId: expect.any(String),
    });
  } finally {
    source.mockResolvedValue({ apps: [] });
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("manages an installed mod in the Store and returns to the same search", async () => {
  const navigate = vi.fn();
  const item = {
    id: "excalidraw:fixture",
    appId: "excalidraw",
    name: "Board layout",
    description: "Keep the board layout",
    installed: true,
    canUndo: false,
    phase: "installed",
  };
  source.mockImplementation(async ({ action }) =>
    action === "reviewedList"
      ? {
          reviewedStatus: {
            busy: false,
            canRetry: false,
            items: [
              item,
              {
                ...item,
                id: "excalidraw:two",
                name: "Clear presentation mode",
                updateAvailable: true,
              },
              {
                ...item,
                id: "excalidraw:three",
                name: "Alignment guides",
                phase: "failed",
                operation: "update",
                error: "Check your connection and try again.",
              },
            ],
          },
        }
      : { apps: [] },
  );
  try {
    await page.viewport(1024, 700);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome initialPage="mods" entries={[]} onOpenApp={vi.fn()} onOpenMods={navigate} />
        </TooltipProvider>
      </GTProvider>,
    );
    const search = screen.getByRole("searchbox");
    await search.fill("Board");
    await screen.getByRole("button", { name: "Manage installed mods" }).click();
    await expect.element(screen.getByRole("button", { name: "Manage Board layout" })).toBeVisible();
    expect(navigate).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Manage Clear presentation mode" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Update", exact: true })).toBeEnabled();
    await expect
      .element(page.getByRole("menuitem", { name: "Uninstall mod", exact: true }))
      .toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("tab", { name: "Mods", exact: true }).click();
    await expect.element(search).toHaveValue("Board");
    await screen.unmount();
    await using installed = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <ModsPage />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect
      .element(installed.getByRole("button", { name: "Manage Board layout" }))
      .toBeEnabled();
    await page.viewport(390, 800);
    const retry = installed.getByRole("button", { name: "Manage Alignment guides" });
    await expect.element(retry).toBeEnabled();
    expect(retry.element().getBoundingClientRect().right).toBeLessThanOrEqual(390);
    await retry.click();
    await expect.element(page.getByRole("menuitem", { name: "Retry", exact: true })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
  } finally {
    source.mockResolvedValue({ apps: [] });
  }
});

it("delivers a palette Get once to the matching Store row and never runs a search link", async () => {
  const { requestStoreGet } = await import("./storeGet");
  const app = editors.find((entry) => entry.id === "figcraft")!;
  const before = ensure.mock.calls.length;
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  try {
    requestStoreDetail({ tab: "apps", query: "FigCraft", filter: null });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Get FigCraft" }).first())
      .toBeVisible();
    expect(ensure.mock.calls.length).toBe(before);
    await act(() => requestStoreGet("apps", "FigCraft", app.id));
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(ensure.mock.calls.length).toBe(before + 1);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});
