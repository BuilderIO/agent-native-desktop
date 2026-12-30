import "../../../test/storeAgent";
import "~/index.css";
import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { readStoreLink } from "@t3tools/shared/storeLink";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { page } from "vite-plus/test/browser";
import { storeStarterMods } from "../mods/modState";
import { editorRecommendations } from "./EditorRecommendations";
import { sidebarListing } from "./SidebarModCard";
import { rankListingMods } from "./storeCatalogSearch";
import { appLink, modLink } from "./storeLinks";
import { LocalWebDetailMods } from "./LocalWebMods";
import { EditorModStore } from "./EditorModStore";
import { startAppInstall } from "./installChat";
import { NativePaneAction } from "./NativeReloadBar";
import { LauncherHome } from "./LauncherHome";
import {
  acquire,
  activeEditor,
  canGet,
  closeEditor,
  editors,
  liveTab,
  removeEditor,
  requestStoreDetail,
} from "./library";

const { source } = vi.hoisted(() => {
  const source = vi.fn().mockResolvedValue({ apps: [] });
  vi.stubGlobal("launcherPackages", {
    ensure: vi.fn(),
    remove: vi.fn(),
    source,
    t3Supported: true,
    macToolsSupported: true,
  });
  return { source };
});
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.unstubAllGlobals();

const confirmDownload = vi.hoisted(() => vi.fn());
vi.mock("~/confirmDialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/confirmDialog")>()),
  requestConfirmDialog: confirmDownload,
}));

const renderStore = () =>
  render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );

