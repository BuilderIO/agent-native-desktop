import { expect, it, vi } from "vite-plus/test";
import { modLoadOutcome } from "./modLoad";

const library = vi.hoisted(() => ({ editionTabs: vi.fn(), waitForModLoaded: vi.fn() }));
vi.mock("./library", () => library);

it("keeps a dirty edition pending without closing it or waiting for an unrequested reload", async () => {
  library.editionTabs.mockReturnValue([{ pendingMods: new Set(["mod"]) }]);
  expect(await modLoadOutcome("draw", "mod")).toBe("reload");
  expect(library.editionTabs).toHaveBeenCalledWith("draw");
  expect(await modLoadOutcome("draw", "other")).toBe("installed");
  expect(library.waitForModLoaded).not.toHaveBeenCalled();
});

it.each([true, false])(
  "requires the same change to paint in a reloading edition (painted %s)",
  async (painted) => {
    library.editionTabs.mockReturnValue([{ loadingMods: new Set(["mod"]) }]);
    library.waitForModLoaded.mockResolvedValue(painted);
    expect(await modLoadOutcome("draw", "mod")).toBe(painted ? "installed" : "reload");
    expect(library.waitForModLoaded).toHaveBeenCalledWith("mod", 15000);
  },
);
