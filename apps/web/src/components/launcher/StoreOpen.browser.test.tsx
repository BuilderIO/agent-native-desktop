import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherLanding } from "./LauncherLanding";
import { LauncherSurface } from "./LauncherSurface";
import {
  activeEditor,
  closeEditor,
  editors,
  rememberNativeInstall,
  removeEditor,
  selectLauncherPage,
  setEditor,
  t3App,
} from "./library";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  return vi.fn();
});
vi.mock("./sourceClient", async (load) => ({
  ...(await load<typeof import("./sourceClient")>()),
  source,
  hasT3: true,
  hasSource: true,
  subscribeToTabStop: () => () => {},
}));
vi.mock("~/lib/appLauncher", async (load) => ({
  ...(await load<typeof import("~/lib/appLauncher")>()),
  useLauncherPreview: () => true,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("~/hooks/useScratchProject", () => ({ useScratchProject: () => ({}) }));

it.each([
  ["hyperframes", "HyperFrames", "0.10.42"],
  ["t3", "T3 Code", "0.1.16"],
] as const)(
  "shows the %s destination immediately and restores the scrolled Apps list after launch",
  async (appId, name, version) => {
    await page.viewport(1024, 520);
    rememberNativeInstall(appId, version);
    selectLauncherPage("store");
    let gate: PromiseWithResolvers<{ version: string }>;
    let opens = 0;
    const bounds: (DOMRectReadOnly | null)[] = [];
    source.mockImplementation(async ({ id, action, rect }) => {
      if ((id ?? "t3") === appId && action === "open") {
        opens++;
        return gate.promise;
      }
      if ((id ?? "t3") === appId && action === "bounds") bounds.push(rect);
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items: [], busy: false, canRetry: false },
      };
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <LauncherSurface>
              <LauncherLanding />
            </LauncherSurface>
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const apps = screen.getByRole("tab", { name: "Apps", exact: true });
    await apps.click();
    for (const attempt of appId === "t3" ? [1] : [1, 2]) {
      gate = Promise.withResolvers<{ version: string }>();
      const open = screen.getByRole("button", { name: `Open ${name}`, exact: true }).last();
      await expect.element(open).toBeVisible();
      const button = open.element();
      button.scrollIntoView({ block: "center", behavior: "instant" });
      const main = screen.getByRole("main");
      const top = main.element().scrollTop;
      expect(top).toBeGreaterThan(0);
      if (attempt === 1) {
        await screen
          .getByRole("button", { name: new RegExp("^" + name + " ") })
          .last()
          .click();
        await screen.getByRole("tab", { name: "Mods", exact: true }).click();
        if (appId === "hyperframes") {
          await screen.getByRole("button", { name: "Back", exact: true }).click();
          expect(main.element().scrollTop).toBe(top);
        }
      }
      await open.click();
      const loader = screen.getByText(`Launching ${name}…`);
      expect(loader.element()).toBeVisible();
      expect(
        screen.container.querySelector(`[data-app-launching="${appId}"] [role="status"]`),
      ).not.toBeNull();
      expect(opens).toBe(attempt);
      expect(activeEditor()).toBeNull();
      if (appId === "hyperframes" && attempt === 2) {
        await act(() => gate.reject(new Error("App unavailable")));
        await expect.element(loader).not.toBeInTheDocument();
        expect(main.element().scrollTop).toBe(top);
        gate = Promise.withResolvers<{ version: string }>();
        await screen.getByRole("button", { name: "Retry", exact: true }).click();
        expect(loader.element()).toBeVisible();
        expect(opens).toBe(3);
      }
      await act(() => gate.resolve({ version }));
      expect(activeEditor()).toBe(appId);
      await expect.element(loader).not.toBeInTheDocument();
      expect(bounds.at(-1)?.height).toBeGreaterThan(0);
      expect(bounds.at(-1)?.width).toBeGreaterThan(0);
      await act(() => {
        if (appId !== "t3") closeEditor(appId);
        selectLauncherPage("store");
        setEditor(null);
      });
      await expect.element(apps).toHaveAttribute("aria-selected", "true");
      expect(main.element().scrollTop).toBe(top);
    }
    if (appId === "t3") {
      // An installed tab resumes its search. Removing the app invalidates that return.
      const search = screen.getByRole("searchbox", { name: "Search" });
      await search.fill(name);
      const reopen = screen.getByRole("button", { name: "Open T3 Code", exact: true }).first();
      await reopen.click();
      expect(activeEditor()).toBe(appId);
      await act(() => setEditor(null));
      await expect.element(search).toHaveValue(name);
      await reopen.click();
      expect(opens).toBe(1);
      await act(() => removeEditor(t3App));
      await expect.element(search).toHaveValue("");
    }
  },
);

it.each([
  ["hyperframes", "HyperFrames", false],
  ["super-productivity", "Super Productivity", true],
] as const)(
  "restores the scrolled Apps list after a first Get of %s opens it",
  async (appId, name, offersMods) => {
    await page.viewport(1024, 520);
    const app = editors.find((entry) => entry.id === appId)!;
    source.mockImplementation(async ({ id, action }) => {
      if (id === appId && action === "open") return { version: "0.10.42" };
      if (action === "editorPrepare") return { workspace: `/workspace/${appId}` };
      if (action === "editorStatus")
        return { prepared: true, version: "1", editionUrl: `t3code://${appId}.artcraft.invalid/` };
      const items = offersMods
        ? [
            {
              id: `${appId}:968e3d506a0742875fb12c54e8b189af58acc323cc51ee49b1aaa3b88159e692`,
              appId,
              name: "All Tasks",
              description: "",
              installed: false,
              canUndo: false,
              phase: "idle",
            },
          ]
        : [];
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items, busy: false, canRetry: false },
      };
    });
    await removeEditor(app);
    selectLauncherPage("store");
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <div className="h-screen">
              <LauncherSurface>
                <LauncherLanding />
              </LauncherSurface>
            </div>
          </TooltipProvider>
        </GTProvider>,
      );
      const apps = screen.getByRole("tab", { name: "Apps", exact: true });
      await apps.click();
      const get = screen.getByRole("button", { name: `Get ${name}`, exact: true }).last();
      await expect.element(get).toBeVisible();
      get.element().scrollIntoView({ block: "center", behavior: "instant" });
      const main = screen.getByRole("main");
      const top = main.element().scrollTop;
      expect(top).toBeGreaterThan(0);
      await get.click();
      if (offersMods) {
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: `Open ${name}`, exact: true }).click();
      }
      await vi.waitFor(() => expect(activeEditor()).toBe(appId));
      await act(() => {
        closeEditor(appId);
        selectLauncherPage("store");
        setEditor(null);
      });
      await expect.element(apps).toHaveAttribute("aria-selected", "true");
      expect(main.element().scrollTop).toBe(top);
    } finally {
      closeEditor(appId);
      await removeEditor(app);
    }
  },
);
