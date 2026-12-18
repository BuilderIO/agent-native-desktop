import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { useModInstallProgress } from "./useModInstallProgress";
import { trackModInstall } from "./modInstallProgress";

const openModChat = vi.hoisted(() => vi.fn());
vi.mock("./modAppChat", () => ({ openModChat }));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

function Progress({ appId }: { appId: string }) {
  const open = useModInstallProgress(appId, "cursor");
  return (
    <Button disabled={!open} onClick={open}>
      Progress
    </Button>
  );
}

it("retains the exact Store conversation on return and ignores delayed retries and other apps", async () => {
  const signal = new AbortController().signal;
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("second") };
  const late = Promise.withResolvers<ScopedThreadRef>();
  trackModInstall("zed", "cursor", late.promise, signal);
  await using screen = await render(<Progress appId="zed" />);
  const button = screen.getByRole("button", { name: "Progress" });
  await expect.element(button).toBeDisabled();
  trackModInstall("zed", "cursor", Promise.resolve(thread), signal);
  await expect.element(button).toBeEnabled();
  await screen.rerender(<Progress appId="other" />);
  late.resolve({ ...thread, threadId: ThreadId.make("old") });
  await expect.element(button).toBeDisabled();
  await screen.rerender(<Progress appId="zed" />);
  expect(openModChat).not.toHaveBeenCalled();
  await button.click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread, true);
  trackModInstall(
    "zed",
    "cursor",
    Promise.resolve({ ...thread, environmentId: EnvironmentId.make("elsewhere") }),
    signal,
  );
  await expect.element(button).toBeDisabled();
});
