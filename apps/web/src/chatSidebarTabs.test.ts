import { newSideChatOptions } from "./newSideChatOptions";
import { beforeEach, expect, it } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import {
  adjacentChatTab,
  addAgentChatTab,
  addChatSidebarTab,
  captureAgentChatOrigin,
  chatTabRoute,
  chatTabsFor,
  closeChatSidebarTab,
  readSideChatKeys,
  useChatSidebarTabs,
} from "./chatSidebarTabs";
import {
  forgetThreadTab,
  showThreadTab,
  threadSelection,
  useLauncherThreads,
} from "./launcherThreadTabs";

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
  expect(adjacentChatTab("a")).toBe("b");
  closeChatSidebarTab("a");
  expect(chatTabsFor(useChatSidebarTabs.getState().groups, "c")).toEqual(["b", "c"]);
  expect([...readSideChatKeys()]).toEqual(["c"]);
  expect(adjacentChatTab("c")).toBe("b");
  closeChatSidebarTab("c");
  expect([...readSideChatKeys()]).toEqual([]);
  expect(adjacentChatTab("b")).toBeNull();
  expect(chatTabsFor(useChatSidebarTabs.getState().groups, "b")).toEqual(["b"]);
});

it("keeps a repeated mention out of another app's strip with an unsent draft", () => {
  const environmentId = EnvironmentId.make("local");
  const ref = { environmentId, threadId: ThreadId.make("unsent") };
  const key = scopedThreadKey(ref);
  const draftId = DraftId.make("calendar-draft");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId({ environmentId, projectId: ProjectId.make("scratch") }, draftId, {
    threadId: ref.threadId,
  });
  addChatSidebarTab("photo", "mention");
  newSideChatOptions("calendar", environmentId).onFreshDraft(ref.threadId);
  store.setPrompt(draftId, "Move the meeting");
  addChatSidebarTab("calendar", "mention");
  addChatSidebarTab("mention", "photo");
  const { groups } = useChatSidebarTabs.getState();
  expect(chatTabsFor(groups, key)).toEqual(["calendar", key]);
  expect(chatTabsFor(groups, "mention")).toEqual(["photo", "mention"]);
  expect(readSideChatKeys().has("photo")).toBe(false);
  expect(adjacentChatTab("calendar")).toBe(key);
  closeChatSidebarTab("calendar");
  expect(readSideChatKeys().has(key)).toBe(false);
  expect(chatTabRoute(ref)).toEqual({ to: "/draft/$draftId", params: { draftId } });
  expect(store.getComposerDraft(draftId)?.prompt).toBe("Move the meeting");
  store.clearDraftThread(draftId);
});

it("opens an agent run as a side chat beside the active app with the same open apps", () => {
  const ref = (id: string) => ({
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make(id),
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
  const origin = captureAgentChatOrigin("code");
  forgetThreadTab(from, "editor:code");
  addAgentChatTab(ref("late"), origin);
  expect(useLauncherThreads.getState().has(scopedThreadKey(ref("late")))).toBe(false);
  expect(readSideChatKeys().has(scopedThreadKey(ref("late")))).toBe(false);
  threadSelection.current = null;
});
