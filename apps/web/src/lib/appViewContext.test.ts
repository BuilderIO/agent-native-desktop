import { workspaceAppEntries } from "@agent-native/shell";
import { describe, expect, it, vi } from "vite-plus/test";

import { appViewContextForSend, resolveAppViewChipTarget } from "./appViewContext";

vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  effectiveWorkspaceAppMode: () => "panel",
  peekWorkspaceAppView: vi.fn(),
}));

it("attaches current hand edits to the next turn, only when changed and within a byte budget", async () => {
  const shell = await import("@agent-native/shell");
  const view = {
    appKey: "tasks",
    appId: "tasks",
    displayName: "Tasks",
    url: "https://app.test/tasks/issue/i1",
    title: "Task",
    selection: "",
    liveState: "Issue title: Review tonight",
    tabId: "tasks-guest-tab",
  };
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(view);
  const first = appViewContextForSend("what's the task called now?", null, "test-thread");
  expect(first?.record.payload).toMatchObject({
    livePaneState: expect.stringContaining("Review tonight"),
    tabId: "tasks-guest-tab",
  });
  const same = await appViewContextForSend("and now?", null, "test-thread");
  expect(same?.record.payload).not.toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({ ...view, title: "New title" });
  expect(
    (await appViewContextForSend("now?", null, "test-thread"))?.record.payload,
  ).not.toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue({
    ...view,
    liveState: "Issue title: Hand edited again " + "界".repeat(8000),
  });
  const changed = await appViewContextForSend("and now?", null, "test-thread");
  const payload = changed?.record.payload as Record<string, unknown>;
  expect(payload.livePaneState).toContain("Hand edited again");
  expect(new TextEncoder().encode(String(payload.livePaneState)).length).toBeLessThanOrEqual(6500);
  expect(
    (await appViewContextForSend("now?", null, "another-thread"))?.record.payload,
  ).toHaveProperty("livePaneState");
  vi.mocked(shell.peekWorkspaceAppView).mockReturnValue(null);
  expect(await appViewContextForSend("now?", null, "test-thread")).toBeNull();
});

describe("resolveAppViewChipTarget", () => {
  const entries = workspaceAppEntries();
  const app = entries[0]!;

  it("finds the app by id and carries the page the chip recorded", () => {
    const url = `${app.url}/inbox`;
    expect(resolveAppViewChipTarget({ payload: { appId: app.appId, url } }, "x", entries)).toEqual({
      entry: app,
      url,
    });
  });

  it("falls back to the label, with no page, when the record is missing or has no app id", () => {
    expect(resolveAppViewChipTarget(undefined, app.displayName, entries)).toEqual({
      entry: app,
      url: undefined,
    });
  });

  it("finds a connected workspace app by its qualified rpc appId", () => {
    const notebook = {
      ...app,
      workspaceId: "ws-0123456789abcdef",
      appId: "notebook",
      displayName: "Notebook",
      url: "https://workspace-a.example/notebook",
    };
    const url = "https://workspace-a.example/notebook/notes/1";
    expect(
      resolveAppViewChipTarget(
        { payload: { appId: "ws-0123456789abcdef:notebook", url } },
        "Notebook",
        [...entries, notebook],
      ),
    ).toEqual({ entry: notebook, url });
  });

  it("returns null for an app that is not in this build's catalog", () => {
    expect(
      resolveAppViewChipTarget({ payload: { appId: "gone", url: 3 } }, "Gone", entries),
    ).toBeNull();
  });
});
