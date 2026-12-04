import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { InlineAppPreview } from "./InlineAppPreview";

const shell = vi.hoisted(() => ({ hideWorkspaceApp: vi.fn() }));
vi.mock("@agent-native/shell", () => shell);

it("pops an inline app into the workspace pane and lets the user bring it back", async () => {
  shell.hideWorkspaceApp.mockReset();
  const onPopOut = vi.fn();
  await using screen = await render(
    <InlineAppPreview
      title="Calendar"
      src="https://calendar.example/event/1"
      onPopOut={onPopOut}
    />,
  );

  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute("src", "https://calendar.example/event/1?embedded=1");
  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute("sandbox", "allow-same-origin allow-scripts allow-forms allow-popups");
  await screen.getByRole("button", { name: "Open in workspace pane" }).click();
  expect(onPopOut).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Show inline" }).click();
  expect(shell.hideWorkspaceApp).toHaveBeenCalledOnce();
  await expect
    .element(screen.getByRole("button", { name: "Open in workspace pane" }))
    .toBeVisible();
});
