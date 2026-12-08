import "~/index.css";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

const { handleNewThread, appStatus } = vi.hoisted(() => ({
  handleNewThread: vi.fn(),
  appStatus: vi.fn(),
}));
vi.mock("~/hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    handleNewThread,
    defaultProjectRef: { environmentId: "local", projectId: "fixture" },
  }),
}));
vi.mock("~/state/query", () => ({ useEnvironmentQuery: () => appStatus() }));
vi.mock("../customApps/CustomAppMenu", () => ({ CustomAppMenu: () => null }));

it("opens a fresh local install draft from the triage recipe and shows the committed installation", async () => {
  appStatus.mockReturnValue({ isSuccess: true, data: { apps: {} } });
  const save = vi.fn();
  const store = () => (
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      localEnvironmentId={EnvironmentId.make("local")}
      save={save}
    />
  );
  await using screen = await render(store());
  const recipe = screen.getByRole("button", { name: /3-Lane Triage Board/ });
  const detail = page.getByRole("dialog", { name: "3-Lane Triage Board" });
  await recipe.click();
  await detail.getByRole("button", { name: "Install locally with AI" }).click();
  expect(save).not.toHaveBeenCalled();
  expect(handleNewThread).toHaveBeenCalledWith(
    { environmentId: EnvironmentId.make("local"), projectId: ProjectId.make("fixture") },
    {
      fresh: true,
      prompt: expect.stringContaining('appId "mail-2" and modId "mail-triage-lanes"'),
    },
  );
  await expect.element(detail).not.toBeInTheDocument();

  appStatus.mockReturnValue({
    isSuccess: true,
    data: { apps: { "mail-2": { installedMods: [{ id: "mail-triage-lanes@a1b2c3d" }] } } },
  });
  await screen.rerender(store());
  await recipe.click();
  await expect.element(detail.getByRole("status")).toHaveTextContent("Installed locally");
  await expect
    .element(detail.getByRole("button", { name: "Install locally with AI" }))
    .not.toBeInTheDocument();
});
