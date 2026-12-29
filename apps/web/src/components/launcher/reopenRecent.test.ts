import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { rememberThreadLayout } from "~/appChatStore";
import { threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { reopenRecentApp } from "./reopenRecent";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("~/state/entities", () => ({ resolveAppChatThread: lookup, readThreadShell: () => null }));
vi.mock("./appThread", () => ({ launchTab: () => undefined }));
vi.mock("./library", () => ({ editors: [] }));

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("recording");
const id = "local:recording";
const shell = {
  environmentId,
  id: threadId,
  originApp: "clips",
  archivedAt: null,
  title: "Clips",
  updatedAt: "2026-01-01",
};

it("opens the exact omitted Recent with chat visible and its saved tabs intact", async () => {
  const previous = threadSelection.current;
  const layouts = useLauncherThreads.getState();
  try {
    rememberThreadLayout(id, {
      tabs: ["workspace:clips", "workspace:design"],
      active: "workspace:clips",
      chat: false,
    });
    lookup.mockResolvedValueOnce(shell);
    const navigate = vi.fn(async () => {
      threadSelection.current = id;
    });
    const result = await reopenRecentApp({ id }, environmentId, { navigate } as never, () => true);
    expect(result).toEqual({ status: "opened", detail: "Clips" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
    expect(useLauncherThreads.getState().get(id)).toMatchObject({
      tabs: ["workspace:clips", "workspace:design"],
      active: "workspace:clips",
      chat: true,
    });
  } finally {
    threadSelection.current = previous;
    useLauncherThreads.setState(layouts, true);
  }
});

it("leaves a different environment, settled, deleted or archived chat and a newer selection alone", async () => {
  const navigate = vi.fn();
  const open = (key: string, current = true) =>
    reopenRecentApp({ id: key }, environmentId, { navigate } as never, () => current);
  lookup.mockClear();
  expect(await open("remote:recording")).toEqual({ status: "none" });
  expect(lookup).not.toHaveBeenCalled();
  for (const change of [
    { archivedAt: "today" },
    { deletedAt: "today" },
    { settledOverride: "settled" },
  ]) {
    lookup.mockResolvedValueOnce({ ...shell, ...change });
    expect(await open(id)).toEqual({ status: "none" });
  }
  lookup.mockResolvedValueOnce(undefined).mockResolvedValueOnce(shell);
  expect(await open(id)).toEqual({ status: "unavailable" });
  expect(await open(id, false)).toEqual({ status: "unavailable" });
  expect(navigate).not.toHaveBeenCalled();
});
