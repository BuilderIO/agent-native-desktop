import { expect, it, vi } from "vite-plus/test";
import { modLoadOutcome } from "./modLoad";

it("waits only on the last drawing Get and keeps Reopen if the guest protects an edit", async () => {
  library.waitForModLoaded.mockClear().mockResolvedValue(false);
  library.editionTabs.mockReturnValue([
    { url: "t3code://excalidraw.artcraft.invalid/", pendingMods: new Set(["first", "last"]) },
  ]);
  expect(await modLoadOutcome("excalidraw", "first", false)).toBe("reload");
  expect(library.waitForModLoaded).not.toHaveBeenCalled();
  expect(await modLoadOutcome("excalidraw", "last", true)).toBe("reload");
  library.waitForModLoaded.mockResolvedValueOnce(true);
  expect(await modLoadOutcome("excalidraw", "last", true)).toBe("installed");
  expect(library.waitForModLoaded).toHaveBeenCalledWith("last", 8000);
});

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
