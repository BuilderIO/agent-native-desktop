import { editorSourceById } from "@agent-native/shell/editorSources";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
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
  ["opencode", "OpenCode", "1.0.0"],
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
      if (id === appId && action === "open") {
        opens++;
        return gate.promise;
      }
      if (id === appId && action === "bounds") bounds.push(rect);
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
    for (const attempt of appId === "opencode" ? [1] : [1, 2]) {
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
      await expect
        .element(screen.getByRole("button", { name: "Close mods" }))
        .not.toBeInTheDocument();
      await expect.element(loader).not.toBeInTheDocument();
      expect(bounds.at(-1)?.height).toBeGreaterThan(0);
      expect(bounds.at(-1)?.width).toBeGreaterThan(0);
      await act(() => {
        if (appId !== "opencode") closeEditor(appId);
        selectLauncherPage("store");
        setEditor(null);
      });
      await expect.element(apps).toHaveAttribute("aria-selected", "true");
      expect(main.element().scrollTop).toBe(top);
    }
    if (appId === "opencode") {
      // An installed tab resumes its search. Removing the app invalidates that return.
      const search = screen.getByRole("searchbox", { name: "Search" });
      await search.fill(name);
      const reopen = screen.getByRole("button", { name: `Open ${name}`, exact: true }).first();
      await reopen.click();
      expect(activeEditor()).toBe(appId);
      await act(() => setEditor(null));
      await expect.element(search).toHaveValue(name);
      await reopen.click();
      expect(opens).toBe(1);
      await act(() => removeEditor(editors.find((app) => app.id === appId)!));
      await act(() => selectLauncherPage("store"));
      await expect.element(search).toHaveValue("");
    }
  },
);

