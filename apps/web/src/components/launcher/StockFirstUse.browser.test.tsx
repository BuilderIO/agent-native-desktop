import "../../../test/storeAgent";
import "~/index.css";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { openApps } from "./openApps";
import { acquire, closeEditor, editors, posthogApp, removeEditor, useLibrary } from "./library";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  vi.stubGlobal("launcherPackages", { remove: vi.fn().mockResolvedValue(undefined) });
  return vi.fn();
});
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn(), askModJobAgent: vi.fn() }));

vi.unstubAllGlobals();

const setup = ["editorPrepare", "editorInstall", "editorEnsureTools"];
const apps = [
  openApps.find((app) => app.id === "super-productivity")!,
  editors.find((app) => app.id === "squoosh")!,
  posthogApp,
];

function Probe() {
  const { tabs, library } = useLibrary();
  return (
    <output data-testid="library">
      {JSON.stringify({ tabs: tabs.map((tab) => [tab.app.id, tab.url]), library })}
    </output>
  );
}

function desktop(stock: boolean | "fails") {
  const actions: string[] = [];
  source.mockReset().mockImplementation(async ({ action, id }) => {
    actions.push(action);
    if (action === "editorStock" && stock === "fails") throw new Error("download failed (503)");
    if (action === "editorStatus" || action === "editorStock")
      return {
        prepared: false,
        saved: false,
        version: "9.9.9",
        ...(stock === true ? { editionUrl: `t3code://${id}.artcraft.invalid/` } : {}),
      };
    if (action === "editorPrepare") return { workspace: "/fixture" };
    return { apps: [] };
  });
  return actions;
}

it.each(apps.map((app) => [app.id, app] as const))(
  "opens the release build of %s on Get without source setup",
  async (_id, app) => {
    const actions = desktop(true);
    await using screen = await render(<Probe />);
    try {
      await act(() => acquire(app, "get"));
      expect(actions.filter((action) => setup.includes(action))).toEqual([]);
      const state = JSON.parse(screen.getByTestId("library").element().textContent!);
      expect(state.tabs).toContainEqual([app.id, `t3code://${app.id}.artcraft.invalid/`]);
      expect(state.library.installed[app.id]?.version).toBe("9.9.9");
    } finally {
      closeEditor(app.id);
      expect(await removeEditor(app)).toBe(true);
    }
  },
);

it("keeps source setup for an app with no release build", async () => {
  const app = apps[0]!;
  const actions = desktop(false);
  try {
    await act(() => acquire(app, "get").catch(() => undefined));
    expect(actions).toContain("editorInstall");
  } finally {
    closeEditor(app.id);
    expect(await removeEditor(app)).toBe(true);
  }
});

it("prepares source when Get adds a mod, even with a release build", async () => {
  const app = apps[1]!;
  const actions = desktop(true);
  try {
    await act(() => acquire(app, "get", "fixture-mod").catch(() => undefined));
    expect(actions).toContain("editorPrepare");
  } finally {
    closeEditor(app.id);
    expect(await removeEditor(app)).toBe(true);
  }
});

it.each(apps.map((app) => [app.id, app] as const))(
  "stops a failed %s download with Retry, never the website or source setup",
  async (_id, app) => {
    desktop("fails");
    await using screen = await render(<Probe />);
    try {
      await act(() => acquire(app, "get"));
      const state = JSON.parse(screen.getByTestId("library").element().textContent!);
      expect(state.tabs).toEqual([]);
      expect(state.library.installed[app.id]).toBeUndefined();
      expect(source.mock.calls.map(([request]) => request.action)).not.toContain("editorPrepare");
      expect(source.mock.calls.map(([request]) => request.action)).not.toContain("editorInstall");

      desktop(true);
      await act(() => acquire(app, "get", undefined, true));
      const retried = JSON.parse(screen.getByTestId("library").element().textContent!);
      expect(retried.tabs).toContainEqual([app.id, `t3code://${app.id}.artcraft.invalid/`]);
    } finally {
      closeEditor(app.id);
      expect(await removeEditor(app)).toBe(true);
    }
  },
);

// A real Store Get with optional extensions opens a website-backed editor through Open.
it.each([true, "fails"] as const)(
  "Store Get of Squoosh with extensions available never opens the website (stock %s)",
  async (stock) => {
    const app = editors.find((editor) => editor.id === "squoosh")!;
    const actions = desktop(stock);
    const item = {
      id: "squoosh:" + editorSourceById("squoosh")!.reviewedPatchSha256,
      appId: app.id,
      name: "Batch export",
      description: "Export many images",
      installed: false,
      phase: "idle",
      canUndo: false,
    };
    const status = source.getMockImplementation()!;
    source.mockImplementation(async (request) =>
      request.action === "reviewedList"
        ? { reviewedStatus: { items: [item], busy: false, canRetry: false } }
        : status(request),
    );
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <div className="h-screen">
              <LauncherHome
                entries={[]}
                initialPage="store"
                onOpenApp={vi.fn()}
                onOpenMods={vi.fn()}
              />
              <Probe />
            </div>
          </TooltipProvider>
        </GTProvider>,
      );
      // Discover can feature Squoosh in a card. The Apps tab always lists its row and Get.
      await screen.getByRole("tab", { name: "Apps" }).click();
      await screen.getByRole("button", { name: "Get Squoosh", exact: true }).first().click();
      await vi.waitFor(() => expect(actions).toContain("editorStock"));
      const state = () => JSON.parse(screen.getByTestId("library").element().textContent!);
      if (stock === true) {
        await vi.waitFor(() =>
          expect(state().tabs).toContainEqual([app.id, "t3code://squoosh.artcraft.invalid/"]),
        );
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      } else {
        // The agent owns recovery. An unverified install cannot open the website.
        await expect
          .element(screen.getByRole("button", { name: "Get Squoosh", exact: true }).first())
          .toBeEnabled();
        expect(screen.getByText(/Could not download Squoosh/).query()).toBeNull();
        expect(state().tabs).toEqual([]);
        expect(state().library.installed[app.id]).toBeUndefined();
      }
      expect(JSON.stringify(state().tabs)).not.toContain("squoosh.app");
      expect(actions.filter((action) => setup.includes(action))).toEqual([]);
    } finally {
      closeEditor(app.id);
      expect(await removeEditor(app)).toBe(true);
    }
  },
);
