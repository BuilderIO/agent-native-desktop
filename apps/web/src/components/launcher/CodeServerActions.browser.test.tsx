import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CodeServerActions } from "./CodeServerActions";
import { source } from "./sourceClient";

const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("./sourceClient", () => ({ source: vi.fn() }));

it("reports why a folder pick was rejected as a clean toast, never inside the header", async () => {
  const reason = "Choose a specific project folder instead of your home or system directory.";
  const host = document.createElement("div");
  document.body.append(host);
  const onReload = vi.fn();
  const pick = vi
    .fn<() => Promise<Awaited<ReturnType<typeof source>>>>()
    .mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'desktop:launcher-source': LauncherPackageError: ${reason}`,
      ),
    )
    .mockResolvedValueOnce({ cancelled: false, path: "/work/repo" });
  vi.mocked(source).mockImplementation(async (request) =>
    request.action === "codeServerStatus" ? {} : pick(),
  );
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CodeServerActions actionsHost={host} visible onReload={onReload} />
    </GTProvider>,
  );
  const button = () => page.getByRole("button", { name: /Switch folder|Folder:/ });
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledOnce());
  const [toast] = mocks.toast.mock.calls[0] as [{ type: string; title: string }];
  expect(toast.type).toBe("error");
  expect(toast.title).toBe(reason);
  expect(toast.title).not.toContain("Error invoking remote method");
  expect(toast.title).not.toContain("LauncherPackageError:");
  // Nothing is added to the clipped header actions row.
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(onReload).not.toHaveBeenCalled();
  await button().click();
  await vi.waitFor(() => expect(onReload).toHaveBeenCalledOnce());
  expect(mocks.toast).toHaveBeenCalledOnce();
  host.remove();
});