it("shows earlier Handy files and refreshes the permission hint when returning to the Store", async () => {
  let running = false;
  let blocked = false;
  const app = editors.find((entry) => entry.id === "handy")!;
  source.mockReset().mockImplementation(async ({ id }) =>
    id === app.id
      ? {
          nativeExternal: {
            id,
            installed: true,
            supported: true,
            verified: true,
            source: "managed",
            version: "0.10.3",
            running,
            handyNeedsAccessibility: blocked,
            earlierLibrary: true,
            mods: [],
            enabledMods: [],
          },
        }
      : { apps: [] },
  );
  try {
    await acquire(app, { action: "get", direct: true, current: () => true, reportIssue: vi.fn() });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <EditorModStore tab={liveTab(app.id)!} />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect.element(screen.getByText(/Older Handy files stay/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open Handy", exact: true }))
      .toBeEnabled();
    const hint = screen.getByText(/If you already allowed Accessibility/);
    await expect.element(hint).not.toBeInTheDocument();
    running = true;
    blocked = true;
    window.dispatchEvent(new Event("focus"));
    await expect.element(hint).toBeVisible();
    blocked = false;
    window.dispatchEvent(new Event("focus"));
    await expect.element(hint).not.toBeInTheDocument();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockReset().mockResolvedValue({ apps: [] });
  }
});

it("shows where earlier OpenWhispr files remain after a rollback", async () => {
  const app = editors.find((entry) => entry.id === "openwhispr")!;
  source.mockReset().mockImplementation(async ({ id }) =>
    id === app.id
      ? {
          nativeExternal: {
            id,
            installed: true,
            supported: true,
            verified: true,
            source: "managed",
            version: "1.12.8",
            running: false,
            earlierLibrary: true,
            mods: [],
            enabledMods: [],
          },
        }
      : { apps: [] },
  );
  try {
    await acquire(app, { action: "get", direct: true, current: () => true, reportIssue: vi.fn() });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <EditorModStore tab={liveTab(app.id)!} />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect.element(screen.getByText(/Older OpenWhispr files stay/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open OpenWhispr", exact: true }))
      .toBeEnabled();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockReset().mockResolvedValue({ apps: [] });
  }
});

it("shows Copy recording above the mods immediately after a direct Meetily Get and after Open", async () => {
  const app = editors.find((entry) => entry.id === "meetily")!;
  let running = false;
  confirmDownload.mockReset().mockResolvedValueOnce(true);
  source.mockReset().mockImplementation(async ({ action, id }) => {
    if (id !== app.id) return { apps: [] };
    if (action === "meetilyCopyRecording") return { cancelled: true };
    if (action === "nativeExternalLaunch") running = true;
    return {
      nativeExternal: {
        id,
        installed: true,
        supported: true,
        verified: true,
        source: "managed",
        version: "0.5.1",
        pinnedVersion: "0.5.1",
        running,
        enabledMods: [],
        mods: [{ id: "sample", name: "Sample", summary: "Sample mod", enabled: false }],
      },
    };
  });
  try {
    await acquire(app, { action: "get", direct: true, current: () => true, reportIssue: vi.fn() });
    expect(confirmDownload).toHaveBeenCalledOnce();
    expect(running).toBe(false);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <EditorModStore tab={liveTab(app.id)!} />
        </TooltipProvider>
      </GTProvider>,
    );
    const copy = screen.getByRole("button", { name: "Copy recording to Meetily", exact: true });
    const mods = screen.getByRole("heading", { name: "Let’s add some mods" });
    await expect.element(copy).toBeVisible();
    await expect
      .element(screen.getByText(/Meetily can’t read recordings from Downloads/))
      .toBeVisible();
    await expect.element(mods).toBeVisible();
    expect(copy.element().getBoundingClientRect().bottom).toBeLessThan(
      mods.element().getBoundingClientRect().top,
    );
    await screen.getByRole("button", { name: "Open Meetily Community" }).click();
    await vi.waitFor(() => expect(running).toBe(true));
    await expect.element(copy).toBeEnabled();
    await copy.click();
    expect(source).toHaveBeenCalledWith({ action: "meetilyCopyRecording", id: app.id });
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockReset().mockResolvedValue({ apps: [] });
  }
});

it.each(["hex", "meetily"])(
  "shows the installed %s pane while the agent finishes its Get turn",
  async (id) => {
    const app = editors.find((entry) => entry.id === id)!;
    const current = () => true;
    const install = startAppInstall(id, current);
    const tool = Promise.withResolvers<boolean>();
    const turn = Promise.withResolvers<void>();
    const run = install.run;
    install.run = async (resume, verified) => {
      const claimed = await run(resume, verified);
      tool.resolve(claimed && verified?.() === true);
      await turn.promise;
      return claimed;
    };
    confirmDownload.mockReset().mockResolvedValueOnce(true);
    source.mockReset().mockImplementation(async ({ id: target }) =>
      target === id
        ? {
            nativeExternal: {
              id,
              installed: true,
              supported: true,
              verified: true,
              source: "managed",
              running: true,
              version: id === "hex" ? "3.9.1" : "0.5.1",
              mods: [],
              enabledMods: [],
            },
          }
        : { apps: [] },
    );
    const get = acquire(app, { current, install });
    try {
      expect(await tool.promise).toBe(true);
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <EditorModStore tab={liveTab(id)!} />
          </TooltipProvider>
        </GTProvider>,
      );
      await expect
        .element(screen.getByRole("button", { name: "Show " + app.name, exact: true }))
        .toBeEnabled();
      expect(screen.getByText(/is open in a separate window/).query()).toBeNull();
      expect(screen.getByRole("button", { name: "Cancel", exact: true }).query()).toBeNull();
      const copy = screen.getByRole("button", { name: "Copy recording to Meetily" });
      if (id === "meetily") await expect.element(copy).toBeVisible();
      else expect(copy.query()).toBeNull();
      expect(install.signal.aborted).toBe(false);
    } finally {
      turn.resolve();
      await get;
      closeEditor(id);
      await removeEditor(app);
      source.mockReset().mockResolvedValue({ apps: [] });
    }
  },
);

it("cancels a repair from Meetily’s pane without interrupting a concurrent Hex Get", async () => {
  const app = editors.find((entry) => entry.id === "meetily")!;
  const hex = editors.find((entry) => entry.id === "hex")!;
  const install = startAppInstall(hex.id, () => true);
  const download = Promise.withResolvers<void>();
  const transfer = Promise.withResolvers<{ setupIssue: string }>();
  confirmDownload.mockReset().mockResolvedValueOnce(true);
  source.mockReset().mockImplementation(async ({ action, id }) => {
    if (id === hex.id) {
      if (action === "nativeExternalInstall") await download.promise;
      return { nativeExternal: { id, installed: true, version: "3.9.1" } };
    }
    if (action === "nativeExternalLaunch") return { meetilyRepairRequired: true };
    if (action === "nativeExternalInstall") return transfer.promise;
    if (action === "cancelOpen") transfer.resolve({ setupIssue: "cancelled" });
    return {};
  });
  const get = acquire(hex, { current: () => true, install });
  try {
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({ action: "nativeExternalInstall", id: hex.id }),
    );
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <NativePaneAction app={app} preparing={false} restoring={false} state={null} />
        </TooltipProvider>
      </GTProvider>,
    );
    const open = screen.getByRole("button", { name: "Open Meetily Community" });
    await open.click();
    await expect.element(screen.getByText("Downloading Meetily Community…")).toBeVisible();
    expect(open.query()).toBeNull();
    const repair = source.mock.calls.find(([req]) => req.repairOnly)?.[0];
    expect(repair).toMatchObject({ id: app.id, repairOnly: true, requestId: expect.any(String) });
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(open).toBeEnabled();
    expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId: repair.requestId });
    expect(source.mock.calls.filter(([req]) => req.action === "nativeExternalLaunch")).toHaveLength(
      1,
    );
    expect(install.signal.aborted).toBe(false);
    expect(await acquire(hex, "open")).toBe("busy");
    download.resolve();
    expect(await get).toBeUndefined();
  } finally {
    transfer.resolve({ setupIssue: "cancelled" });
    download.resolve();
    await get;
    closeEditor(hex.id);
    await removeEditor(hex);
    source.mockReset().mockResolvedValue({ apps: [] });
  }
});