it.each([
  ["hyperframes", "HyperFrames", false],
  ["super-productivity", "Super Productivity", true],
  ["excalidraw", "Excalidraw", true],
] as const)(
  "restores the scrolled Apps list after a first Get of %s opens it",
  async (appId, name, offersMods) => {
    await page.viewport(1024, 520);
    const app = editors.find((entry) => entry.id === appId)!;
    const mod =
      appId === "excalidraw"
        ? sourcePackages["excalidraw-code"]
        : sourcePackages["super-productivity-freshstart"];
    source.mockImplementation(async ({ id, action }) => {
      if (id === appId && action === "open") return { version: "0.10.42" };
      if (action === "editorStock" && appId === "excalidraw")
        return { version: "0.18.1", editionUrl: "t3code://excalidraw.artcraft.invalid/" };
      if (action === "editorPrepare") return { workspace: `/workspace/${appId}` };
      if (action === "editorInstall")
        return { version: "1", editionUrl: `t3code://${appId}.artcraft.invalid/` };
      if (action === "editorStatus")
        return { prepared: true, version: "1", editionUrl: `t3code://${appId}.artcraft.invalid/` };
      const items = offersMods
        ? [
            {
              id: `${appId}:${mod.patchId}`,
              appId,
              name: mod.manifest.title,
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
      // Get opens the app on its own; no extensions sheet waits for a dismissal.
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      await vi.waitFor(() => expect(activeEditor()).toBe(appId));
      if (offersMods) {
        const dismiss = screen.getByRole("button", { name: "Close mods" });
        await expect.element(dismiss).toBeVisible();
        await expect
          .element(
            screen.getByRole("button", {
              name: `Get ${mod.manifest.title}`,
              exact: true,
            }),
          )
          .toBeVisible();
        await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
        await dismiss.click();
        await expect.element(dismiss).not.toBeInTheDocument();
        expect(activeEditor()).toBe(appId);
        expect(source).not.toHaveBeenCalledWith(
          expect.objectContaining({ action: "reviewedInstall" }),
        );
      }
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

it.each(["select", "finish", "dismiss"])(
  "handles Excalidraw mods during Get (%s)",
  async (choice) => {
    await page.viewport(1160, 720);
    const app = editors.find((entry) => entry.id === "excalidraw")!;
    const spec = editorSourceById(app.id)!;
    const stock = Promise.withResolvers<void>();
    const build = Promise.withResolvers<void>();
    const installed: string[] = [];
    let backgroundJobs = false;
    const items = [spec.reviewedPatchSha256, spec.additionalReviewedPatches![0]!.sha256].map(
      (digest, index) => ({
        id: app.id + ":" + digest,
        appId: app.id,
        name: index ? "Fixed Dark Mode" : "Code window",
        description: "",
        installed: false,
        phase: "idle",
        canUndo: false,
      }),
    );
    await removeEditor(app);
    selectLauncherPage("store");
    source.mockReset().mockImplementation(async ({ action, ids }) => {
      if (action === "editorStock") {
        await stock.promise;
        return { version: spec.version, editionUrl: "t3code://excalidraw.artcraft.invalid/" };
      }
      if (action === "reviewedInstall") {
        if (installed.length) await build.promise;
        installed.push(...ids);
      }
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: {
          items: backgroundJobs
            ? items.map((item, index) => ({ ...item, phase: index ? "building" : "waiting" }))
            : items.map((item) =>
                installed.includes(item.id)
                  ? { ...item, installed: true, phase: "installed" }
                  : item,
              ),
          busy: backgroundJobs,
          canRetry: false,
        },
      };
    });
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
      const button = (name: string) => screen.getByRole("button", { name, exact: true });
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("searchbox", { name: "Search" }).fill("Excalidraw");
      await button("Get Excalidraw").first().click();
      await expect.element(button("Get Code window")).toBeEnabled();
      expect(activeEditor()).toBeNull();
      if (choice === "dismiss") await button("Close mods").click();
      else {
        await button("Get Code window").click();
        await button("Get Fixed Dark Mode").click();
        await expect.element(button("Cancel Fixed Dark Mode")).toBeVisible();
      }
      expect(installed).toEqual([]);
      await act(() => stock.resolve());
      await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
      if (choice !== "dismiss") {
        await vi.waitFor(() => expect(installed).toEqual([items[0]!.id]));
        await expect
          .element(screen.getByRole("progressbar", { name: /Fixed Dark Mode/ }))
          .toBeVisible();
        await expect.element(screen.getByText("Reopen to finish updating")).not.toBeInTheDocument();
        const pane = screen.container.querySelector('[data-style-tab="excalidraw"]')!;
        expect(pane).toBeVisible();
        await expect.element(button("Reopen")).not.toBeInTheDocument();
        if (choice === "finish") {
          await act(() => build.resolve());
          await expect.element(button("Reopen")).toBeVisible();
          await expect
            .element(screen.getByText("Reopen to finish updating"))
            .not.toBeInTheDocument();
        }
        await expect.element(button("Go to app")).not.toBeInTheDocument();
        await button("Close mods").click();
        expect(pane.isConnected).toBe(true);
        expect(pane).toBeVisible();
        if (choice === "select") {
          expect(installed).toEqual([items[0]!.id]);
          await act(() => build.resolve());
        }
        await vi.waitFor(() => expect(installed).toEqual(items.map((item) => item.id)));
      } else {
        expect(installed).toEqual([]);
        await expect.element(button("Close mods")).not.toBeInTheDocument();
        backgroundJobs = true;
        await button("Mods").click();
        await act(() => {
          window.dispatchEvent(new Event("launcher-mods-changed"));
        });
        const progress = (name: string) => screen.getByRole("progressbar", { name });
        await expect.element(progress("Queued Code window")).toBeVisible();
        await expect.element(progress("Installing… Fixed Dark Mode")).toBeVisible();
        await expect.element(button("Custom mods")).toBeVisible();
        await expect.element(button("Go to app")).not.toBeInTheDocument();
        const custom = button("Custom mods").element();
        const drawer = custom.closest("aside")!;
        expect(drawer.lastElementChild?.contains(custom)).toBe(true);
        expect(
          drawer.getBoundingClientRect().bottom - custom.getBoundingClientRect().bottom,
        ).toBeLessThan(20);
        await button("Fixed Dark Mode").click();
        await expect.element(button("Back to mods")).toBeVisible();
        await expect.element(button("Go to app")).not.toBeInTheDocument();
        await button("Back to mods").click();
        await button("Custom mods").click();
        await expect.element(button("Go to app")).not.toBeInTheDocument();
        await button("Close mods").click();
        backgroundJobs = false;
        await act(() => {
          window.dispatchEvent(new Event("launcher-mods-changed"));
        });
      }
      await expect.element(button("Close mods")).not.toBeInTheDocument();
      expect(activeEditor()).toBe(app.id);
      const actions = source.mock.calls.map(([request]) => request.action);
      expect(actions.filter((action) => action === "editorStock")).toHaveLength(1);
      expect(actions).not.toContain("editorPrepare");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    } finally {
      stock.resolve();
      build.resolve();
      closeEditor(app.id);
      await removeEditor(app);
    }
  },
);
