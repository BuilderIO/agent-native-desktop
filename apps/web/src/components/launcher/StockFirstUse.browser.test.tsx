import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { openApps } from "./openApps";
import { acquire, closeEditor, editors, posthogApp, removeEditor, useLibrary } from "./library";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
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

function desktop(stock: boolean) {
  const actions: string[] = [];
  source.mockReset().mockImplementation(async ({ action, id }) => {
    actions.push(action);
    if (action === "editorStatus")
      return {
        prepared: false,
        saved: false,
        version: "9.9.9",
        ...(stock ? { editionUrl: `t3code://${id}.artcraft.invalid/` } : {}),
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
      await removeEditor(app);
    }
  },
);

it("keeps source setup for an app with no release build", async () => {
  const app = apps[0]!;
  const actions = desktop(false);
  try {
    await act(() => acquire(app, "get").catch(() => undefined));
    expect(actions).toContain("editorPrepare");
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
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
    await removeEditor(app);
  }
});
