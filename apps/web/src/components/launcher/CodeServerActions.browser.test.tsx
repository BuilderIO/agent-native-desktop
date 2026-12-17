import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CodeServerActions } from "./CodeServerActions";
import { source } from "./sourceClient";

const mocks = vi.hoisted(() => {
  let next = 0;
  return { toast: vi.fn(() => "toast-" + ++next), close: vi.fn() };
});
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast, close: mocks.close } }));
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
  const [toast] = mocks.toast.mock.calls[0] as unknown as [{ type: string; title: string }];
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

it("keeps one rejection toast and dismisses it when the next pick starts", async () => {
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.append(host);
  const pick = vi
    .fn<() => Promise<Awaited<ReturnType<typeof source>>>>()
    .mockRejectedValueOnce(new Error("Choose a project folder, not a file."))
    .mockRejectedValueOnce(new Error("Choose a project folder, not a file."))
    .mockResolvedValueOnce({ cancelled: false, path: "/work/repo" });
  vi.mocked(source).mockImplementation(async (request) =>
    request.action === "codeServerStatus" ? {} : pick(),
  );
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CodeServerActions actionsHost={host} visible onReload={vi.fn()} />
    </GTProvider>,
  );
  const button = () => page.getByRole("button", { name: /Switch folder|Folder:/ });
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  expect(mocks.close).not.toHaveBeenCalled();
  // A second rejection replaces the first toast instead of stacking a duplicate.
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
  expect(mocks.close).toHaveBeenCalledWith(mocks.toast.mock.results[0]?.value);
  // A good pick clears the stale rejection as soon as it starts.
  await button().click();
  await vi.waitFor(() =>
    expect(mocks.close).toHaveBeenCalledWith(mocks.toast.mock.results[1]?.value),
  );
  expect(mocks.toast).toHaveBeenCalledTimes(2);
  host.remove();
});
