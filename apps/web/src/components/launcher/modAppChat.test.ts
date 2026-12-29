import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { selectedWorkspaceAppKey } from "@agent-native/shell";
import { activeEditorChat, setEditor } from "./library";
import { rememberThreadLayout } from "~/appChatStore";
import { addChatSidebarTab, chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { threadSelection, useLauncherThreads, visitThreadTabs } from "~/launcherThreadTabs";
import { openModChat, showAppMention, showEditorMention } from "./modAppChat";

const ref = { environmentId: "local", threadId: "mention-thread" } as ScopedThreadRef;
afterEach(() => setEditor(null));

it("opens the chat beside the canvas and routes to the mention thread", async () => {
  setEditor("figcraft");
  expect(activeEditorChat()).toBeNull();
  const navigate = vi.fn(async () => {});
  await showEditorMention({ navigate } as unknown as AnyRouter, ref);
  expect(activeEditorChat()).toBe("figcraft");
  expect(useLauncherThreads.getState().get("local:mention-thread")).toMatchObject({
    active: "editor:figcraft",
    chat: true,
  });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "local", threadId: "mention-thread" },
  });
});

it("binds PhotoCraft without losing a saved mention chat’s other tabs", async () => {
  const target = { ...ref, threadId: "cold-photo-mention" } as ScopedThreadRef;
  const key = "local:cold-photo-mention";
  rememberThreadLayout(key, {
    active: "editor:figcraft",
    tabs: ["editor:figcraft"],
    chat: false,
  });
  setEditor("photocraft");
  const router = { navigate: vi.fn(async () => {}) } as unknown as AnyRouter;
  await showAppMention(router, "editor:photocraft", target);
  expect(useLauncherThreads.getState().get(key)).toMatchObject({
    active: "editor:photocraft",
    tabs: ["editor:figcraft", "editor:photocraft"],
    chat: true,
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

it.each(["figcraft", "photo-copy-3", "dbeaver", "appflowy", "code-server"])(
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
  setEditor("dbeaver");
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

it("opens the mention as a tab beside the canvas when the chat starts closed", async () => {
  setEditor("figcraft");
  const editorKey = "local:editor-thread";
  const mentionKey = "local:mention-thread";
  visitThreadTabs(editorKey, {
    tabs: ["editor:figcraft"],
    active: "editor:figcraft",
    chat: false,
  } as never);
  threadSelection.current = editorKey;
  try {
    await showEditorMention({ navigate: vi.fn(async () => {}) } as unknown as AnyRouter, ref);
    // The mention thread must carry the canvas, so its route never renders full-page.
    const layout = useLauncherThreads.getState().get(mentionKey);
    expect(layout?.active).toBe("editor:figcraft");
    expect(layout?.chat).toBe(true);
    const groups = useChatSidebarTabs.getState().groups;
    expect(chatTabsFor(groups, editorKey)).toContain(mentionKey);
  } finally {
    threadSelection.current = null;
  }
});

it("opens progress in the requested chat without restoring a native app, even if navigation fails", async () => {
  const key = "local:mention-thread";
  rememberThreadLayout(key, { active: "editor:zed", tabs: ["editor:zed"], chat: false });
  const navigate = vi.fn(async () => {
    expect(threadSelection.shortcut).toBe(key);
    throw new Error("navigation failed");
  });
  await expect(
    openModChat({ navigate } as unknown as AnyRouter, ref, { progressFor: "zed" }),
  ).rejects.toThrow("navigation failed");
  expect(navigate).toHaveBeenCalledExactlyOnceWith(threadRoute);
  expect(threadSelection.shortcut).toBeNull();
});

it.each([false, true])(
  "reveals progress beside the open editor without clearing its tab (sibling %s)",
  async (sibling) => {
    const target = { ...ref, threadId: "progress-" + sibling } as ScopedThreadRef;
    const key = "local:" + target.threadId;
    const original = sibling ? "local:progress-original" : key;
    const tabs = useChatSidebarTabs.getState();
    const layouts = useLauncherThreads.getState();
    const pane = { active: "editor:figcraft", tabs: ["editor:figcraft"], chat: false } as const;
    try {
      threadSelection.current = original;
      setEditor("figcraft");
      visitThreadTabs(original, pane);
      visitThreadTabs(key, pane);
      if (sibling) addChatSidebarTab(original, key);
      const navigate = vi.fn(async () => {
        expect(threadSelection.shortcut).toBeNull();
        threadSelection.current = key;
      });
      await openModChat({ navigate } as unknown as AnyRouter, target, { progressFor: "figcraft" });
      expect(navigate).toHaveBeenCalledTimes(sibling ? 1 : 0);
      expect(activeEditorChat()).toBe("figcraft");
      expect(useLauncherThreads.getState().get(key)).toMatchObject({ ...pane, chat: true });
    } finally {
      threadSelection.current = null;
      useLauncherThreads.setState(layouts, true);
      useChatSidebarTabs.setState(tabs, true);
    }
  },
);
