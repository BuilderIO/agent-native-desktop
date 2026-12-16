import { beforeEach, expect, it } from "vite-plus/test";
import {
  addChatSidebarTab,
  chatTabsFor,
  closeChatSidebarTab,
  readSideChatKeys,
  useChatSidebarTabs,
} from "./chatSidebarTabs";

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
