import { workspaceAppEntries } from "@agent-native/shell";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { WorkspaceAppsLauncher } from "./WorkspaceAppsCatalog";
import "~/index.css";

it("shows app tiles without an open-in-new-tab arrow on hover and opens the app in place", async () => {
  const entries = workspaceAppEntries();
  const first = entries[0]!;
  const onOpen = vi.fn();
  await using screen = await render(<WorkspaceAppsLauncher entries={entries} onOpen={onOpen} />);
  const tile = screen.getByRole("button", { name: first.displayName, exact: true });
  await expect.element(tile).toBeVisible();
  await tile.hover();
  const tileElement = tile.element();
  expect(tileElement.querySelector(".lucide-arrow-up-right")).toBeNull();
  await tile.click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(first);
});

it("keeps Browser out of the Apps launcher", async () => {
  const entries = workspaceAppEntries();
  const browser = { ...entries[0]!, appId: "browser", displayName: "Browser" };
  await using screen = await render(
    <WorkspaceAppsLauncher entries={[browser, ...entries]} onOpen={() => {}} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Browser", exact: true }))
    .not.toBeInTheDocument();
});