it("finds VS Code (OSS) via VS Code aliases and installs it from Store search", async () => {
  source.mockImplementation(async (request: { action: string; id?: string }) =>
    request.action === "open" && request.id === "code-server"
      ? { version: "4.150.0" }
      : { apps: [] },
  );
  const app = editors.find((entry) => entry.id === "code-server")!;
  try {
    await using screen = await renderStore();
    const search = screen.getByRole("searchbox", { name: "Search" });
    for (const alias of ["VS Code", "vscode", "VS Code OSS", "Visual Studio Code", "Code OSS"]) {
      await search.fill(alias);
      await expect
        .element(screen.getByRole("button", { name: "Get VS Code (OSS)", exact: true }).first())
        .toBeVisible();
    }
    await screen.getByRole("button", { name: "Get VS Code (OSS)", exact: true }).first().click();
    await vi.waitFor(() => expect(activeEditor()).toBe("code-server"));
    expect(source).toHaveBeenCalledWith({ action: "open", id: "code-server" });
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it.each([
  ["drawdb", "copy-join", "Copy join", "find-unindexed-keys", "Find unindexed keys"],
  ["stackedit", "paste-table", "Paste table", "check-anchors", "Check anchors"],
  ["mermaid", "rename-node", "Preview rename", "number-edges", "Number edges"],
  ["memos", "carry-unfinished", "Carry unfinished", "split-headings", "Split headings"],
  ["comfyui", "trace-inputs", "Trace inputs", "compare-workflows", "Compare workflows"],
  ["open-webui", "compare-answers", "Compare answers", "collect-code", "Collect code"],
  ["code-server", "modern-workbench", "Modern Workbench", "vertical-tabs", "Vertical Tabs"],
  ["syncthing", "sync-help", "Copy a sync report", "test-ignores", "Test ignores"],
  ["code-server", "route-comments", "Route comments", "ask-selection", "Ask about selected code"],
  [
    "openclaw",
    "prompt-preflight",
    "Check before sending",
    "session-brief-export",
    "Copy a handoff",
  ],
  ["svgedit", "select-matching-paint", "Select matching paint", "merge-shades", "Merge shades"],
  ["graphviz", "trace-branch", "Trace branch", "shortest-route", "Shortest route"],
  ["jsoncrack", "create-patch", "Create patch", "find-outliers", "Find outliers"],
] as const)(
  "lets %s add and remove one mod without changing the other",
  async (appId, first, firstName, second, secondName) => {
    const mods = [first, second].map((id) => ({
      id,
      name: id,
      description: id,
      enabled: id === first,
    }));
    source.mockImplementation(
      async (request: { action: string; id?: string; modId?: string; enabled?: boolean }) => {
        if (request.id !== appId) return { apps: [] };
        if (request.action === "open") return { version: "1" };
        if (request.action === "localWebSetMod") {
          const mod = mods.find((entry) => entry.id === request.modId)!;
          mod.enabled = !!request.enabled;
        }
        return { localWebMods: mods.map((mod) => ({ ...mod })) };
      },
    );
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <LocalWebDetailMods appId={appId} />
          </TooltipProvider>
        </GTProvider>,
      );
      const button = (name: string) => screen.getByRole("button", { name, exact: true });
      const appName = editors.find((app) => app.id === appId)!.name;
      await expect.element(button(`Get ${secondName}`)).toBeVisible();
      expect(screen.container.textContent).not.toContain(`Installs ${appName} first`);
      await button(`Get ${secondName}`).click();
      await button(`Manage ${secondName}`).click();
      await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
      await expect.element(button(`Get ${secondName}`)).toBeVisible();
      await expect.element(button(`Manage ${firstName}`)).toBeVisible();
      expect(mods.map((mod) => mod.enabled)).toEqual([true, false]);
      if (appId === "drawdb") {
        expect(source).not.toHaveBeenCalledWith({ action: "close", id: appId });
      }
    } finally {
      await removeEditor(editors.find((app) => app.id === appId)!);
      source.mockResolvedValue({ apps: [] });
    }
  },
);

it.each([
  { id: "drawio", name: "draw.io Desktop", kind: "native", version: "32.8.8" },
  { id: "zed", name: "Zed", kind: "native", version: "1.33.0" },
  { id: "ghostty", name: "Ghostty", kind: "native", version: "1.4.0" },
  { id: "openwhispr", name: "OpenWhispr", kind: "native", version: "1.12.8" },
  { id: "meetily", name: "Meetily Community", kind: "native", version: "0.5.1" },
  { id: "hex", name: "Hex", kind: "native", version: "3.9.1" },
  { id: "handy", name: "Handy", kind: "native", version: "0.10.3" },
  { id: "univer", name: "Univer Sheets", kind: "localBuild", version: "1.6.3" },
  { id: "drawdb", name: "drawDB", kind: "localWeb", version: "8eb1a425b59b" },
  { id: "stackedit", name: "StackEdit", kind: "localWeb", version: "f4f33d3882d2" },
  { id: "mermaid", name: "Mermaid Live Editor", kind: "localWeb", version: "aa3dd4f7d1c8" },
  { id: "memos", name: "Memos", kind: "localWeb", version: "26.11.3" },
  { id: "syncthing", name: "Syncthing", kind: "localWeb", version: "2.2.0" },
  { id: "openclaw", name: "OpenClaw", kind: "localWeb", version: "2026.12.13" },
  { id: "open-webui", name: "Open WebUI", kind: "localWeb", version: "0.14.0" },
  { id: "comfyui", name: "ComfyUI", kind: "localWeb", version: "0.49.0" },
  { id: "svgedit", name: "SVG-Edit", kind: "localWeb", version: "7.5.0" },
  { id: "graphviz", name: "Graphviz Online", kind: "localWeb", version: "1.0.0" },
  { id: "jsoncrack", name: "JSON Crack", kind: "localWeb", version: "5.0.0" },
] as const)("searches and gets $name in the Store", async ({ id, name, kind, version }) => {
  source.mockImplementation(async (request: { action: string; id?: string }) => {
    if (kind === "native" && request.id === id) {
      return {
        nativeExternal: {
          id,
          supported: true,
          installed: true,
          version,
          pinnedVersion: version,
        },
      };
    }
    if (kind === "localBuild" && request.id === id) {
      if (request.action === "editorInstall" || request.action === "editorStatus") {
        return { editionUrl: `t3code://${id}.artcraft.invalid/`, activeVersion: version };
      }
      return {};
    }
    if (kind === "localWeb" && request.action === "open" && request.id === id) {
      return { version };
    }
    return { apps: [] };
  });
  const app = editors.find((entry) => entry.id === id)!;
  if (id === "meetily") confirmDownload.mockReset().mockResolvedValueOnce(true);
  try {
    await using screen = await renderStore();
    await screen.getByRole("searchbox", { name: "Search" }).fill(name);
    const get = screen.getByRole("button", { name: `Get ${name}`, exact: true }).first();
    await expect.element(get).toBeVisible();
    if (kind === "localWeb") {
      await screen
        .getByRole("button", { name: new RegExp(`^${name} `) })
        .first()
        .click();
      await expect
        .element(screen.getByText("Source only", { exact: true }))
        .not.toBeInTheDocument();
      await expect.element(screen.getByText("Local app", { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: `Get ${name}`, exact: true }).click();
    } else {
      await get.click();
    }
    if (kind === "native") {
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith({
          action: "nativeExternalInstall",
          id,
          ...(id === "meetily" ? { consented: true } : {}),
          ...(id === "meetily" || id === "openwhispr" ? { requestId: expect.any(String) } : {}),
        }),
      );
      if (id === "meetily") {
        expect(confirmDownload).toHaveBeenCalledOnce();
        expect(confirmDownload).toHaveBeenCalledWith(
          expect.stringMatching(/Meetily Community.*48\.1 MB.*five.*3\.41 GB.*Hugging Face/),
          { variant: "default" },
        );
      }
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith({ action: "nativeExternalLaunch", id }),
      );
      await expect
        .element(screen.getByRole("button", { name: `Open ${name}`, exact: true }).first())
        .toBeVisible();
      if (id === "meetily") {
        confirmDownload.mockResolvedValueOnce(true);
        const transfer = Promise.withResolvers<{ setupIssue: string }>();
        source.mockClear();
        source.mockImplementation(async (request: { action: string; id?: string }) => {
          if (request.action === "nativeExternalLaunch" && request.id === id)
            return { meetilyRepairRequired: true };
          if (request.action === "nativeExternalInstall" && request.id === id)
            return transfer.promise;
          if (request.action === "cancelOpen") transfer.resolve({ setupIssue: "cancelled" });
          return { apps: [] };
        });
        const open = screen.getByRole("button", { name: `Open ${name}`, exact: true }).first();
        await open.click();
        const cancel = screen.getByRole("button", { name: `Cancel ${name}`, exact: true }).first();
        await expect.element(cancel).toBeVisible();
        const repair = source.mock.calls.find(
          ([req]) => req.action === "nativeExternalInstall",
        )?.[0];
        expect(repair).toEqual({
          action: "nativeExternalInstall",
          id,
          consented: true,
          repairOnly: true,
          requestId: expect.any(String),
        });
        await cancel.click();
        await expect.element(open).toBeVisible();
        expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId: repair.requestId });
        expect(
          source.mock.calls.filter(([req]) => req.action === "nativeExternalLaunch"),
        ).toHaveLength(1);
      }
    } else if (kind === "localBuild") {
      await vi.waitFor(() => expect(activeEditor()).toBe(id));
      expect(source).toHaveBeenCalledWith({
        action: "editorInstall",
        id,
        authorized: true,
        requestId: expect.any(String),
      });
    } else {
      await vi.waitFor(() => expect(activeEditor()).toBe(id));
      expect(source).toHaveBeenCalledWith({ action: "open", id });
    }
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it("opens Test ignores from its Store link with the saved toggle", async () => {
  source.mockImplementation(async ({ action, id }) =>
    action === "localWebMods" && id === "syncthing"
      ? { localWebMods: [{ id: "test-ignores", enabled: true }] }
      : { apps: [] },
  );
  requestStoreDetail({ tab: "mods", mod: "syncthing-test-ignores" });
  try {
    await using screen = await renderStore();
    await expect.element(page.getByRole("heading", { name: "Test ignores" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Manage Test ignores" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Syncthing" }).first()).toBeVisible();
  } finally {
    requestStoreDetail(null);
    source.mockResolvedValue({ apps: [] });
  }
});

it.each([
  ["filmcraft-copy-chapters", "Copy chapters", "FilmCraft"],
  ["filmcraft-zoom-clicks", "Zoom clicks", "FilmCraft"],
  ["soundcraft-select-alternates", "Select alternates", "SoundCraft"],
  ["soundcraft-strum-chords", "Strum chords", "SoundCraft"],
  ["materialcraft-find-dead-ends", "Find dead ends", "MaterialCraft"],
  ["materialcraft-trace-impact", "Trace impact", "MaterialCraft"],
  ["effectcraft-find-gaps", "Find gaps", "EffectCraft"],
  ["effectcraft-find-busy-frames", "Find busy frames", "EffectCraft"],
  ["deckcraft-estimate-pacing", "Estimate pacing", "DeckCraft"],
  ["deckcraft-flag-overflow", "Flag overflow", "DeckCraft"],
  ["wordcraft-find-repeats", "Find repeats", "WordCraft"],
  ["wordcraft-check-acronyms", "Check acronyms", "WordCraft"],
] as const)("opens %s from a Store link without installing it", async (mod, title, app) => {
  const { manifest, patchId } = sourcePackages[mod];
  const item = {
    appId: manifest.app,
    id: manifest.app + ":" + patchId,
    name: manifest.title,
    description: manifest.description,
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  source.mockClear();
  source.mockImplementation(async ({ action }) =>
    action === "reviewedList"
      ? { reviewedStatus: { items: [item], busy: false, canRetry: false } }
      : { apps: [], base: manifest.base, mods: [], editorPatches: [manifest.app] },
  );
  requestStoreDetail({ tab: "mods", mod });
  try {
    await using screen = await renderStore();
    const card = page.getByRole("article", { name: title, exact: true });
    await expect.element(card.getByRole("heading", { name: title })).toBeVisible();
    await expect.element(card.getByText("for " + app)).toBeVisible();
    await expect.element(card.getByRole("button", { name: "Get " + title })).toBeEnabled();
    await expect
      .element(screen.getByRole("tab", { name: "Mods" }))
      .toHaveAttribute("aria-selected", "true");
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorInstall" }));
  } finally {
    requestStoreDetail(null);
    source.mockResolvedValue({ apps: [] });
  }
});

const openStoreLink = (path: string) =>
  act(() => requestStoreDetail(readStoreLink("agentnative-app://store/" + path)));

const listedApps = editors.filter(canGet);
const appBatches = Array.from({ length: Math.ceil(listedApps.length / 10) }, (_, index) =>
  listedApps.slice(index * 10, index * 10 + 10),
);

it.each(appBatches)(
  "opens $name and the apps after it from their public links",
  async (...apps) => {
    await using screen = await renderStore();
    try {
      for (const app of apps) {
        await openStoreLink("app/" + appLink(app.id)?.split("/").at(-2));
        await expect
          .poll(() => screen.container.querySelector("main h1")?.textContent, { message: app.id })
          .toBe(app.name);
      }
      expect(source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: expect.stringMatching(/Install$|^editorStock$/) }),
      );
    } finally {
      requestStoreDetail(null);
    }
  },
);

