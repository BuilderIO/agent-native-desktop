import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const shell = vi.hoisted(() => ({
  selected: null as string | null,
  refuseClose: false,
  applyWorkspaceAppMode: vi.fn(),
  closeWorkspaceApp: vi.fn(),
}));

vi.mock("@agent-native/shell", () => ({
  applyWorkspaceAppMode: shell.applyWorkspaceAppMode,
  closeWorkspaceApp: shell.closeWorkspaceApp,
  selectedWorkspaceAppKey: () => shell.selected,
}));

import { showAlwaysOnChat } from "./showAlwaysOnChat";

const environmentId = "env-1" as EnvironmentId;
const threadId = "thread-1" as ThreadId;

beforeEach(() => {
  shell.selected = null;
  shell.refuseClose = false;
  shell.applyWorkspaceAppMode.mockReset();
  shell.closeWorkspaceApp.mockReset();
  shell.closeWorkspaceApp.mockImplementation(async () => {
    if (!shell.refuseClose) shell.selected = null;
  });
});

describe("showAlwaysOnChat", () => {
  it("only navigates when no workspace app is open", async () => {
    const navigate = vi.fn();
    await showAlwaysOnChat(navigate as never, environmentId, threadId);

    expect(shell.closeWorkspaceApp).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  });

  it("closes an open app before showing the chat so a full-page app cannot hide it", async () => {
    shell.selected = "docs";
    const order: string[] = [];
    shell.closeWorkspaceApp.mockImplementation(async () => {
      order.push("close");
      shell.selected = null;
    });
    const navigate = vi.fn(async () => {
      order.push("navigate");
    });

    await showAlwaysOnChat(navigate as never, environmentId, threadId);

    expect(order).toEqual(["close", "navigate"]);
    expect(shell.applyWorkspaceAppMode).not.toHaveBeenCalled();
  });

  it("shows the chat beside an app that refuses to close", async () => {
    shell.selected = "docs";
    shell.refuseClose = true;
    const navigate = vi.fn();

    await showAlwaysOnChat(navigate as never, environmentId, threadId);

    expect(shell.applyWorkspaceAppMode).toHaveBeenCalledWith("panel");
    expect(navigate).toHaveBeenCalledOnce();
  });
});
