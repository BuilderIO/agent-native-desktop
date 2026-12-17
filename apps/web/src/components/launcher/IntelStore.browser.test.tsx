import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { StoreMods } from "./StoreMods";

const source = vi.hoisted(() => {
  const source = vi.fn(async () => ({
    reviewedStatus: {
      items: [
        {
          id: "hyperframes:fixture",
          appId: "hyperframes",
          name: "Narration",
          description: "Preview a narration track.",
          installed: false,
          canUndo: false,
          phase: "idle",
        },
      ],
      busy: false,
      canRetry: false,
    },
  }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
  return source;
});
vi.unstubAllGlobals();

it("offers reviewed editor mods on Intel without loading or displaying the T3 catalog", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="bg-background text-foreground p-6">
        <StoreMods query="narration" onManage={vi.fn()} />
      </div>
    </GTProvider>,
  );
  await expect.element(screen.getByRole("button", { name: "Get Narration" })).toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Refresh T3 Code mods" }))
    .not.toBeInTheDocument();
  expect(source).toHaveBeenCalledWith({ action: "reviewedList", ids: [] });
  expect(source).not.toHaveBeenCalledWith({ action: "catalog" });
});