const reviewedItems = editorSourceSpecs.flatMap((spec) =>
  [
    ...(spec.reviewedPatchSha256 ? [{ name: spec.id, sha256: spec.reviewedPatchSha256 }] : []),
    ...(spec.additionalReviewedPatches ?? []),
  ].map(({ name, sha256 }) => ({
    appId: spec.id,
    id: spec.id + ":" + sha256,
    name,
    description: name,
    installed: false,
    canUndo: false,
    phase: "idle" as const,
  })),
);
const plain = ((message: unknown) => String(message)) as Parameters<typeof rankListingMods>[1];
const listedMods = [
  // Univer's two unnamed patches have a card but were never given a public link.
  ...reviewedItems
    .map((item) => sidebarListing(item).promoId)
    .filter((id) => !/^univer:[0-9a-f]{64}$/.test(id)),
  ...rankListingMods("", plain).map(({ app, modId }) => app.id + ":" + modId),
  ...editors.flatMap((app) =>
    editorRecommendations(app.id).map(({ mod }) => app.id + ":" + mod.id),
  ),
  ...storeStarterMods.filter((mod) => !mod.requiresCatalog).map((mod) => mod.id),
];
const modGroup = (id: string) => id.split(/[:-]/)[0]!;

it.each([...new Set(listedMods.map(modGroup))])(
  "opens every %s mod from its public link",
  async (group) => {
    const mods = listedMods.filter((id) => modGroup(id) === group);
    if (group === "photocraft") expect(mods).toContain("photocraft-smooth-brush");
    source.mockReset().mockImplementation(async ({ action }) =>
      action === "reviewedList"
        ? { reviewedStatus: { items: reviewedItems, busy: false, canRetry: false } }
        : {
            apps: [],
            base: "base",
            mods: [],
            editorPatches: editorSourceSpecs.map(({ id }) => id),
          },
    );
    await using screen = await renderStore();
    // These two draw their mod cards from the installed app, so here its page is enough.
    const appPage = { appflowy: "AppFlowy", dbeaver: "DBeaver" }[group];
    try {
      for (const id of mods) {
        const link = modLink(id);
        await openStoreLink("mod/" + (link && new URL(link).searchParams.get("mod")));
        await expect
          .poll(
            () => [
              screen.container.querySelector("main h1")?.textContent,
              ...Array.from(
                document.querySelectorAll<HTMLElement>("[data-store-mod]"),
                (card) => card.dataset.storeMod,
              ),
            ],
            { message: id },
          )
          .toContain(appPage ?? id);
      }
      expect(source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: expect.stringMatching(/Install$|^editorStock$/) }),
      );
    } finally {
      requestStoreDetail(null);
      source.mockReset().mockResolvedValue({ apps: [] });
    }
  },
);

it("says so when a linked app or mod is not in the Store", async () => {
  await using screen = await renderStore();
  try {
    await openStoreLink("app/anarlog");
    await expect.poll(() => screen.container.querySelector("main h1")?.textContent).toBe("Anarlog");
    await openStoreLink("app/not-here-yet");
    await expect.element(screen.getByText("This app isn’t available right now.")).toBeVisible();
    await openStoreLink("mod/not-here-yet");
    await expect.element(screen.getByText("This mod isn’t available right now.")).toBeVisible();
    await screen.getByRole("tab", { name: "Apps" }).click();
    await expect.element(screen.getByText(/isn’t available right now/)).not.toBeInTheDocument();
    await openStoreLink("?tab=apps&q=handy");
    await expect.element(screen.getByRole("searchbox")).toHaveValue("handy");
    await expect.element(screen.getByRole("button", { name: "Get Handy" })).toBeVisible();
    await expect.element(screen.getByText(/isn’t available right now/)).not.toBeInTheDocument();
  } finally {
    requestStoreDetail(null);
  }
});
