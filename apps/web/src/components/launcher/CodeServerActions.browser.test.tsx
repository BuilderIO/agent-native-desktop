import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CodeServerActions } from "./CodeServerActions";
import { source } from "./sourceClient";

vi.mock("./sourceClient", () => ({ source: vi.fn() }));

it("shows why a folder pick was rejected and clears it after a good pick", async () => {
  const reason = "Choose a specific project folder instead of your home or system directory.";
  const host = document.createElement("div");
  document.body.append(host);
  const onReload = vi.fn();
  vi.mocked(source).mockImplementation(async (request) => {
    if (request.action === "codeServerStatus") return {};
    return pick();
  });
  const pick = vi
    .fn<() => Promise<Awaited<ReturnType<typeof source>>>>()
    .mockRejectedValueOnce(new Error(reason))
    .mockResolvedValueOnce({ cancelled: false, path: "/work/repo" });
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CodeServerActions actionsHost={host} visible onReload={onReload} />
    </GTProvider>,
  );
  const button = () => page.getByRole("button", { name: /Switch folder|Folder:/ });
  await button().click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(reason);
  expect(onReload).not.toHaveBeenCalled();
  await button().click();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(onReload).toHaveBeenCalledOnce();
  host.remove();
});
