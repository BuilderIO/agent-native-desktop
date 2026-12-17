import { beforeEach, expect, it } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  addAgentChatTab,
  addChatSidebarTab,
  chatTabsFor,
  closeChatSidebarTab,
  readSideChatKeys,
  useChatSidebarTabs,
} from "./chatSidebarTabs";
import { showThreadTab, threadSelection, useLauncherThreads } from "./launcherThreadTabs";

beforeEach(() => useChatSidebarTabs.setState({ groups: {}, sideChats: {} }, true));

it("adds side chats to the tab strip of the chat they started beside", () => {
  addChatSidebarTab("a", "b");
  addChatSidebarTab("b", "c");
  const { groups } = useChatSidebarTabs.getState();
  expect(chatTabsFor(groups, "c")).toEqual(["a", "b", "c"]);
  expect([...readSideChatKeys()].toSorted()).toEqual(["b", "c"]);
});

it("closes a tab to its neighbour and keeps the strip reachable from any member", () => {
  addChatSidebarTab("a", "b");
  addChatSidebarTab("a", "c");
  expect(closeChatSidebarTab("a")).toBe("b");
  expect(chatTabsFor(useChatSidebarTabs.getState().groups, "c")).toEqual(["b", "c"]);
  expect(closeChatSidebarTab("c")).toBe("b");
  expect(closeChatSidebarTab("b")).toBeNull();
  expect(chatTabsFor(useChatSidebarTabs.getState().groups, "b")).toEqual(["b"]);
});

it("opens an agent run as a side chat beside the active app with the same open apps", () => {
  const ref = (id: string) => ({
    environmentId: "env" as EnvironmentId,
    threadId: id as ThreadId,
  });
  const from = scopedThreadKey(ref("main"));
  const run = scopedThreadKey(ref("mod"));
  useLauncherThreads.setState(new Map(), true);
  showThreadTab(from, "editor:code", false);
  threadSelection.current = from;
  addAgentChatTab(ref("mod"));
  expect(chatTabsFor(useChatSidebarTabs.getState().groups, run)).toEqual([from, run]);
  expect(readSideChatKeys().has(run)).toBe(true);
  expect(useLauncherThreads.getState().get(run)).toMatchObject({
    active: "editor:code",
    chat: true,
  });
});
