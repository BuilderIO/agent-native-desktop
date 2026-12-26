import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { Button } from "../ui/button";
import { useModInstallProgress } from "./useModInstallProgress";
import { rememberThreadLayout, markChatTabClosed } from "~/appChatStore";
import { resolveModInstallThread, trackModInstall } from "./modInstallProgress";

const openModChat = vi.hoisted(() => vi.fn());
vi.mock("./modAppChat", () => ({ openModChat }));
let environment = "local";
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => environment,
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
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread, {
    progressFor: "zed",
  });
  trackModInstall(
    "zed",
    "cursor",
    Promise.resolve({ ...thread, environmentId: EnvironmentId.make("elsewhere") }),
    signal,
  );
  await expect.element(button).toBeDisabled();
});

it("resolves Open to the latest Get per environment without reopening closed tabs", async () => {
  const first = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("first") };
  const next = { ...first, threadId: ThreadId.make("recent") };
  const signal = new AbortController().signal;
  const late = Promise.withResolvers<ScopedThreadRef>();
  trackModInstall("zen", "one", late.promise, signal);
  const opening = resolveModInstallThread("zen");
  trackModInstall("zen", "two", Promise.resolve(next), signal);
  late.resolve(first);
  expect(await opening).toBeNull();
  expect(await resolveModInstallThread("zen")).toBe(next);
  expect(await resolveModInstallThread("zen", "one")).toBe(first);
  expect(await resolveModInstallThread("other")).toBeNull();

  const switching = resolveModInstallThread("zen");
  environment = "other";
  try {
    expect(await switching).toBeNull();
    expect(await resolveModInstallThread("zen")).toBeNull();
    const remote = { ...next, environmentId: EnvironmentId.make("other") };
    trackModInstall("zen", "two", Promise.resolve(remote), signal);
    expect(await resolveModInstallThread("zen")).toBe(remote);
  } finally {
    environment = "local";
  }
  expect(await resolveModInstallThread("zen")).toBe(next);
  rememberThreadLayout("local:recent", { active: "editor:zen", tabs: ["editor:zen"], chat: true });
  markChatTabClosed("local:recent");
  expect(await resolveModInstallThread("zen")).toBeNull();
});

it("keeps Open on the shared conversation when the last of two Gets is cancelled", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("shared") };
  const waiting = Promise.withResolvers<ScopedThreadRef>();
  const last = new AbortController();
  trackModInstall("ghostty", "one", waiting.promise, new AbortController().signal);
  trackModInstall("ghostty", "two", waiting.promise, last.signal);
  const opening = resolveModInstallThread("ghostty");
  last.abort();
  waiting.resolve(thread);
  expect(await opening).toBe(thread);
  expect(await resolveModInstallThread("ghostty", "two")).toBeNull();
});

it("withdraws progress when a selection is stopped after thread creation", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("stopped") };
  const cancel = new AbortController();
  trackModInstall("brush", "cursor", Promise.resolve(thread), cancel.signal);
  await using screen = await render(<Progress appId="brush" />);
  const button = screen.getByRole("button", { name: "Progress" });
  await expect.element(button).toBeEnabled();
  const opening = resolveModInstallThread("brush", "cursor");
  cancel.abort();
  expect(await opening).toBeNull();
  await expect.element(button).toBeDisabled();
});
