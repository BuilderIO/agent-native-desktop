import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { selectedWorkspaceAppKey } from "@agent-native/shell";
import { activeEditorChat, setEditor } from "./library";
import { showAppMention, showEditorMention } from "./modAppChat";

const ref = { environmentId: "local", threadId: "mention-thread" } as ScopedThreadRef;
afterEach(() => setEditor(null));

it("opens the chat beside the canvas and routes to the mention thread", async () => {
  setEditor("figcraft");
  expect(activeEditorChat()).toBeNull();
  const navigate = vi.fn(async () => {});
  await showEditorMention({ navigate } as unknown as AnyRouter, ref);
  expect(activeEditorChat()).toBe("figcraft");
  expect(navigate).toHaveBeenCalledExactlyOnceWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "local", threadId: "mention-thread" },
  });
});

it("does nothing once the canvas is gone", async () => {
  const navigate = vi.fn(async () => {});
  await showEditorMention({ navigate } as unknown as AnyRouter, ref);
  expect(navigate).not.toHaveBeenCalled();
});

const threadRoute = {
  to: "/$environmentId/$threadId",
  params: { environmentId: "local", threadId: "mention-thread" },
};

it.each(["figcraft", "photo-copy-3", "blender", "dbeaver", "appflowy", "agent-native-git"])(
  "shows the mention chat beside the %s editor",
  async (id) => {
    setEditor(id);
    const navigate = vi.fn(async () => {});
    await showAppMention({ navigate } as unknown as AnyRouter, "editor:" + id, ref);
    expect(activeEditorChat()).toBe(id);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(threadRoute);
  },
);

it("ignores an editor mention that arrives after the person switched editors", async () => {
  setEditor("blender");
  const navigate = vi.fn(async () => {});
  await showAppMention({ navigate } as unknown as AnyRouter, "editor:figcraft", ref);
  expect(navigate).not.toHaveBeenCalled();
});

it("leaves a workspace app mention alone when that app is not on screen", async () => {
  expect(selectedWorkspaceAppKey()).toBeNull();
  const navigate = vi.fn(async () => {});
  await showAppMention({ navigate } as unknown as AnyRouter, "workspace:team-chat", ref);
  expect(navigate).not.toHaveBeenCalled();
});
