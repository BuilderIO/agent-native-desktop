import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { activeEditor, closeEditor, editors, removeEditor } from "./library";

const { source, ensure } = vi.hoisted(() => {
  const ensure = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove: vi.fn() });
  return { source: vi.fn(), ensure };
});
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: false, source }));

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
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome
            entries={[]}
            initialPage="store"
            onOpenApp={vi.fn()}
            onOpenMods={vi.fn()}
            onChats={vi.fn()}
            onNewChat={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Get FigCraft" }).first().click();
    await expect.element(screen.getByText("Preparing FigCraft…")).toBeVisible();
    pending.reject(new Error("Editor download interrupted"));
    await expect.element(screen.getByText("Editor download interrupted")).toBeVisible();
    expect(activeEditor()).toBeNull();
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(ensure.mock.calls).toEqual([
      [app.id, "weekly"],
      [app.id, "weekly"],
    ]);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft.mods,
    ).toEqual([]);
    await expect.element(screen.getByText("Editor download interrupted")).not.toBeInTheDocument();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});
